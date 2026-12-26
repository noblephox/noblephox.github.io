#!/usr/bin/env node
/**
 * Project Showcase Connector for noblephox.github.io
 *
 * Reads `showcases.json`, stages each connected repository (from a local sibling
 * checkout when developing locally, or via `git clone` in CI), runs its static
 * export adapter, and mounts the output under `./out/<slug>/`.
 *
 * Usage:
 *   node scripts/build-showcases.mjs                    # build all showcases
 *   node scripts/build-showcases.mjs --only ashy        # build one showcase
 *   node scripts/build-showcases.mjs --only ashy --ref v4.0.0  # that version of it
 *   SHOWCASE_REMOTE=1 node scripts/build-showcases.mjs  # force git clone
 */

import { execFileSync } from "node:child_process"
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const WORK_DIR = realpathSync(mkdtempSync(join(tmpdir(), "noblephox-showcases-")))
const OUT_ROOT = join(ROOT, "out")

const args = process.argv.slice(2)
const onlyIdx = args.indexOf("--only")
const onlySlug = onlyIdx >= 0 ? args[onlyIdx + 1] : null
const refIdx = args.indexOf("--ref")
const onlyRef = refIdx >= 0 ? args[refIdx + 1] : null

const EXCLUDED_DIRS = new Set([
  ".git",
  "node_modules",
  ".next",
  ".next-check",
  ".next-preview",
  ".next-serve",
  "out",
  "test-results",
  ".visual",
  ".claude",
])

function run(cmd, cmdArgs, cwd) {
  execFileSync(cmd, cmdArgs, {
    cwd,
    stdio: "inherit",
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" },
  })
}

/** A checkout of the repository beside this one; `sub` is where its app lives. */
function findLocalSibling(repoName, sub) {
  const candidates = [
    resolve(ROOT, "..", repoName),
    resolve(ROOT, "..", "..", repoName, "github"),
  ]
  for (const dir of candidates) {
    if (existsSync(join(dir, sub, "package.json"))) return join(dir, sub)
  }
  return null
}

/** Puts the entry's app (`entry.dir` of its repository, or all of it) into `stageDir`. */
function stageSource(entry, stageDir) {
  const repoName = entry.repo.split("/").pop()
  const sub = entry.dir ?? "."
  const siblingDir = findLocalSibling(repoName, sub)
  const useLocal =
    !process.env.CI &&
    process.env.SHOWCASE_REMOTE !== "1" &&
    !onlyRef &&
    siblingDir !== null

  rmSync(stageDir, { recursive: true, force: true })
  mkdirSync(dirname(stageDir), { recursive: true })

  if (useLocal) {
    console.log(`[showcase:${entry.slug}] Staging local sibling ${siblingDir}`)
    cpSync(siblingDir, stageDir, {
      recursive: true,
      filter: (src) => {
        const rel = src.slice(siblingDir.length).replace(/^\/+/, "")
        if (!rel) return true
        const top = rel.split("/")[0]
        return !EXCLUDED_DIRS.has(top)
      },
    })
    const siblingModules = join(siblingDir, "node_modules")
    if (existsSync(siblingModules)) {
      if (process.platform === "darwin") {
        // APFS clonefile: instant copy-on-write without symlink issues for Turbopack
        run("cp", ["-cR", siblingModules, join(stageDir, "node_modules")], stageDir)
      } else {
        // Links as they are: rewritten to absolute ones, `next` would run from the sibling.
        cpSync(siblingModules, join(stageDir, "node_modules"), {
          recursive: true,
          verbatimSymlinks: true,
        })
      }
    } else {
      run("npm", ["ci"], stageDir)
    }
    return
  }

  const cloneDir = `${stageDir}-repo`
  const cloneUrl = `https://github.com/${entry.repo}.git`
  console.log(
    `[showcase:${entry.slug}] Cloning ${cloneUrl} (ref: ${entry.ref})`
  )
  run(
    "git",
    ["clone", "--depth", "1", "--branch", entry.ref, cloneUrl, cloneDir],
    ROOT
  )
  renameSync(join(cloneDir, sub), stageDir)
  run("npm", ["ci"], stageDir)
}

async function main() {
  const config = JSON.parse(readFileSync(join(ROOT, "showcases.json"), "utf8"))
  if (onlyRef && !onlySlug) throw new Error("--ref needs --only <slug>")
  const entries = (config.showcases ?? [])
    .filter((s) => !onlySlug || s.slug === onlySlug)
    .map((s) => (onlyRef ? { ...s, ref: onlyRef } : s))

  if (entries.length === 0) {
    throw new Error(
      onlySlug
        ? `No showcase found with slug "${onlySlug}" in showcases.json`
        : "No showcases configured in showcases.json"
    )
  }

  mkdirSync(OUT_ROOT, { recursive: true })

  try {
    for (const entry of entries) {
      const mount = entry.mount.startsWith("/")
        ? entry.mount.replace(/\/+$/, "")
        : `/${entry.mount.replace(/\/+$/, "")}`
      const stageDir = join(WORK_DIR, entry.slug)
      const outDir = join(OUT_ROOT, mount.slice(1))

      stageSource(entry, stageDir)

      const adapterPath = resolve(ROOT, entry.adapter)
      const adapterMod = await import(pathToFileURL(adapterPath).href)
      if (typeof adapterMod.buildShowcase !== "function") {
        throw new Error(
          `Adapter ${entry.adapter} must export async function buildShowcase(ctx)`
        )
      }

      rmSync(outDir, { recursive: true, force: true })
      mkdirSync(outDir, { recursive: true })

      await adapterMod.buildShowcase({
        slug: entry.slug,
        title: entry.title,
        mount,
        stageDir,
        outDir,
        rootDir: ROOT,
      })

      console.log(
        `[showcase:${entry.slug}] Mounted static showcase at out${mount}/`
      )
    }
  } finally {
    if (process.env.SHOWCASE_KEEP_WORK !== "1") {
      rmSync(WORK_DIR, { recursive: true, force: true })
    }
  }

  // Ensure GitHub Pages serves Next.js `_next/` static assets cleanly.
  writeFileSync(join(OUT_ROOT, ".nojekyll"), "")
  console.log("Showcase build complete.")
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
