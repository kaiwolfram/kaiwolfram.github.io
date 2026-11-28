import { matchFilter } from 'nostr-tools/filter'
import type { Filter } from 'nostr-tools/filter'
import { validateEvent, verifyEvent } from 'nostr-tools/pure'
import type { NostrEvent } from 'nostr-tools/pure'
import { distinctEvents } from './events.ts'

export interface StoredBatch {
  relay: string
  events: NostrEvent[] | null
}

export interface RelayRoute {
  relays: string[]
  fallback?: string[]
}

export function readRelay(relay: string, filter: Filter, timeoutMs = 5_000): Promise<StoredBatch> {
  return new Promise((resolve) => {
    let socket: WebSocket
    try {
      socket = new WebSocket(relay)
    } catch {
      resolve({ relay, events: null })
      return
    }

    const events = new Map<string, NostrEvent>()
    const subscription = 'stored'
    const timeout = setTimeout(() => finish(false), timeoutMs)

    function finish(complete: boolean) {
      clearTimeout(timeout)
      socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(['CLOSE', subscription]))
      }
      socket.close()
      resolve({ relay, events: complete ? [...events.values()] : null })
    }

    socket.onopen = () => socket.send(JSON.stringify(['REQ', subscription, filter]))
    socket.onerror = socket.onclose = () => finish(false)
    socket.onmessage = ({ data }) => {
      if (typeof data !== 'string') return
      try {
        const message: unknown = JSON.parse(data)
        if (!Array.isArray(message) || message[1] !== subscription) return
        const [type, , event] = message
        if (type === 'EOSE' || type === 'CLOSED') {
          finish(type === 'EOSE')
          return
        }
        if (type === 'EVENT' && hasSignedFields(event) && validateEvent(event) &&
          Number.isSafeInteger(event.created_at) && event.created_at >= 0 &&
          matchFilter(filter, event) && verifyEvent(event)) {
          events.set(event.id, event)
        }
      } catch {
        // Ignore malformed relay messages while the subscription is open.
      }
    }
  })
}

function hasSignedFields(event: unknown): event is Pick<NostrEvent, 'id' | 'sig' | 'tags'> {
  return typeof event === 'object' && event !== null &&
    'id' in event && typeof event.id === 'string' &&
    'sig' in event && typeof event.sig === 'string' && 'tags' in event &&
    Array.isArray(event.tags) && event.tags.every((entry: unknown) =>
      Array.isArray(entry) && entry.every((value: unknown) => typeof value === 'string'))
}

export async function readStored({ relays, fallback = [] }: RelayRoute, filter: Filter) {
  const batches = await Promise.all(relays.map((relay) => readRelay(relay, filter)))
  if (!batches.some(({ events }) => events?.length)) {
    const remaining = fallback.filter((relay) => !relays.includes(relay))
    batches.push(...await Promise.all(remaining.map((relay) => readRelay(relay, filter))))
  }
  return batches
}

export function mergedEvents(batches: StoredBatch[]) {
  return distinctEvents(batches.flatMap(({ relay, events }) =>
    (events || []).map((event) => ({ event, relays: [relay] }))))
}

export function relayStatus(batches: StoredBatch[]) {
  const failed = batches.filter(({ events }) => events === null).length
  if (failed === batches.length) throw new Error('No relays completed the request')
  return { partial: failed > 0 }
}
