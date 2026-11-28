import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type { Filter } from 'nostr-tools/filter'
import { decode } from 'nostr-tools/nip19'
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure'
import type { NostrEvent } from 'nostr-tools/pure'
import { kinds } from '../src/config.ts'
import { activityRow, appRow, newestFirst, profile, repositoryRow, writeRelays } from '../src/events.ts'
import { loadPage } from '../src/pagination.ts'
import { mergedEvents, readRelay, readStored, RelayFailure, relayStatus } from '../src/relays.ts'
import type { OnEvent, RelayRoute } from '../src/relays.ts'

const secret = generateSecretKey()
const appFilter = { kinds: [kinds.app] }
const relayA = 'wss://a.example'
const relayB = 'wss://b.example'

function signed(kind: number, created_at: number, tags: string[][], content = ''): NostrEvent {
  return finalizeEvent({ kind, created_at, tags, content }, secret)
}

function app(address: number, timestamp = 100 - address) {
  return signed(kinds.app, timestamp, [['d', `app.${address}`], ['name', `App ${address}`]])
}

function reader(data: Record<string, NostrEvent[] | null>, requests: Filter[] = []) {
  return async (filter: Filter, relays = Object.keys(data), onEvent?: OnEvent) => {
    requests.push(filter)
    return relays.map((relay) => {
      const events = data[relay]?.filter((event) => event.created_at <= (filter.until ?? Infinity))
        .toSorted(newestFirst).slice(0, filter.limit) ?? []
      events.forEach((event) => onEvent?.(event, relay))
      return { relay, events, complete: Boolean(data[relay]) }
    })
  }
}

test('five or ten rows hide Show more unless a sixth or eleventh distinct event exists', async () => {
  for (const [count, firstCount, firstMore, secondCount, secondMore] of [
    [5, 5, false, undefined, undefined],
    [6, 5, true, 1, false],
    [15, 5, true, 10, false],
    [16, 5, true, 10, true],
  ] as const) {
    const requests: Filter[] = []
    const read = reader({ [relayA]: Array.from({ length: count }, (_, index) => app(index)) }, requests)
    const firstProgress: number[] = []
    const first = await loadPage(read, appFilter, undefined, (items) => firstProgress.push(items.length))
    assert.equal(first.items.length, firstCount)
    assert.equal(Math.max(...firstProgress), firstCount)
    assert.equal(first.more, firstMore)
    assert.deepEqual(requests.map(({ limit }) => limit), [6])
    if (first.more) {
      assert(first.cursor)
      const secondProgress: number[] = []
      const second = await loadPage(read, appFilter, first.cursor, (items) => secondProgress.push(items.length))
      assert.equal(second.items.length, secondCount)
      assert.equal(Math.max(...secondProgress), secondCount)
      assert.equal(second.more, secondMore)
      assert.deepEqual(requests.map(({ limit }) => limit), [6, 11])
    }
  }
})

test('deduplicates relay copies and superseded addresses across same-second boundaries', async () => {
  const events = Array.from({ length: 18 }, (_, index) => app(index, 100)).sort(newestFirst)
  const replacement = signed(kinds.app, 99, events[0]!.tags, 'older listing version')
  const read = reader({ [relayA]: events.slice(0, 14), [relayB]: [...events.slice(4), replacement] })
  const first = await loadPage(read, appFilter)
  assert(first.cursor)
  assert(first.more)
  const second = await loadPage(read, appFilter, first.cursor)
  assert(second.cursor)
  assert(second.more)
  const last = await loadPage(read, appFilter, second.cursor)
  assert.equal(last.more, false)
  assert.deepEqual([first.items.length, second.items.length, last.items.length], [5, 10, 3])
  assert.deepEqual([...first.items, ...second.items, ...last.items].map(({ event }) => event.id),
    events.map(({ id }) => id))
})

