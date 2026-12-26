/**
 * What the adapters of panels built on Ashy (Vault, Aegis) share: turning a staged panel, which
 * needs a server, into a static export whose requests are answered inside the browser.
 *
 * Every patch must find its target. A release that moved it stops the build, and the site keeps
 * the version it has.
 */

import { execFileSync } from "node:child_process"
import {
  cpSync,
  existsSync,
  globSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"

const THEME_RESTORE_SCRIPT =
  "(function(){try{var d=document.documentElement,c=document.cookie,g=function(n){var m=c.match(new RegExp('(?:^|;\\\\s*)ashy_'+n+'=([^;]+)'));return m&&decodeURIComponent(m[1])};var m=g('mode');if(m==='light'||m==='dark'){d.dataset.mode=m;d.classList.remove('light','dark');d.classList.add(m)}['theme','gray','contrast'].forEach(function(n){var v=g(n);if(v)d.dataset[n]=v})}catch(e){}})()"

export class Stage {
  constructor(slug, dir) {
    this.slug = slug
    this.dir = dir
  }

  read(rel) {
    return readFileSync(join(this.dir, rel), "utf8")
  }

  write(rel, content) {
    writeFileSync(join(this.dir, rel), content)
  }

  /** Replaces `target` (all of it, for a /g pattern). Fails when it is not there. */
  swap(rel, target, replacement) {
    const src = this.read(rel)
    const found =
      typeof target === "string" ? src.includes(target) : src.search(target) >= 0
    if (!found) {
      throw new Error(
        `[${this.slug}-adapter] Expected snippet not found in ${rel}:\n${target}`
      )
    }
    this.write(rel, src.replace(target, replacement))
  }

  /** The files under the stage that match `pattern` and contain `text`. */
  filesWith(pattern, text) {
    return globSync(pattern, { cwd: this.dir }).filter((rel) =>
      this.read(rel).includes(text)
    )
  }

  copyIn(from, rel) {
    cpSync(from, join(this.dir, rel))
  }

  remove(...rels) {
    for (const rel of rels)
      rmSync(join(this.dir, rel), { recursive: true, force: true })
  }
}

/**
 * The patches every panel needs. `lib/demo-server.ts`, which the adapter puts there, must
 * export `demoFetch(path, init)`; it answers what the panel's `/api` would.
 */
export function makeStatic(stage, { mount, headers = {} }) {
  stage.write(
    "next.config.ts",
    `import type { NextConfig } from "next"

const nextConfig: NextConfig = {
  output: "export",
  basePath: ${JSON.stringify(mount)},
  trailingSlash: true,
  images: { unoptimized: true },
  instrumentationClientInject: ["./lib/page-opening.ts"],
  turbopack: { root: ${JSON.stringify(stage.dir)} },
  experimental: {
    optimizePackageImports: [
      "recharts",
      "@base-ui/react",
      "@tanstack/react-table",
      "lucide-react",
    ],
  },
}

export default nextConfig
`
  )

  stage.remove(
    "proxy.ts",
    "app/api",
    "app/healthz",
    "app/login",
    "app/studio",
    "tests",
    "e2e",
    "playwright.config.ts",
    "vitest.config.ts"
  )

  // There is no request to read cookies and headers from: everybody gets the same page.
  stage.write(
    "lib/demo-next-headers.ts",
    `export async function cookies() {
  return { get: (_name: string): { value: string } | undefined => undefined }
}

export async function headers() {
  return new Headers(${JSON.stringify(headers)})
}
`
  )
  for (const rel of stage.filesWith("{app,lib}/**/*.{ts,tsx}", '"next/headers"'))
    if (rel !== "lib/demo-next-headers.ts")
      stage.swap(rel, /from "next\/headers"/g, 'from "@/lib/demo-next-headers"')
  for (const rel of stage.filesWith("app/**/*.tsx", '"force-dynamic"'))
    stage.swap(rel, /export const dynamic = "force-dynamic";?\n/, "")

  // The browser's own clock: the time of the build is long over.
  const layouts = stage.filesWith("app/*/layout.tsx", "new Date().toISOString()")
  if (layouts.length !== 1)
    throw new Error(`[${stage.slug}-adapter] Expected one layout with a clock`)
  stage.swap(layouts[0], "new Date().toISOString()", "null")

  // Saved theme cookies are taken over before the first paint, then by the provider.
  stage.swap(
    "app/layout.tsx",
    /(dangerouslySetInnerHTML=\{\{ __html: MODE_SCRIPT \}\}\s*\/>)/,
    `$1
        <script dangerouslySetInnerHTML={{ __html: ${JSON.stringify(THEME_RESTORE_SCRIPT)} }} />`
  )
  stage.swap(
    "components/theme-provider.tsx",
    "if (shareThemeCookies(cookieScope)) syncFromCookies()",
    "shareThemeCookies(cookieScope)\n    syncFromCookies()"
  )

  stage.swap("kit.config.ts", `logo: "/logo.svg"`, `logo: ${JSON.stringify(`${mount}/logo.svg`)}`)

  // The one place where the browser asks the server.
  stage.swap(
    "lib/api.ts",
    "response = await fetch(`${API_PREFIX}${path}`, {",
    "response = await demoFetch(path, {"
  )
  stage.write(
    "lib/api.ts",
    `import { demoFetch } from "@/lib/demo-server"\n${stage.read("lib/api.ts")}`
  )
}

export function buildStatic(stage, outDir, env = {}) {
  console.log(`[showcase:${stage.slug}] Building static export...`)
  execFileSync("npx", ["next", "build"], {
    cwd: stage.dir,
    stdio: "inherit",
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", ...env },
  })
  const built = join(stage.dir, "out")
  if (!existsSync(built))
    throw new Error(`[showcase:${stage.slug}] Expected static output at ${built}`)
  cpSync(built, outDir, { recursive: true })
}
