#!/usr/bin/env node
/**
 * Opens what was built into `./out` in a browser, before it is published.
 *
 * Each showcase says in `showcases/<slug>/smoke.mjs` what must be there. An error in a page or
 * a file that is missing fails it too.
 *
 * Usage:
 *   node scripts/smoke.mjs                 # the landing page and every showcase
 *   node scripts/smoke.mjs --only vault    # one showcase
 */

import { createReadStream, existsSync, readFileSync, statSync } from "node:fs"
import { createServer } from "node:http"
import { extname, join, normalize, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { chromium } from "playwright"

const ROOT = resolve(import.meta.dirname, "..")
const OUT = join(ROOT, "out")
const TIMEOUT_MS = 20_000
const TYPES = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "text/javascript",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".txt": "text/plain",
  ".wasm": "application/wasm",
}

/** Serves `./out` as GitHub Pages does. */
const server = createServer((request, response) => {
  const path = decodeURIComponent(new URL(request.url, "http://localhost").pathname)
  let file = join(OUT, normalize(path))
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html")
  const found = existsSync(file)
  if (!found) file = join(OUT, "404.html")
  response.writeHead(found ? 200 : 404, {
    "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
  })
  createReadStream(file)
    .on("error", () => response.end())
    .pipe(response)
})

async function checkLanding({ page, open }) {
  await open("/")
  // Something has been drawn on it.
  await page.waitForFunction(() => {
    const canvas = document.querySelector("canvas")
    const pixels = canvas
      ?.getContext("2d")
      .getImageData(0, 0, canvas.width, canvas.height).data
    return pixels?.some((value) => value > 0)
  })
}

async function run(browser, origin, name, mount, check) {
  const context = await browser.newContext()
  context.setDefaultTimeout(TIMEOUT_MS)
  const page = await context.newPage()
  const faults = []
  page.on("pageerror", (error) => faults.push(`page error: ${error.message}`))
  page.on("response", (response) => {
    if (response.url().startsWith(origin) && response.status() >= 400)
      faults.push(`${response.status()} ${response.url().slice(origin.length)}`)
  })
  try {
    await check({ page, open: (path) => page.goto(`${origin}${mount}${path}`) })
    await page.waitForLoadState("networkidle")
  } catch (error) {
    faults.push(error.message)
  }
  await context.close()
  console.log(faults.length ? `✗ ${name}\n  ${faults.join("\n  ")}` : `✓ ${name}`)
  return faults.length === 0
}

const onlyIdx = process.argv.indexOf("--only")
const only = onlyIdx >= 0 ? process.argv[onlyIdx + 1] : null
const { showcases } = JSON.parse(readFileSync(join(ROOT, "showcases.json"), "utf8"))
const targets = [
  { name: "landing", mount: "", check: checkLanding },
  ...(await Promise.all(
    showcases.map(async ({ slug, mount }) => ({
      name: slug,
      mount,
      check: (await import(pathToFileURL(join(ROOT, "showcases", slug, "smoke.mjs")).href)).check,
    }))
  )),
].filter(({ name }) => !only || name === only)
if (targets.length === 0) throw new Error(`Nothing called "${only}" to check`)

await new Promise((done) => server.listen(0, "127.0.0.1", done))
const origin = `http://127.0.0.1:${server.address().port}`
const browser = await chromium.launch()
const results = await Promise.all(
  targets.map(({ name, mount, check }) => run(browser, origin, name, mount, check))
)
await browser.close()
server.close()
if (results.includes(false)) process.exit(1)
