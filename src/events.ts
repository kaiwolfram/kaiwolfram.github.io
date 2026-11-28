import type { NostrEvent } from 'nostr-tools/pure'
import { neventEncode, naddrEncode } from 'nostr-tools/nip19'
import { kinds } from './config.ts'

export interface RelayEvent {
  event: NostrEvent
  relays: string[]
}

export interface Row {
  key: string
  title: string
  url: string
  service: string
  detail?: string
  icon?: string
  meta?: string
  timestamp?: number
}

function tagValue(event: NostrEvent, name: string) {
  return event.tags.find(([key]) => key === name)?.[1]
}

function tag(event: NostrEvent, name: string) {
  return tagValue(event, name)?.trim() || undefined
}

export function addressIdentifier(event: NostrEvent) {
  return tagValue(event, 'd')
}

// NIP-01 uses the lowest ID first for equal timestamps.
export function newestFirst(a: NostrEvent, b: NostrEvent) {
  return b.created_at - a.created_at || (a.id < b.id ? -1 : Number(a.id > b.id))
}

export function distinctEvents(events: RelayEvent[], key = (event: NostrEvent) => event.id) {
  const distinct = new Map<string, RelayEvent>()
  for (const item of events.toSorted((a, b) => newestFirst(a.event, b.event))) {
    const id = key(item.event)
    const previous = distinct.get(id)
    if (!previous) {
      distinct.set(id, { event: item.event, relays: [...item.relays] })
    } else if (previous.event.id === item.event.id) {
      previous.relays = [...new Set([...previous.relays, ...item.relays])]
    }
  }
  return [...distinct.values()]
}

function safeUrl(value: string | undefined, protocols: string[]) {
  if (!value) return undefined
  try {
    const url = new URL(value)
    if (protocols.includes(url.protocol) && !url.username && !url.password) return url
  } catch {
    return undefined
  }
}

export function relayUrl(value: string | undefined) {
  const url = safeUrl(value, ['wss:'])
  if (!url || url.hash) return undefined
  return url.pathname === '/' && !url.search ? url.origin : url.href
}

export function writeRelays(event?: NostrEvent) {
  const relays = event?.tags.flatMap(([name, value, marker]) => {
    const url = name === 'r' && (!marker || marker === 'write') && relayUrl(value)
    return url ? [url] : []
  })
  return [...new Set(relays)]
}

export function profile(event?: NostrEvent) {
  return {
    name: (event && tag(event, 'name')) || 'Kai Wolfram',
    about: event && tag(event, 'about'),
    picture: event && safeUrl(tag(event, 'picture'), ['https:'])?.href,
  }
}

function relayHints(values: (string | undefined)[]) {
  return [...new Set(values.map(relayUrl).filter((url) => url !== undefined))].slice(0, 3)
}

function appUrl(pkg: string) {
  return `https://zapstore.dev/apps/${encodeURIComponent(pkg)}`
}

export function appRow({ event }: RelayEvent): Row {
  const pkg = addressIdentifier(event)!
  return {
    key: pkg,
    title: tag(event, 'name') || pkg,
    detail: tag(event, 'summary') || event.content.trim(),
    icon: safeUrl(tag(event, 'icon'), ['https:'])?.href,
    url: appUrl(pkg),
    service: 'Zapstore',
  }
}

export function repositoryRow({ event, relays }: RelayEvent): Row {
  const identifier = addressIdentifier(event)!
  const declaredRelays = event.tags.filter(([name]) => name === 'relays').flatMap(([, ...urls]) => urls)
  const address = naddrEncode({
    kind: event.kind,
    pubkey: event.pubkey,
    identifier,
    relays: relayHints([...declaredRelays, ...relays]),
  })
  return {
    key: identifier,
    title: tag(event, 'name') || identifier,
    detail: tag(event, 'description') || event.content.trim(),
    url: `https://gitworkshop.dev/${address}`,
    service: 'GitWorkshop',
  }
}

function isReply(event: NostrEvent) {
  // Marked NIP-10 replies and legacy positional e tags.
  return event.tags.some(([name, id, , marker]) =>
    name === 'e' && id && (!marker || marker === 'root' || marker === 'reply'))
}

export function activityRow({ event, relays }: RelayEvent): Row | undefined {
  const common = { key: event.id, timestamp: event.created_at }
  if (event.kind === kinds.release) {
    const coordinate = tag(event, 'a')?.match(/^32267:[0-9a-f]{64}:(.+)$/)
    const pkg = tag(event, 'i') || coordinate?.[1]
    const version = tag(event, 'version')
    if (!pkg || !version) return undefined
    return {
      ...common,
      title: `${tag(event, 'name') || pkg} ${version}`,
      meta: 'App release',
      url: `${appUrl(pkg)}#latest-release`,
      service: 'Zapstore',
    }
  }

  const issue = event.kind === kinds.issue
  const issueRelays = issue ? event.tags.filter(([name]) => name === 'a').map((entry) => entry[2]) : []
  const pointer = neventEncode({
    id: event.id,
    kind: event.kind,
    author: event.pubkey,
    relays: relayHints([...relays, ...issueRelays]),
  })
  const meta = issue ? 'Issue' : event.kind === kinds.comment ? 'Comment' : isReply(event) ? 'Reply' : 'Post'
  const content = event.content.trim()
  return {
    ...common,
    title: (issue && tag(event, 'subject')) || content || meta,
    detail: issue && tag(event, 'subject') ? content : undefined,
    meta,
    url: issue ? `https://gitworkshop.dev/${pointer}` : `https://jumble.social/notes/${pointer}`,
    service: issue ? 'GitWorkshop' : 'Jumble',
  }
}
