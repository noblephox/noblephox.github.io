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
npm run lint             # ESLint
npm run typecheck        # TypeScript check
```

Set `SHOWCASE_REMOTE=1` to force cloning showcases from GitHub instead of staging local sibling checkouts.
