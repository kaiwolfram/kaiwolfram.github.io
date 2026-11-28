import { decode } from 'nostr-tools/nip19'
import type { Filter } from 'nostr-tools/filter'
import { kinds, npub } from './config.ts'
import { activityRow, distinctEvents, newestFirst, profile, writeRelays } from './events.ts'
import type { RelayEvent, Row } from './events.ts'
import { loadPage } from './pagination.ts'
import type { Cursor, PageProgress } from './pagination.ts'
import { mergedEvents, readStored, relayStatus } from './relays.ts'
import type { RelayRoute } from './relays.ts'

const decoded = decode(npub)
if (decoded.type !== 'npub') throw new Error('Expected a profile public key')
const authors = [decoded.data]
const bootstrap = ['wss://purplepag.es', 'wss://relay.damus.io', 'wss://nos.lol']
const zapstore = { relays: ['wss://relay.zapstore.dev'] }
const gitIndex = 'wss://index.ngit.dev'

function filter(kind: number, limit?: number): Filter {
  return { authors, kinds: [kind], limit }
}

async function discoverRelays(): Promise<RelayRoute> {
  const lists = mergedEvents(await readStored({ relays: bootstrap }, filter(kinds.relayList, 1)))
  const relays = writeRelays(lists[0]?.event)
  return relays.length ? { relays, fallback: bootstrap } : { relays: bootstrap }
}

export function createClient() {
  // A single discovery serves each independent section.
  let authorRoute = discoverRelays()
  let refreshAfter = 0
  function routes(): Promise<RelayRoute> {
    if (Date.now() >= refreshAfter) {
      if (refreshAfter) authorRoute = discoverRelays()
      refreshAfter = Date.now() + 60_000
    }
    return authorRoute
  }

  function page(
    kind: number, route: RelayRoute | Promise<RelayRoute>, cursor?: Cursor, onProgress?: PageProgress,
    initialRelays?: string[],
  ) {
    return loadPage((query, relays, onEvent) => relays
      ? readStored({ relays }, query, onEvent)
      : readStored(route, query, onEvent, initialRelays), filter(kind), cursor, onProgress)
  }

  return {
    async profile(onProfile?: (identity: ReturnType<typeof profile>) => void) {
      let latest: RelayEvent['event'] | undefined
      const batches = await readStored(routes(), filter(kinds.profile, 1), (event) => {
        if (!latest || newestFirst(event, latest) < 0) {
          latest = event
          onProfile?.(profile(latest))
        }
      })
      return { identity: profile(latest), ...relayStatus(batches) }
    },
    apps: (cursor?: Cursor, onProgress?: PageProgress) => page(kinds.app, zapstore, cursor, onProgress),
    repositories: (cursor?: Cursor, onProgress?: PageProgress) =>
      page(kinds.repository, routes(), cursor, onProgress, [gitIndex]),
    async activity(onItems?: (items: Row[]) => void) {
      const groups = new Map<number, RelayEvent[]>()
      function visibleItems() {
        return distinctEvents([...groups.values()].flat()).flatMap((event) => activityRow(event) || []).slice(0, 5)
      }

      async function recent(kind: number, route: RelayRoute | Promise<RelayRoute>, initialRelays?: string[]) {
        const batches = await readStored(route, filter(kind, 6), (event, relay) => {
          const previous = groups.get(kind) ?? []
          groups.set(kind, distinctEvents([...previous, { event, relays: [relay] }]).slice(0, 6))
          onItems?.(visibleItems())
        }, initialRelays)
        const status = relayStatus(batches)
        groups.set(kind, mergedEvents(batches).slice(0, 6))
        return status
      }

      const route = routes()
      const results = await Promise.allSettled([
        recent(kinds.release, zapstore),
        recent(kinds.issue, route, [gitIndex]),
        recent(kinds.post, route),
        recent(kinds.comment, route),
      ])
      const available = results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : [])
      if (!available.length) throw new Error('No activity relays completed the request')
      return {
        items: visibleItems(),
        partial: available.length < results.length || available.some(({ partial }) => partial),
      }
    },
  }
}
