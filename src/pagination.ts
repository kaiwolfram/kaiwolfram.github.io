import type { Filter } from 'nostr-tools/filter'
import type { NostrEvent } from 'nostr-tools/pure'
import { addressIdentifier, distinctEvents, newestFirst } from './events.ts'
import type { RelayEvent } from './events.ts'
import { RelayFailure, relayStatus } from './relays.ts'
import type { OnEvent, StoredBatch } from './relays.ts'

export const firstPageSize = 5
export const nextPageSize = 10

export interface Cursor {
  after: NostrEvent
  addresses: ReadonlySet<string>
  includeBoundary: boolean
}

export type PageProgress = (items: RelayEvent[], partial: boolean) => void

export async function loadPage(
  read: (filter: Filter, relays: string[] | undefined, onEvent: OnEvent) => Promise<StoredBatch[]>,
  filter: Filter,
  cursor?: Cursor,
  onProgress?: PageProgress,
) {
  const size = cursor ? nextPageSize : firstPageSize
  const until = cursor ? cursor.after.created_at - Number(!cursor.includeBoundary) : undefined
  const pageFilter = { ...filter, until, limit: size + 1 }
  // The cutoff can only get newer as this request collects verified events.
  let candidates: RelayEvent[] = []
  let relayOrder: string[] | undefined
  let partial = false
  const limits = new Map<string, number>()

  function collect(event: NostrEvent, relay: string) {
    const address = addressIdentifier(event)
    if (!address || (cursor && (newestFirst(event, cursor.after) <= 0 || cursor.addresses.has(address)))) return false
    const lookahead = candidates[size]
    if (lookahead && newestFirst(event, lookahead.event) > 0) return false
    const previous = candidates.find(({ event }) => addressIdentifier(event) === address)
    if (previous && (newestFirst(event, previous.event) > 0 ||
      (event.id === previous.event.id && previous.relays.includes(relay)))) return false

    candidates = distinctEvents([...candidates, { event, relays: [relay] }], (event) => addressIdentifier(event)!)
      .slice(0, size + 1)
    return true
  }

  function visibleItems() {
    const items = candidates.slice(0, size)
    const order = relayOrder
    return order ? items.map(({ event, relays }) => ({
      event, relays: relays.toSorted((a, b) => order.indexOf(a) - order.indexOf(b)),
    })) : items
  }

  function onEvent(event: NostrEvent, relay: string) {
    if (collect(event, relay) && candidates[size]?.event.id !== event.id) onProgress?.(visibleItems(), partial)
  }

  const batches = await read(pageFilter, undefined, onEvent)
  relayOrder = batches.map(({ relay }) => relay)
  for (const { relay, events } of batches) events.forEach((event) => collect(event, relay))
  partial = relayStatus(batches, candidates.length > 0).partial

  for (;;) {
    const lookahead = candidates[size]?.event

    // An inclusive cursor can return previously displayed rows. A saturated
    // relay can also have more events at the lookahead's timestamp.
    const truncated = batches.filter(({ relay, events, complete }) => {
      const limit = limits.get(relay) ?? pageFilter.limit
      return complete && events.length >= limit &&
        (!lookahead || events.every((event) => newestFirst(event, lookahead) < 0))
    })
    if (!truncated.length) {
      const items = visibleItems()
      const last = items.at(-1)?.event
      return {
        items,
        partial,
        more: Boolean(lookahead),
        cursor: last && {
          after: last,
          addresses: new Set([...(cursor?.addresses ?? []), ...items.map(({ event }) => addressIdentifier(event)!)]),
          includeBoundary: partial || lookahead?.created_at === last.created_at,
        },
      }
    }

    // Expand only the relay windows that could affect this page.
    onProgress?.(visibleItems(), partial)
    const expansions = await Promise.allSettled(truncated.map(async (batch) => {
      const { relay } = batch
      const previousLimit = limits.get(relay) ?? pageFilter.limit
      if (previousLimit >= 4096) throw new Error('Relay window is too large')
      const limit = Math.min(previousLimit * 2, 4096)
      const [expanded] = await read({ ...pageFilter, limit }, [relay], onEvent)
      expanded?.events.forEach((event) => collect(event, relay))
      if (!expanded?.complete) throw new RelayFailure('Relay window could not be completed')
      batch.events = expanded.events
      limits.set(relay, limit)
    }))
    const failure = expansions.find((result) => result.status === 'rejected')
    if (failure) {
      partial ||= expansions.some((result) => result.status === 'rejected' && result.reason instanceof RelayFailure)
      onProgress?.(visibleItems(), partial)
      throw failure.reason
    }
  }
}
