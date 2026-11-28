import { decode } from 'nostr-tools/nip19'
import type { Filter } from 'nostr-tools/filter'
import { kinds, npub } from './config.ts'
import { activityRow, distinctEvents, profile, writeRelays } from './events.ts'
import { loadPage } from './pagination.ts'
import type { Cursor } from './pagination.ts'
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
  async function routes(git = false): Promise<RelayRoute> {
    if (Date.now() >= refreshAfter) {
      if (refreshAfter) authorRoute = discoverRelays()
      refreshAfter = Date.now() + 60_000
    }
    const route = await authorRoute
    return git ? { ...route, relays: [...new Set([...route.relays, gitIndex])] } : route
  }

  function page(kind: number, route: RelayRoute, cursor?: Cursor) {
    return loadPage(
      (query, relays) => readStored(relays ? { relays } : route, query),
      filter(kind),
      cursor,
    )
  }

  async function recent(kind: number, route: RelayRoute) {
    const batches = await readStored(route, filter(kind, 6))
    return { ...relayStatus(batches), events: mergedEvents(batches).slice(0, 6) }
  }

  return {
    async profile() {
      const batches = await readStored(await routes(), filter(kinds.profile, 1))
      relayStatus(batches)
      return profile(mergedEvents(batches)[0]?.event)
    },
    apps: (cursor?: Cursor) => page(kinds.app, zapstore, cursor),
    repositories: async (cursor?: Cursor) => page(kinds.repository, await routes(true), cursor),
    async activity() {
      const results = await Promise.allSettled([
        recent(kinds.release, zapstore),
        routes(true).then((route) => recent(kinds.issue, route)),
        routes().then((route) => recent(kinds.post, route)),
        routes().then((route) => recent(kinds.comment, route)),
      ])
      const available = results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : [])
      if (!available.length) throw new Error('No activity relays completed the request')
      const items = distinctEvents(available.flatMap(({ events }) => events))
        .flatMap((event) => activityRow(event) || [])
        .slice(0, 5)
      return {
        items,
        partial: available.length < results.length || available.some(({ partial }) => partial),
      }
    },
  }
}
