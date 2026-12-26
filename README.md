# noblephox.github.io

Static Next.js site deployed to [https://noblephox.github.io](https://noblephox.github.io) via GitHub Actions Pages, with connected project showcases mounted under subpaths (configured in `showcases.json`).

The root page is a full-screen canvas animation (`src/app/pipes.tsx`) based on [pipes-rs](https://github.com/lhvy/pipes-rs) and [pipes.sh](https://github.com/pipeseroni/pipes.sh).

## Commands

```bash
npm install
npm run dev              # Local dev server for the landing site
npm run build            # Static export of the landing site into ./out
npm run build:showcases  # Build and mount connected showcases into ./out/<slug>/
npm run build:all        # Full static build (landing site + showcases)
npm run smoke            # Open everything in ./out in a browser (needs `npx playwright install chromium`)
npm run lint             # ESLint
npm run typecheck        # TypeScript check
```

Set `SHOWCASE_REMOTE=1` to force cloning showcases from GitHub instead of staging local sibling checkouts.

## Showcases

| Path | What it is |
|---|---|
| `/ashy/` | Ashy's docs, and its demo at `/ashy/demo/` |
| `/aegis/` | The Aegis panel on a made-up server |
| `/vault/` | Vault with made-up entries; any passphrase opens it |

None of them has a server. `showcases/<slug>/build.mjs` turns a copy of the project into a static export whose requests are answered in the browser, so changes live in the tab until it is reloaded. What Vault and Aegis have in common is in `showcases/lib/panel.mjs`. An adapter stops the build when a snippet it patches is gone.

To add one: an entry in `showcases.json`, `showcases/<slug>/build.mjs`, and `showcases/<slug>/smoke.mjs`, which says what must be on its pages.

## Updates

A release of a connected project updates the site by itself:

1. The project's release workflow sends `showcase-release` to this repository. It needs the secret `SITE_DISPATCH_TOKEN`: a fine-grained token with *Contents: read and write* on this repository only.
2. The deploy workflow builds every showcase at the newest `vX.Y.Z` tag of its project and opens it in a browser.
3. A release whose showcase does not work is not shown: the site keeps the version in `showcases.json`, everything else is updated, and the run fails to say so.
4. The versions that work are written back to `showcases.json`.

Once a day the workflow also looks for releases it was not told about.
