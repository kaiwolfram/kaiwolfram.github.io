import { For, Show, render } from '@solidjs/web'
import type { JSX } from '@solidjs/web'
import { createSignal } from 'solid-js'
import { createClient } from './client.ts'
import { profileLinks } from './config.ts'
import { appRow, profile, repositoryRow } from './events.ts'
import type { Row } from './events.ts'
import type { Cursor } from './pagination.ts'
import { RelayFailure } from './relays.ts'
import './style.css'

interface SectionResult {
  items: Row[]
  partial: boolean
  more?: boolean
  cursor?: Cursor
}

type OnRows = (items: Row[], partial?: boolean) => void

function sectionState(load: (cursor: Cursor | undefined, onRows: OnRows) => Promise<SectionResult>) {
  let finalized: SectionResult = { items: [], partial: false }
  const [result, setResult] = createSignal(finalized)
  const [loading, setLoading] = createSignal(true)
  const [error, setError] = createSignal(false)

  async function request() {
    const previous = finalized
    setLoading(true)
    setError(false)
    setResult((current) => ({ ...current, partial: previous.partial }))
    try {
      const next = await load(previous.cursor, (items, partial = false) => setResult({
        ...previous,
        items: [...previous.items, ...items],
        partial: previous.partial || partial,
      }))
      finalized = {
        ...next,
        items: [...previous.items, ...next.items],
        partial: previous.partial || next.partial,
      }
      setResult(finalized)
    } catch (error) {
      if (error instanceof RelayFailure) setResult((current) => ({ ...current, partial: true }))
      setError(true)
    } finally {
      setLoading(false)
    }
  }

  void request()
  function more() {
    if (!loading()) void request()
  }

  return { result, error, loading, more }
}

function paginatedSection(load: ReturnType<typeof createClient>['apps'], toRow: typeof appRow) {
  return sectionState(async (cursor, onRows) => {
    const page = await load(cursor, (items, partial) => onRows(items.map(toRow), partial))
    return { ...page, items: page.items.map(toRow) }
  })
}

function ExternalLink(props: { url: string; label: string; children?: JSX.Element; class: string }) {
  return (
    <a class={props.class} href={props.url} target="_blank" rel="noopener noreferrer"
       aria-label={`${props.label} (opens in a new tab)`}>
      {props.children}
      <span class="external-arrow" aria-hidden="true">↗</span>
    </a>
  )
}

function ImageMark(props: { src?: string; initials: string; class: string }) {
  const [failedSrc, setFailedSrc] = createSignal<string>()
  return (
    <span class={props.class} aria-hidden="true">
      <span>{props.initials}</span>
      <Show when={props.src && props.src !== failedSrc() ? props.src : undefined} keyed>
        {(src) => (
          <img src={src} alt="" decoding="async"
               referrerpolicy="no-referrer" onError={() => setFailedSrc(src)} />
        )}
      </Show>
    </span>
  )
}

function initials(value: string) {
  const words = value.trim().split(/\s+/)
  return (words.length > 1 ? words.slice(0, 2).map((word) => Array.from(word)[0]).join('') :
    Array.from(value).slice(0, 2).join('')).toUpperCase()
}

const dateFormat = new Intl.DateTimeFormat('en', {
  month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
})

function Entry(props: { item: Row; id: string }) {
  const date = () => new Date((props.item.timestamp ?? 0) * 1000)
  return (
    <li class="entry">
      <Show when={props.id === 'apps'}>
        <ImageMark class="app-mark" src={props.item.icon} initials={initials(props.item.title)} />
      </Show>
      <Show when={props.id === 'repositories'}>
        <span class="repo-mark" aria-hidden="true">⟨/⟩</span>
      </Show>
      <div class="entry-text">
        <Show when={props.item.meta}>
          <div class="entry-meta">
            <span>{props.item.meta}</span>
            <time datetime={date().toISOString()}>{dateFormat.format(date())}</time>
          </div>
        </Show>
        <h3>{props.item.title}</h3>
        <Show when={props.item.detail}>
          <p>{props.item.detail}</p>
        </Show>
      </div>
      <ExternalLink class="external-button" url={props.item.url}
                    label={`Open ${props.item.title} on ${props.item.service}`} />
    </li>
  )
}

