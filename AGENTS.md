# Repository guidance

## Development

- Use Node.js 24 and npm. Install the locked dependencies with `npm ci`. The client uses Solid 2, TypeScript, Vite, and `@solidjs/vite-plugin`. Import the DOM renderer from `@solidjs/web` and use `@solidjs/web` as the JSX import source.
- Run `npm run dev` for development, `npm run check` for type checking and tests, and `npm run build` followed by `npm run preview` to verify the production bundle.
- Keep the site static and deployable as Vite's `dist/` on GitHub Pages. Relay queries run in the visitor's browser. Keep secrets and signing out of the project. Rollout steps are in the README.

## Nostr behavior

- Decode the configured public key once. Verify event hashes and signatures and enforce the author and kind filters even if a relay ignores them. Read only `name`, `about`, and `picture` tags from the newest kind 0. Leave its content untouched. Use the fallback name and initials when needed, and omit an empty bio.
- Discover the latest kind 10002 via the bootstrap relays. Use its write and unmarked relays with the bootstrap relays as fallback. Include `index.ngit.dev` for Git queries. Close stored subscriptions on EOSE, failure, or timeout.
- Read kind 32267 listings and kind 30063 releases from Zapstore's relay only when the configured key signed them. Keep repository announcements and listings ordered by event time, newest first. Deduplicate addressable entries by their `d` tag for this single author and kind.
- Paginate Apps and Repositories independently. Fetch six distinct candidates for the first five visible rows and eleven for each subsequent ten. Use the extra candidate to control **Show more**. Preserve the displayed rows and cursor for retry when a page fails. Include same-second events at the cursor without repeating rows.
- Activity merges up to six candidates each from issues, app releases, kind 1 posts and replies, and kind 1111 comments. Show five distinct events without pagination. Keep section loading, empties, and errors independent.
- Preserve the external deep links and relay hints. A release row shows its exact version and links to Zapstore's current `#latest-release` section.