test('expands a saturated relay window when repeated addresses obscure distinct items', async () => {
  const versions = Array.from({ length: 8 }, (_, index) => app(0, 110 - index))
  const events = Array.from({ length: 6 }, (_, index) => app(index + 1))
  const requests: Filter[] = []
  const page = await loadPage(reader({ [relayA]: [...versions, ...events] }, requests), appFilter)
  assert.deepEqual(requests.map(({ limit }) => limit), [6, 12, 24])
  assert.equal(page.items.length, 5)
  assert.equal(page.items[0]?.event.id, versions[0]?.id)
  assert.equal(page.more, true)
})

test('uses surviving relays and leaves the cursor reusable after a failed page', async () => {
  const events = Array.from({ length: 18 }, (_, index) => app(index, 100)).sort(newestFirst)
  const read = reader({ [relayA]: events, [relayB]: null })
  const page = await loadPage(read, appFilter)
  assert.equal(page.partial, true)
  assert(page.cursor)
  const cursor = page.cursor
  const before = [...cursor.addresses]
  await assert.rejects(loadPage(reader({ [relayA]: null }), appFilter, cursor), {
    name: 'RelayFailure', message: /No relays/,
  })
  const failExpansion = async (filter: Filter, relays: string[] | undefined, onEvent: OnEvent) => {
    const batches = await read(filter, relays, onEvent)
    return relays ? batches.map((batch) => ({ ...batch, complete: false })) : batches
  }
  const progress: Array<{ ids: string[]; partial: boolean }> = []
  await assert.rejects(loadPage(failExpansion, appFilter, cursor, (items, partial) => {
    progress.push({ ids: items.map(({ event }) => event.id), partial })
  }), { name: 'RelayFailure', message: /window could not be completed/ })
  assert.deepEqual(progress.at(-1), { ids: events.slice(5, 15).map(({ id }) => id), partial: true })
  assert.deepEqual([...cursor.addresses], before)
  const retry = await loadPage(read, appFilter, cursor)
  assert.deepEqual(retry.items.map(({ event }) => event.id), events.slice(5, 15).map(({ id }) => id))
})

test('failed relays with unusable events still leave an empty page retryable', async () => {
  const event = signed(kinds.app, 1, [])
  const read = async () => [{ relay: relayA, events: [event], complete: false }]
  await assert.rejects(loadPage(read, appFilter), RelayFailure)
})

test('a non-relay pagination error preserves progress without marking relay failure', async () => {
  const versions = Array.from({ length: 6 }, (_, index) => app(0, 100 - index))
  const read = reader({ [relayA]: versions })
  const failure = new Error('Unexpected load error')
  const progress: Array<{ count: number; partial: boolean }> = []
  await assert.rejects(loadPage(
    (filter, relays, onEvent) => relays ? Promise.reject(failure) : read(filter, relays, onEvent),
    appFilter, undefined, (items, partial) => progress.push({ count: items.length, partial }),
  ), failure)
  assert.deepEqual(progress.at(-1), { count: 1, partial: false })
})

test('selects the newest event, merges hints, and reads only profile tags', () => {
  const older = signed(kinds.profile, 1, [['name', 'Older name'], ['about', 'Old bio']])
  const content = '{"name":"Name in JSON","about":"Bio in JSON","picture":"https://example.org/ignored.png"}'
  const latest = signed(kinds.profile, 2, [['name', 'Tag Name'], ['about', '   ']], content)
  const events = mergedEvents([
    { relay: relayA, events: [older, latest], complete: true },
    { relay: relayB, events: [latest], complete: true },
  ])
  assert.deepEqual(events[0]?.relays, [relayA, relayB])
  assert.deepEqual(profile(events[0]?.event), { name: 'Tag Name', about: undefined, picture: undefined })
  assert.equal(latest.content, content)
  assert.equal(profile().name, 'kaiwolfram')
  assert.equal(profile(signed(kinds.profile, 3, [], content)).name, 'kaiwolfram')
  assert.deepEqual(profile(signed(kinds.profile, 3, [['picture', 'https://example.org/photo.png']])),
    { name: 'kaiwolfram', about: undefined, picture: 'https://example.org/photo.png' })
})

