# kaiwolfram.com

A read-only Nostr profile. The browser reads Kai Wolfram’s public profile, apps, repositories, and recent activity directly from relays.

## Develop and verify

Use Node.js 24 and npm.

```sh
npm ci
npm run dev
npm run check
npm run build
npm run preview
```

Open the production preview in a network-enabled browser. Check that the signed profile, app, repository, and activity rows appear, that the page fits mobile and desktop widths, and that each external button opens its destination in a new tab. The tests cover the 5/6 and 10/11 pagination boundaries, same-second timestamps, duplicates, relay failures, signature checks, and tag-only metadata.

A release row shows the version from the signed release event. Its Zapstore link opens the app’s current **Latest release** section. An older row can therefore open a newer version.

## Roll out on GitHub Pages

1. In the repository’s **Settings → Pages → Build and deployment**, select **GitHub Actions** as the source.
2. Push the project to `master`. The **GitHub Pages** workflow installs the locked dependencies, runs checks, builds the static site, and deploys `dist/`. Confirm the workflow succeeds and open its deployment URL.
3. Under **Settings → Pages → Custom domain**, save `kaiwolfram.com`. GitHub Actions deployments use this setting, so a `CNAME` file in the repository is unnecessary.
4. At the DNS provider, point the apex (`@`) at `kaiwolfram.github.io` using an ALIAS or ANAME if supported. For standard A records, use all four GitHub Pages addresses: `185.199.108.153`, `185.199.109.153`, `185.199.110.153`, and `185.199.111.153`. If you want `www.kaiwolfram.com` to redirect to the apex, add a `www` CNAME pointing at `kaiwolfram.github.io`.
5. After DNS resolves and GitHub provisions the certificate, enable **Enforce HTTPS** in **Settings → Pages**. Verify that `https://kaiwolfram.com` serves the site and that the browser can reach the relays from the custom domain.

[GitHub Pages publishing sources](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site) · [GitHub Pages custom domains](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site)
