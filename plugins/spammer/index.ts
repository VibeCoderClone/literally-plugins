import { lookupModule } from '@revenge-mod/modules/finders'
import { withProps } from '@revenge-mod/modules/finders/filters'
import { instead } from '@revenge-mod/patcher'

// Revenge Next has no slash-command or send-message API, so this intercepts
// outgoing chat text instead. Usage (type it as a normal message):
//   /spam <base_ms> <jitter_ms> <message> [-n <max_messages>] [-t <max_seconds>]
//   /stop_spam

type Session = { stopped: boolean }

const sessions = new Map<string, Session>()
let unpatch: (() => void) | undefined

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
const rand = (a: number, b: number) => a + Math.random() * (b - a)

function find<T>(...props: string[]): T | undefined {
	const res = lookupModule(withProps<T>(...(props as [string, ...string[]]))) as any
	return Array.isArray(res) ? (res[0] as T | undefined) : undefined
}

interface SpamOpts {
	base: number
	jitter: number
	content: string
	maxCount?: number
	maxSec?: number
}

async function runSpam(rest: any, channelId: string, s: Session, o: SpamOpts) {
	const start = Date.now()
	let sent = 0
	let slow = false

	while (!s.stopped) {
		if (o.maxCount && sent >= o.maxCount) break
		if (o.maxSec && Date.now() - start >= o.maxSec * 1000) break

		try {
			await rest.post({
				url: `/channels/${channelId}/messages`,
				body: { content: o.content, tts: false },
			})
			sent++
			slow = false // success -> back to normal speed
		} catch {
			slow = true // rate limited / timed out -> keep going, slower
		}

		await sleep(slow ? rand(1000, 1500) : o.base + rand(0, o.jitter))
	}

	if (sessions.get(channelId) === s) sessions.delete(channelId)
	console.log(`[spammer] finished, ${sent} sent`)
}

function parseSpam(text: string): SpamOpts | undefined {
	let rest = text.replace(/^\/spam\s+/, '')
	let maxCount: number | undefined
	let maxSec: number | undefined

	rest = rest.replace(/\s-n\s+(\d+)/, (_, n) => ((maxCount = +n), ''))
	rest = rest.replace(/\s-t\s+(\d+)/, (_, n) => ((maxSec = +n), ''))

	const m = rest.match(/^(\d+)\s+(\d+)\s+([\s\S]+)$/)
	if (!m) return undefined
	return {
		base: Math.max(0, +m[1]),
		jitter: Math.max(0, +m[2]),
		content: m[3].trim(),
		maxCount,
		maxSec,
	}
}

export default plugin({
	start() {
		const messages = find<any>('sendMessage', 'receiveMessage')
		const rest = find<any>('getAPIBaseURL', 'get')

		if (!messages || !rest) {
			console.error('[spammer] could not find Discord modules, not patching')
			return
		}

		unpatch = instead(messages, 'sendMessage', (args: any[], original: any) => {
			const channelId: string = args[0]
			const text: unknown = args[1]?.content

			if (typeof text === 'string') {
				if (text.startsWith('/stop_spam')) {
					sessions.forEach(s => (s.stopped = true))
					sessions.clear()
					return Promise.resolve()
				}

				if (text.startsWith('/spam ')) {
					const opts = parseSpam(text)
					if (opts) {
						const prev = sessions.get(channelId)
						if (prev) prev.stopped = true
						const s: Session = { stopped: false }
						sessions.set(channelId, s)
						runSpam(rest, channelId, s, opts)
						return Promise.resolve()
					}
				}
			}

			return original(...args)
		})

		console.log('[spammer] patched sendMessage')
	},

	stop() {
		sessions.forEach(s => (s.stopped = true))
		sessions.clear()
		unpatch?.()
		unpatch = undefined
	},
})