test('uses write and unmarked relay tags and builds external deep links with hints', () => {
  assert.deepEqual(writeRelays(signed(kinds.relayList, 1, [
    ['r', relayA, 'read'], ['r', relayB, 'write'], ['r', `${relayB}/`], ['r', 'wss://c.example'],
  ])), [relayB, 'wss://c.example'])
  const repository = signed(kinds.repository, 1, [['d', 'repo '], ['relays', relayB]])
  const repoLink = new URL(repositoryRow({ event: repository, relays: [relayA] }).url)
  assert.equal(repoLink.origin, 'https://gitworkshop.dev')
  assert.deepEqual(decode(repoLink.pathname.slice(1)), { type: 'naddr', data: {
    kind: kinds.repository, pubkey: repository.pubkey, identifier: 'repo ', relays: [relayB, relayA],
  } })

  const issue = signed(kinds.issue, 2, [['subject', 'Title']])
  const comment = signed(kinds.comment, 2, [], 'Comment')
  for (const [event, origin, prefix] of [
    [issue, 'https://gitworkshop.dev', '/'], [comment, 'https://jumble.social', '/notes/'],
  ] as const) {
    const link = new URL(activityRow({ event, relays: [relayA] })!.url)
    assert.equal(link.origin, origin)
    assert(link.pathname.startsWith(prefix))
    assert.deepEqual(decode(link.pathname.slice(prefix.length)), { type: 'nevent', data: {
      id: event.id, kind: event.kind, author: event.pubkey, relays: [relayA],
    } })
  }

  const post = signed(kinds.post, 2, [['e', issue.id, relayA, 'mention']], 'A post')
  const reply = signed(kinds.post, 3, [['e', post.id, relayA, 'reply']], 'A reply')
  assert.equal(activityRow({ event: post, relays: [] })?.meta, 'Post')
  assert.equal(activityRow({ event: reply, relays: [] })?.meta, 'Reply')

  const release = signed(kinds.release, 3, [['version', '1.0.0-beta.7'], ['i', 'app.test']])
  const releaseRow = activityRow({ event: release, relays: [] })
  assert.equal(releaseRow?.title, 'app.test 1.0.0-beta.7')
  assert.equal(releaseRow?.url, 'https://zapstore.dev/apps/app.test#latest-release')
  assert.equal(appRow({ event: app(1), relays: [] }).url, 'https://zapstore.dev/apps/app.1')
})

test('the WebSocket reader accepts only matching, verified events and closes each subscription', async () => {
  const valid = app(1)
  const otherAuthor = finalizeEvent({ kind: valid.kind, created_at: 1, tags: valid.tags, content: '' },
    generateSecretKey())
  const requests: unknown[][] = []
  const connections: string[] = []
  class Socket {
    static OPEN = 1
    readyState = 1
    onopen?: () => void
    onmessage?: (event: { data: string }) => void
    onclose?: () => void
    onerror?: () => void
    url: string
    constructor(url: string) {
      this.url = url
      connections.push(url)
      if (url !== 'wss://slow.example') queueMicrotask(() => this.onopen?.())
    }
    send(raw: string) {
      const message = JSON.parse(raw)
      requests.push(message)
      if (message[0] !== 'REQ') return
      const id = message[1]
      const events = this.url === 'wss://empty.example' ? [] : [
        { ...valid, content: 'tampered content' }, otherAuthor,
        signed(kinds.post, 1, []), { ...valid, tags: [['d', 1]] }, valid, valid,
      ]
      for (const event of events) {
        this.onmessage?.({ data: JSON.stringify(['EVENT', id, event]) })
      }
      this.onmessage?.({ data: JSON.stringify(['EOSE', id]) })
    }
    close() { this.readyState = 3 }
  }
  const original = globalThis.WebSocket
  globalThis.WebSocket = Socket as unknown as typeof WebSocket
  try {
    const filter = { ...appFilter, authors: [valid.pubkey] }
    const delivered: string[] = []
    const batch = await readStored({ relays: [relayA], fallback: [relayB] }, filter, ({ id }) => delivered.push(id))
    assert.deepEqual(batch[0]?.events.map(({ id }) => id), [valid.id])
    assert.deepEqual(delivered, [valid.id])
    assert.deepEqual(connections, [relayA])
    assert.deepEqual(requests.map(([type]) => type), ['REQ', 'CLOSE'])
    const fallback = await readStored({ relays: ['wss://empty.example'], fallback: [relayB] }, filter)
    assert.deepEqual(fallback.map(({ events }) => events.length), [0, 1])
    const timeout = await readRelay('wss://slow.example', filter, 5)
    assert.deepEqual(timeout, { relay: 'wss://slow.example', complete: false, events: [] })
    assert.throws(() => relayStatus([timeout], false), RelayFailure)
  } finally {
    globalThis.WebSocket = original
  }
})