function Section(props: {
  id: string
  title: string
  symbol: string
  empty: string
  state: ReturnType<typeof sectionState>
}) {
  const result = props.state.result
  return (
    <section id={props.id} aria-labelledby={`${props.id}-title`} class="section">
      <h2 id={`${props.id}-title`}>
        <span class={`symbol ${props.symbol}`} aria-hidden="true" />
        {props.title}
        <Show when={props.state.loading()}>
          <span class="section-spinner" aria-hidden="true" />
        </Show>
      </h2>
      <Show when={result().items.length > 0}>
        <ul class="entries">
          <For each={result().items} keyed={(item) => item.key}>
            {(item) => <Entry item={item()} id={props.id} />}
          </For>
        </ul>
      </Show>
      <Show when={!result().items.length && !props.state.loading() && !props.state.error()}>
        <p class="empty">{result().partial ? 'No results from the available relays.' : props.empty}</p>
      </Show>
      <div class="section-status" role="status">
        <Show when={props.state.loading()}>
          <span class="visually-hidden">{result().cursor ? 'Loading more…' : 'Loading…'}</span>
        </Show>
        <Show when={props.state.error()}><p>Couldn’t load {result().cursor ? 'more items' : props.title.toLowerCase()}.</p></Show>
        <Show when={!props.state.loading() && !result().items.length && result().partial}>
          <p>Some relays were unavailable.</p>
        </Show>
      </div>
      <Show when={props.state.error() || result().more}>
        <button class="more" type="button" aria-controls={props.id}
                disabled={props.state.loading()} onClick={props.state.more}>
          {props.state.error() ? 'Retry' : 'Show more'}
          <span aria-hidden="true">{props.state.error() ? '↻' : '↓'}</span>
        </button>
      </Show>
    </section>
  )
}

function App() {
  const client = createClient()
  const [identity, setIdentity] = createSignal(profile())
  const [profileError, setProfileError] = createSignal(false)
  const [profileRelayNotice, setProfileRelayNotice] = createSignal(false)

  async function loadProfile() {
    setProfileError(false)
    setProfileRelayNotice(false)
    try {
      const result = await client.profile(setIdentity)
      setIdentity(result.identity)
      setProfileRelayNotice(!result.hasEvent && result.partial)
    } catch (error) {
      setProfileRelayNotice(error instanceof RelayFailure)
      setProfileError(true)
    }
  }

  void loadProfile()
  const apps = paginatedSection(client.apps, appRow)
  const repositories = paginatedSection(client.repositories, repositoryRow)
  const activity = sectionState((_, onRows) => client.activity(onRows))

  return (
    <div class="page">
      <main>
        <header class="profile">
          <div class="profile-heading">
            <ImageMark class="avatar" src={identity().picture} initials={initials(identity().name)} />
            <h1>{identity().name}</h1>
          </div>
          <Show when={identity().about}><p class="bio">{identity().about}</p></Show>
          <Show when={profileRelayNotice()}>
            <p class="section-status" role="status">Some relays were unavailable.</p>
          </Show>
          <Show when={profileError()}>
            <p class="section-status" role="status">Couldn’t load the Nostr profile.</p>
            <button class="more" type="button" onClick={loadProfile}>Retry profile</button>
          </Show>
        </header>
        <Section id="apps" title="Apps" symbol="grid" empty="No apps published yet." state={apps} />
        <Section id="repositories" title="Repositories" symbol="branch" empty="No repositories published yet." state={repositories} />
        <Section id="activity" title="Activity" symbol="pulse" empty="No recent activity." state={activity} />
      </main>
      <footer class="footer">
        <nav aria-label="Profiles" class="profile-links">
          <For each={profileLinks}>
            {(link) => (
              <ExternalLink class="profile-link" url={link.url} label={link.label}>
                {link.label}
              </ExternalLink>
            )}
          </For>
        </nav>
      </footer>
    </div>
  )
}

render(() => <App />, document.getElementById('app')!)
