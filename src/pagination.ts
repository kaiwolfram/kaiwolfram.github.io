import type { Filter } from 'nostr-tools/filter'
import type { NostrEvent } from 'nostr-tools/pure'
import { addressIdentifier, distinctEvents, newestFirst } from './events.ts'
import { mergedEvents, relayStatus } from './relays.ts'
import type { StoredBatch } from './relays.ts'

export const firstPageSize = 5
export const nextPageSize = 10

export interface Cursor {
  after: NostrEvent
  addresses: ReadonlySet<string>
  includeBoundary: boolean
}

export async function loadPage(
  read: (filter: Filter, relays?: string[]) => Promise<StoredBatch[]>,
  filter: Filter,
  cursor?: Cursor,
) {
  const size = cursor ? nextPageSize : firstPageSize
  const until = cursor ? cursor.after.created_at - Number(!cursor.includeBoundary) : undefined
  const pageFilter = { ...filter, until, limit: size + 1 }
  const batches = await read(pageFilter)
  const { partial } = relayStatus(batches)
  const limits = new Map<string, number>()

  for (;;) {
    const candidates = distinctEvents(mergedEvents(batches).filter(({ event }) => {
      const address = addressIdentifier(event)
      return address && (!cursor || (newestFirst(event, cursor.after) > 0 && !cursor.addresses.has(address)))
    }), (event) => addressIdentifier(event)!)
    const lookahead = candidates[size]?.event

    // An inclusive cursor can return previously displayed rows. A saturated
    // relay can also have more events at the lookahead's timestamp.
    const truncated = batches.filter(({ relay, events }) => {
      const limit = limits.get(relay) ?? pageFilter.limit
      return events && events.length >= limit &&
        (!lookahead || events.every((event) => newestFirst(event, lookahead) < 0))
    })
    if (!truncated.length) {
      const items = candidates.slice(0, size)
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
    await Promise.all(truncated.map(async (batch) => {
      const { relay } = batch
      const previousLimit = limits.get(relay) ?? pageFilter.limit
      if (previousLimit >= 4096) throw new Error('Relay window is too large')
      const limit = Math.min(previousLimit * 2, 4096)
      const [expanded] = await read({ ...pageFilter, limit }, [relay])
      if (!expanded?.events) throw new Error('Relay window could not be completed')
      batch.events = expanded.events
      limits.set(relay, limit)
    }))
  }
}
