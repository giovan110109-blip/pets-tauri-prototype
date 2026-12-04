import { createReceivedHeartQueue, createTextMessageNudge } from './pet-chat'

type Effect = { kind: 'heart' | 'confirmation'; id: string } | { kind: 'text' }
type Attempt = {
  number: number; effect: Effect; started: boolean; timer: ReturnType<typeof setTimeout>
}

const ATTEMPT_MS = 1_600

export function createDesktopChatEffects(options: {
  send: (attempt: number, effect: Effect) => void
  record: (id: string) => void
  finished: () => void
}) {
  const text = createTextMessageNudge()
  const hearts = createReceivedHeartQueue()
  const confirmations = createReceivedHeartQueue()
  let serial = 0
  let current: Attempt | undefined

  function settle(effect: Effect) {
    if (effect.kind === 'text') { text.started(); return }
    if (effect.kind === 'heart') hearts.remove(effect.id)
    else confirmations.remove(effect.id)
    options.record(effect.id)
  }

  return {
    receiveText: text.receive,
    enqueueHeart: hearts.enqueue,
    hasHeart: () => Boolean(hearts.next()),
    enqueueConfirmation(id: string, timeLeft: number) {
      confirmations.enqueue(id, Date.now() + Math.min(timeLeft, ATTEMPT_MS))
    },
    busy: () => Boolean(current),
    tryStart(typing: boolean) {
      if (current) return
      const heartId = hearts.next()
      const confirmationId = !heartId && !typing ? confirmations.next() : undefined
      const effect: Effect = heartId ? { kind: 'heart', id: heartId }
        : confirmationId ? { kind: 'confirmation', id: confirmationId } : { kind: 'text' }
      if (effect.kind === 'text' && (typing || !text.ready())) return
      const number = ++serial
      const timer = setTimeout(() => {
        if (current?.number !== number) return
        const { started } = current
        current = undefined
        if (!started && effect.kind === 'confirmation') settle(effect)
        if (started) options.finished()
      }, ATTEMPT_MS)
      current = { number, effect, started: false, timer }
      options.send(number, effect)
    },
    rendererResult(number: unknown, started: unknown) {
      if (!current || current.number !== number || current.started || typeof started !== 'boolean') return
      const { effect, timer } = current
      if (!started) {
        clearTimeout(timer)
        current = undefined
        if (effect.kind === 'confirmation') settle(effect)
        return
      }
      current.started = true
      settle(effect)
    },
    reset() {
      clearTimeout(current?.timer)
      current = undefined
      hearts.clear()
      confirmations.clear()
      text.clear()
      // Do not reset the counter: an old renderer acknowledgment may still arrive.
    },
  }
}
