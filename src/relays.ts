import { matchFilter } from 'nostr-tools/filter'
import type { Filter } from 'nostr-tools/filter'
import { validateEvent, verifyEvent } from 'nostr-tools/pure'
import type { NostrEvent } from 'nostr-tools/pure'
import { distinctEvents } from './events.ts'

export interface StoredBatch {
  relay: string
  events: NostrEvent[]
  complete: boolean
}

export interface RelayRoute {
  relays: string[]
  fallback?: string[]
}

export type OnEvent = (event: NostrEvent, relay: string) => void

export class RelayFailure extends Error {
  name = 'RelayFailure'
}

export function readRelay(relay: string, filter: Filter, timeoutMs = 5_000, onEvent?: OnEvent): Promise<StoredBatch> {
  return new Promise((resolve) => {
    let socket: WebSocket
    try {
      socket = new WebSocket(relay)
    } catch {
      resolve({ relay, events: [], complete: false })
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
      resolve({ relay, events: [...events.values()], complete })
    }

    socket.onopen = () => socket.send(JSON.stringify(['REQ', subscription, filter]))
    socket.onerror = socket.onclose = () => finish(false)
    socket.onmessage = ({ data }) => {
      if (typeof data !== 'string') return
      let verified: NostrEvent | undefined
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
          !events.has(event.id) && matchFilter(filter, event) && verifyEvent(event)) {
          verified = event
        }
      } catch {
        // Ignore malformed relay messages while the subscription is open.
      }
      if (verified) {
        events.set(verified.id, verified)
        onEvent?.(verified, relay)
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

export async function readStored(
  route: RelayRoute | Promise<RelayRoute>, filter: Filter, onEvent?: OnEvent, initialRelays: string[] = [],
) {
  const requests = new Map<string, Promise<StoredBatch>>()
  function start(relay: string) {
    let request = requests.get(relay)
    if (!request) {
      request = readRelay(relay, filter, undefined, onEvent)
      requests.set(relay, request)
    }
    return request
  }

  initialRelays.forEach(start)
  const { relays, fallback = [] } = route instanceof Promise ? await route : route
  const batches = await Promise.all([...new Set([...relays, ...initialRelays])].map(start))
  // Keep the fallback trigger tied to completed batches, even when a failed relay sent events.
  if (!batches.some(({ complete, events }) => complete && events.length)) {
    const remaining = fallback.filter((relay) => !requests.has(relay))
    batches.push(...await Promise.all([...new Set(remaining)].map(start)))
  }
  return batches
}

export function mergedEvents(batches: StoredBatch[]) {
  return distinctEvents(batches.flatMap(({ relay, events }) =>
    events.map((event) => ({ event, relays: [relay] }))))
}

export function relayStatus(batches: StoredBatch[], hasResults: boolean) {
  const failed = batches.filter(({ complete }) => !complete).length
  if (failed > 0 && failed === batches.length && !hasResults) {
    throw new RelayFailure('No relays completed the request')
  }
  return { partial: failed > 0 }
}
