export const npub = 'npub1tq8sx9kt0uq90qj7py2upgej3vsl4rlehhyyh6gudvylfzud060qtlr7q8'

export const profileLinks = [
  { label: 'Nostr Profile', url: `https://jumble.social/users/${npub}` },
  { label: 'GitWorkshop', url: `https://gitworkshop.dev/${npub}` },
  { label: 'GitHub', url: 'https://github.com/kaiwolfram' },
  { label: 'Zapstore', url: `https://zapstore.dev/profile/${npub}` },
]

export const kinds = {
  profile: 0,
  post: 1,
  comment: 1111,
  issue: 1621,
  relayList: 10002,
  release: 30063,
  repository: 30617,
  app: 32267,
}