test('publishes verified rows before EOSE, starts known relays early, and retains rows after timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const connections: Socket[] = []
  class Socket {
    static OPEN = 1
    readyState = 1
    onmessage?: (event: { data: string }) => void
    messages: string[] = []
    relay: string
    constructor(relay: string) {
      this.relay = relay
      connections.push(this)
    }
    send(message: string) { this.messages.push(JSON.parse(message)[0]) }
    close() { this.readyState = 3 }
    emit(type: string, event?: unknown) {
      this.onmessage?.({ data: JSON.stringify([type, 'stored', event]) })
    }
  }

  const original = globalThis.WebSocket
  globalThis.WebSocket = Socket as unknown as typeof WebSocket
  try {
    let finishDiscovery!: (route: RelayRoute) => void
    const route = new Promise<RelayRoute>((resolve) => { finishDiscovery = resolve })
    const snapshots: Array<{ ids: string[]; relays: string[][]; partial: boolean }> = []
    const request = loadPage((filter, relays, onEvent) => {
      assert.equal(relays, undefined)
      return readStored(route, filter, onEvent, [relayA])
    }, { ...appFilter, authors: [app(0).pubkey] }, undefined, (items, partial) => {
      snapshots.push({ ids: items.map(({ event }) => event.id), relays: items.map(({ relays }) => relays), partial })
    })
    assert.deepEqual(connections.map(({ relay }) => relay), [relayA])
    const [fast] = connections
    assert(fast)
    const older = app(2)
    fast.emit('EVENT', { ...older, sig: '00'.repeat(64) })
    assert.equal(snapshots.length, 0)
    fast.emit('EVENT', older)
    assert.deepEqual(snapshots.at(-1)?.ids, [older.id])
    fast.emit('EVENT', older)
    assert.equal(snapshots.length, 1)

    const fallback = 'wss://fallback.example'
    finishDiscovery({ relays: [relayA, relayB], fallback: [relayA, fallback] })
    await setImmediate()
    assert.deepEqual(connections.map(({ relay }) => relay), [relayA, relayB])
    const slow = connections[1]
    assert(slow)
    const newer = app(1)
    slow.emit('EVENT', older)
    slow.emit('EVENT', newer)
    assert.deepEqual(snapshots.at(-1), {
      ids: [newer.id, older.id], relays: [[relayB], [relayA, relayB]], partial: false,
    })

    t.mock.timers.tick(5_000)
    await setImmediate()
    const backup = connections[2]
    assert.equal(backup?.relay, fallback)
    backup.emit('CLOSED')
    const page = await request
    assert.deepEqual(page.items.map(({ event }) => event.id), [newer.id, older.id])
    assert.deepEqual(page.items[1]?.relays, [relayA, relayB])
    assert.equal(page.partial, true)
    assert.deepEqual(fast.messages, ['CLOSE'])
    assert.deepEqual(slow.messages, ['CLOSE'])
  } finally {
    globalThis.WebSocket = original
  }
})
