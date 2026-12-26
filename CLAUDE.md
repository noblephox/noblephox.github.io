# noblephox.github.io

Static Next.js 16 site deployed to https://noblephox.github.io/ via GitHub Actions Pages (`.github/workflows/deploy.yml`), with a showcase connector (`showcases.json`, `scripts/build-showcases.mjs`, `showcases/<slug>/build.mjs`) that mounts connected project showcases under subpaths in `./out/`.

- Keep `AGENTS.md`, `CLAUDE.md`, and `GEMINI.md` identical (three real files, no symlinks).
- No machine-specific paths in tracked files.
- The deploy workflow publishes new releases of the connected projects without anybody looking (see *Updates* in `README.md`). After changing an adapter, run `npm run build:showcases -- --only <slug>` and `npm run smoke -- --only <slug>`.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
