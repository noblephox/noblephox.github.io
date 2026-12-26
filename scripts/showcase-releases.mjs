#!/usr/bin/env node
/**
 * Keeps the showcases at the newest release of their projects (used by the deploy workflow).
 *
 * `ref` in `showcases.json` is the version that was last built and found working.
 *
 * Usage:
 *   node scripts/showcase-releases.mjs plan
 *       Prints the slugs, and whether any has a release newer than its `ref`, as
 *       GitHub Actions outputs.
 *   node scripts/showcase-releases.mjs build <slug> <dir>
 *       Builds and checks the newest release. If that fails, does the same with `ref`.
 *       Writes the version that worked to `<dir>/<slug>`.
 *   node scripts/showcase-releases.mjs record <dir>
 *       Makes the versions in `<dir>` the `ref`s in `showcases.json`.
 *   node scripts/showcase-releases.mjs verify
 *       Fails when a showcase is not at its newest release.
 */

import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

const ROOT = resolve(import.meta.dirname, "..")
const CONFIG = join(ROOT, "showcases.json")
const config = JSON.parse(readFileSync(CONFIG, "utf8"))

/** The highest plain version (v1.2.3) among the repository's tags. */
function newestRelease({ slug, repo }) {
  const tags = execFileSync(
    "git",
    ["ls-remote", "--tags", "--refs", `https://github.com/${repo}.git`],
    { encoding: "utf8" }
  )
  const versions = [...tags.matchAll(/refs\/tags\/v(\d+)\.(\d+)\.(\d+)$/gm)]
    .map((match) => match.slice(1).map(Number))
    .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2])
  if (versions.length === 0) throw new Error(`${slug}: ${repo} has no release`)
  return `v${versions.at(-1).join(".")}`
}

function buildAndCheck(slug, ref) {
  const run = (script, ...args) =>
    execFileSync("node", [join(ROOT, "scripts", script), "--only", slug, ...args], {
      stdio: "inherit",
    })
  run("build-showcases.mjs", "--ref", ref)
  run("smoke.mjs")
}

const commands = {
  plan() {
    const outdated = config.showcases.some((entry) => newestRelease(entry) !== entry.ref)
    console.log(`slugs=${JSON.stringify(config.showcases.map(({ slug }) => slug))}`)
    console.log(`outdated=${outdated}`)
  },

  build(slug, dir) {
    const entry = config.showcases.find((s) => s.slug === slug)
    if (!entry) throw new Error(`No showcase "${slug}" in showcases.json`)
    let working = newestRelease(entry)
    try {
      buildAndCheck(slug, working)
    } catch (error) {
      if (working === entry.ref) throw error
      console.log(
        `::error title=${entry.title} ${working}::Its showcase does not work, so the site keeps ${entry.ref}. Fix showcases/${slug}.`
      )
      working = entry.ref
      buildAndCheck(slug, working)
    }
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, slug), working)
  },

  record(dir) {
    for (const entry of config.showcases)
      entry.ref = readFileSync(join(dir, entry.slug), "utf8").trim()
    writeFileSync(CONFIG, `${JSON.stringify(config, null, 2)}\n`)
  },

  verify() {
    for (const entry of config.showcases) {
      const newest = newestRelease(entry)
      if (newest === entry.ref) continue
      console.log(`::error::${entry.title} is shown at ${entry.ref}, but ${newest} is out.`)
      process.exitCode = 1
    }
  },
}

const [command, ...args] = process.argv.slice(2)
if (!Object.hasOwn(commands, command)) throw new Error(`Unknown command: ${command}`)
commands[command](...args)
