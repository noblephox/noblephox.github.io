/**
 * Static-export adapter for `noblephox/ashy`.
 *
 * Transforms a staged copy of the Ashy repository into a self-contained static
 * Next.js export mounted at `basePath: mount` (default `/ashy`), with Ashy's
 * in-memory mock backend wired directly into the browser so every docs page
 * and every interactive Demo screen runs live on GitHub Pages with no server.
 */

import { execFileSync } from "node:child_process"
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"

function read(dir, rel) {
  return readFileSync(join(dir, rel), "utf8")
}

function write(dir, rel, content) {
  writeFileSync(join(dir, rel), content)
}

function replaceExact(dir, rel, target, replacement) {
  const src = read(dir, rel)
  if (!src.includes(target)) {
    throw new Error(`[ashy-adapter] Expected snippet not found in ${rel}:\n${target}`)
  }
  write(dir, rel, src.replace(target, replacement))
}

function buildStaticMock(stageDir) {
  let routeSrc = read(stageDir, "app/mock-backend/[...path]/route.ts")

  // Replace Next.js server types with standard Web Fetch API Request/Response
  // so the exact same mock router runs in both Node SSG and the browser.
  routeSrc = routeSrc
    .replace(
      'import { NextResponse, type NextRequest } from "next/server"',
      ""
    )
    .replace(/\bNextRequest\b/g, "Request")
    .replace(/\bNextResponse\.json\(/g, "Response.json(")
    .replace(
      /const ENABLED =\s*process\.env\.NODE_ENV !== "production" \|\| process\.env\.SHOWCASE_MOCK === "1"/,
      "const ENABLED = true"
    )
    .replace(
      /request\.nextUrl\.searchParams/g,
      "new URL(request.url).searchParams"
    )
    .replace(
      /export const GET = handle[\s\S]*$/,
      `
export async function staticMockFetch(
  path: string,
  init: RequestInit = {}
): Promise<Response> {
  const clean = path.startsWith("/") ? path : \`/\${path}\`
  const url = new URL(\`http://ashy.local\${clean}\`)
  const segments = url.pathname.replace(/^\\/+/, "").split("/").filter(Boolean)
  const req = new Request(url.toString(), {
    method: init.method ?? "GET",
    headers: init.headers,
    body: init.body,
  })
  return handle(req, { params: Promise.resolve({ path: segments }) })
}
`
    )

  write(stageDir, "lib/static-mock.ts", routeSrc)
}

function patchApiClients(stageDir) {
  // 1. Browser client (`lib/api.ts`) -> route `/api/*` directly to in-browser mock
  replaceExact(
    stageDir,
    "lib/api.ts",
    `export const API_PREFIX = "/api"`,
    `import { staticMockFetch } from "@/lib/static-mock"\n\nexport const API_PREFIX = "/api"`
  )
  replaceExact(
    stageDir,
    "lib/api.ts",
    `    response = await fetch(\`\${API_PREFIX}\${path}\`, {
      credentials: "same-origin",
      ...init,
      headers,
      signal,
    })`,
    `    response = await staticMockFetch(path, {
      ...init,
      headers,
      signal,
    })`
  )

  // 2. Server-side fleet client (`lib/server-api.ts`) -> resolve in-process at SSG build time
  const serverApi = `import { ApiError } from "@/lib/api"
import { staticMockFetch } from "@/lib/static-mock"
import { notFound } from "next/navigation"

export async function backend<T>(
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const response = await staticMockFetch(path, init)
  if (!response.ok) {
    const text = await response.text().catch(() => "")
    throw new ApiError(response.status, text || response.statusText)
  }
  if (response.status === 204) return undefined as T
  return (await response.json()) as T
}

export async function orNotFound<T>(promise: Promise<T>): Promise<T> {
  try {
    return await promise
  } catch (caught) {
    if (caught instanceof ApiError && caught.status === 404) notFound()
    throw caught
  }
}
`
  write(stageDir, "lib/server-api.ts", serverApi)

  // 3. Operator name (no `next/headers` in static export)
  write(
    stageDir,
    "lib/operator.ts",
    `import { DEFAULT_OPERATOR_NAME } from "@/lib/ashy-meta"

export async function getOperator(): Promise<string | null> {
  return null
}

export async function getOperatorName(): Promise<string> {
  return DEFAULT_OPERATOR_NAME
}
`
  )
}

function patchLayoutsAndBasePath(stageDir, mount) {
  // 1. next.config.ts -> static export with basePath
  write(
    stageDir,
    "next.config.ts",
    `import type { NextConfig } from "next"

const nextConfig: NextConfig = {
  output: "export",
  basePath: ${JSON.stringify(mount)},
  trailingSlash: true,
  images: { unoptimized: true },
  turbopack: {
    root: ${JSON.stringify(stageDir)},
  },
  experimental: {
    optimizePackageImports: ["lucide-react", "recharts"],
  },
}

export default nextConfig
`
  )

  // 2. Static asset paths (`<img>` and docs-index fetch don't auto-prepend basePath)
  replaceExact(
    stageDir,
    "kit.config.ts",
    `logo: "/logo.svg",`,
    `logo: ${JSON.stringify(`${mount}/logo.svg`)},`
  )
  replaceExact(
    stageDir,
    "app/(docs)/foundations/icons/page.tsx",
    `logo: "/logo.svg",`,
    `logo: ${JSON.stringify(`${mount}/logo.svg`)},`
  )
  replaceExact(
    stageDir,
    "app/demo/_lib/demo-auth.ts",
    `export const DEMO_OPERATOR_AVATAR = "/demo-avatar.jpg"`,
    `export const DEMO_OPERATOR_AVATAR = ${JSON.stringify(`${mount}/demo-avatar.jpg`)}`
  )

  // 3. docs-index.json -> static route handler
  replaceExact(
    stageDir,
    "app/(docs)/docs-index.json/route.ts",
    `export async function GET()`,
    `export const dynamic = "force-static"\n\nexport async function GET()`
  )

  // 4. Preserve basePath in history.replaceState (`hooks/use-search-state.ts`)
  // Older Ashy snapshots passed `usePathname()` directly; newer Ashy already uses `window.location.pathname`.
  const searchStateSrc = read(stageDir, "hooks/use-search-state.ts")
  const legacySearchTarget = `\`\${qs ? \`\${pathname}?\${qs}\` : pathname}\${hash}\``
  if (searchStateSrc.includes(legacySearchTarget)) {
    write(
      stageDir,
      "hooks/use-search-state.ts",
      searchStateSrc.replace(
        legacySearchTarget,
        `\`\${qs ? \`\${window.location.pathname}?\${qs}\` : window.location.pathname}\${hash}\``
      )
    )
  }

  // 5. Root layout (`app/layout.tsx`) -> remove `cookies()` / `headers()` and
  // restore saved mode/theme/gray/contrast cookies pre-paint in the browser.
  const THEME_RESTORE_SCRIPT =
    "(function(){try{var c=document.cookie;var m=c.match(/(?:^|;\\s*)ashy_mode=([^;]+)/);if(m&&(m[1]==='light'||m[1]==='dark')){document.documentElement.dataset.mode=m[1];document.documentElement.classList.remove('light','dark');document.documentElement.classList.add(m[1])}var t=c.match(/(?:^|;\\s*)ashy_theme=([^;]+)/);if(t&&t[1])document.documentElement.dataset.theme=decodeURIComponent(t[1]);var g=c.match(/(?:^|;\\s*)ashy_gray=([^;]+)/);if(g&&g[1])document.documentElement.dataset.gray=decodeURIComponent(g[1]);var k=c.match(/(?:^|;\\s*)ashy_contrast=([^;]+)/);if(k&&k[1])document.documentElement.dataset.contrast=decodeURIComponent(k[1])}catch(e){}})()"

  let rootLayout = read(stageDir, "app/layout.tsx")
  rootLayout = rootLayout
    .replace('import { cookies, headers } from "next/headers"\n', "")
    .replace(
      /export async function generateViewport\(\): Promise<Viewport> \{[\s\S]*?\n\}\n/,
      `export function generateViewport(): Viewport {
  const gray = resolveDefaultGray(ashyMeta)
  const contrast = resolveDefaultContrast(ashyMeta)
  const defaultMode = resolveDefaultMode(ashyMeta)
  return {
    themeColor: [
      {
        media: "(prefers-color-scheme: dark)",
        color: pageBgOf("dark", contrast, gray),
      },
      {
        media: "(prefers-color-scheme: light)",
        color: pageBgOf(defaultMode, contrast, gray),
      },
      {
        color: pageBgOf(defaultMode, contrast, gray),
      },
    ],
  }
}
`
    )
    .replace(
      /\/\/ Per-request CSP nonce[\s\S]*?const initialPageSizes = parsePageSizePrefsCookie\([\s\S]*?\)\n/,
      `const nonce = undefined
  const initialMode = resolveDefaultMode(ashyMeta)
  const initialTheme = resolveDefaultTheme(ashyMeta)
  const initialGray = resolveDefaultGray(ashyMeta)
  const initialContrast = resolveDefaultContrast(ashyMeta)
  const initialColumns = {}
  const initialPageSizes = {}
`
    )
    .replace(
      "<script\n          nonce={nonce}\n          dangerouslySetInnerHTML={{ __html: SIDEBAR_AUTO_FOLD_SCRIPT }}",
      `<script dangerouslySetInnerHTML={{ __html: ${JSON.stringify(THEME_RESTORE_SCRIPT)} }} />
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{ __html: SIDEBAR_AUTO_FOLD_SCRIPT }}`
    )
  write(stageDir, "app/layout.tsx", rootLayout)

  // 6. Docs layout -> remove `cookies()`, prefix `paletteIndexUrl`, wrap Suspense
  let docsLayout = read(stageDir, "app/(docs)/layout.tsx")
  docsLayout = docsLayout
    .replace(
      'import { cookies } from "next/headers"',
      'import { Suspense } from "react"'
    )
    .replace(
      /const cookieStore = await cookies\(\)\s*const sidebarState = cookieStore\.get\("sidebar_state"\)\?\.value\s*const defaultOpen = sidebarState === undefined \? true : sidebarState === "true"/,
      "const defaultOpen = true"
    )
    .replace(
      'paletteIndexUrl="/docs-index.json"',
      `paletteIndexUrl=${JSON.stringify(`${mount}/docs-index.json`)}`
    )
    .replace("{children}", "<Suspense fallback={null}>{children}</Suspense>")
  write(stageDir, "app/(docs)/layout.tsx", docsLayout)

  // 7. Demo layout -> remove `cookies()` & `redirect()`, wrap Suspense
  let demoLayout = read(stageDir, "app/demo/(ashy)/layout.tsx")
  demoLayout = demoLayout
    .replace('import { cookies } from "next/headers"\n', "")
    .replace('import { redirect } from "next/navigation"\n', "")
    .replace(
      /const cookieStore = await cookies\(\)[\s\S]*?const defaultOpen = sidebarState === undefined \? true : sidebarState === "true"/,
      "const defaultOpen = true"
    )
    .replace("{children}", "<Suspense fallback={null}>{children}</Suspense>")
  write(stageDir, "app/demo/(ashy)/layout.tsx", demoLayout)

  // 8. skeleton-rows.ts -> no `cookies()`
  write(
    stageDir,
    "app/demo/(ashy)/_components/skeleton-rows.ts",
    `export async function skeletonRows(
  _tableKey: string,
  fallback: number,
  cap?: number
): Promise<number> {
  return cap !== undefined ? Math.min(fallback, cap) : fallback
}
`
  )
}

function patchDemoPages(stageDir) {
  // Remove `export const dynamic = "force-dynamic"` from static-exported demo pages
  const forceDynamicPages = [
    "app/demo/(ashy)/groups/(list)/page.tsx",
    "app/demo/(ashy)/policies/(list)/page.tsx",
    "app/demo/(ashy)/reports/(list)/page.tsx",
    "app/demo/(ashy)/stream/page.tsx",
    "app/demo/(ashy)/schedules/page.tsx",
  ]
  for (const rel of forceDynamicPages) {
    const src = read(stageDir, rel)
    write(stageDir, rel, src.replace(/export const dynamic = "force-dynamic"\n*/g, ""))
  }

  // Schedules page (remove `cookies()`)
  write(
    stageDir,
    "app/demo/(ashy)/schedules/page.tsx",
    `import { Suspense } from "react"

import Loading from "@/app/demo/(ashy)/schedules/loading"
import { SchedulesScreen } from "@/app/demo/(ashy)/_components/schedules-screen"
import { serverFleetApi } from "@/app/demo/_lib/fleet-server-api"

export const metadata = { title: "Schedules" }

export default async function DemoSchedulesPage() {
  const initial = await serverFleetApi.schedules()
  return (
    <Suspense fallback={<Loading />}>
      <SchedulesScreen initial={initial} initialPageSize={20} />
    </Suspense>
  )
}
`
  )

  // Items list page (default initial page; client useSearchState handles all filters/sorts live)
  write(
    stageDir,
    "app/demo/(ashy)/items/(list)/page.tsx",
    `import { ItemsScreen } from "@/app/demo/(ashy)/_components/items-screen"
import { serverDemoApi } from "@/app/demo/_lib/server-api"

export const metadata = { title: "Items" }

export default async function DemoItemsPage() {
  const initial = await serverDemoApi.items({ sort: "name", page: 1 })
  const initialQueryKey = \`||||||||name|1|\${initial.pageSize}\`
  return (
    <ItemsScreen
      initial={initial}
      initialQueryKey={initialQueryKey}
      urlPageSize={undefined}
    />
  )
}
`
  )

  // Executions list page
  write(
    stageDir,
    "app/demo/(ashy)/executions/(list)/page.tsx",
    `import { ExecutionsScreen } from "@/app/demo/(ashy)/_components/executions-screen"
import { serverFleetApi } from "@/app/demo/_lib/fleet-server-api"

export const metadata = { title: "Executions" }

export default async function DemoExecutionsPage() {
  const [initial, allGroups, allChecks] = await Promise.all([
    serverFleetApi.executions({ sort: "-firedAt", page: 1 }),
    serverFleetApi.groups(),
    serverFleetApi.checks(),
  ])
  const initialQueryKey = \`||-firedAt|1|\${initial.pageSize}\`
  const groupOptions = allGroups.map((g) => ({ value: g.id, label: g.name }))
  const checkOptions = allChecks.map((c) => ({ value: c.slug, label: c.name }))
  return (
    <ExecutionsScreen
      initial={initial}
      groupOptions={groupOptions}
      checkOptions={checkOptions}
      initialQueryKey={initialQueryKey}
      urlPageSize={undefined}
    />
  )
}
`
  )

  // Activity list page
  write(
    stageDir,
    "app/demo/(ashy)/activity/page.tsx",
    `import { ActivityScreen } from "@/app/demo/(ashy)/_components/activity-screen"
import { serverDemoApi } from "@/app/demo/_lib/server-api"

export const metadata = { title: "Activity" }

export default async function DemoActivityPage() {
  const initial = await serverDemoApi.activity({
    scope: "all",
    sort: "-at",
    page: 1,
  })
  const initialQueryKey = \`|||all|||-at|1|\${initial.pageSize}\`
  return (
    <ActivityScreen
      initial={initial}
      initialQueryKey={initialQueryKey}
      urlPageSize={undefined}
    />
  )
}
`
  )

  // System page
  write(
    stageDir,
    "app/demo/(ashy)/system/page.tsx",
    `import { Suspense } from "react"

import Loading from "@/app/demo/(ashy)/system/loading"
import { SystemScreen } from "@/app/demo/(ashy)/_components/system-screen"
import { serverFleetApi } from "@/app/demo/_lib/fleet-server-api"

export const metadata = { title: "System" }

export default async function DemoSystemPage() {
  const [initialEvents, initialAudit, newestEvents, reportsHub, policies] =
    await Promise.all([
      serverFleetApi.systemEvents({ sort: "-at", page: 1 }),
      serverFleetApi.systemAudit({ sort: "-at", page: 1 }),
      serverFleetApi.systemEvents({ page: 1, pageSize: 100 }),
      serverFleetApi.reportsHub(),
      serverFleetApi.policies(),
    ])

  const levels = { ok: 0, info: 0, warn: 0, danger: 0 }
  for (const event of newestEvents.items) levels[event.severity] += 1
  const latest = [...newestEvents.items]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 5)

  const initialEventsQueryKey = \`|||-at|1|\${initialEvents.pageSize}\`
  const initialAuditQueryKey = \`||-at|1|\${initialAudit.pageSize}\`

  return (
    <Suspense fallback={<Loading />}>
      <SystemScreen
        initialEvents={initialEvents}
        initialAudit={initialAudit}
        initialEventsQueryKey={initialEventsQueryKey}
        initialAuditQueryKey={initialAuditQueryKey}
        eventsUrlPageSize={undefined}
        auditUrlPageSize={undefined}
        board={{ latest, levels }}
        summary={{
          evaluatedStreams: reportsHub.totals.streams,
          activePolicies: policies.length,
          totalAuditEntries: initialAudit.total,
        }}
      />
    </Suspense>
  )
}
`
  )

  // Rules page (no `searchParams` at build time; client useSearchState handles `?inspect=`)
  write(
    stageDir,
    "app/demo/(ashy)/rules/page.tsx",
    `import { RulesScreen } from "@/app/demo/(ashy)/_components/rules-screen"
import { serverDemoApi } from "@/app/demo/_lib/server-api"

export const metadata = { title: "Rules" }

export default async function DemoRulesPage() {
  const [rules, itemsPage] = await Promise.all([
    serverDemoApi.rules(),
    serverDemoApi.items({ pageSize: 100 }),
  ])
  return (
    <RulesScreen
      initialRules={rules}
      targetItems={itemsPage.items.map((item) => ({
        value: item.id,
        label: item.name,
        detail: \`\${item.category} · \${item.owner}\`,
      }))}
      initialInspectId={null}
    />
  )
}
`
  )

  // Add `generateStaticParams()` to all 8 dynamic detail/edit routes
  const staticParamsAdditions = [
    [
      "app/demo/(ashy)/items/[id]/page.tsx",
      `export async function generateStaticParams() {
  const { items } = await serverDemoApi.items({ pageSize: 200 })
  return items.map((item) => ({ id: item.id }))
}\n`,
    ],
    [
      "app/demo/(ashy)/items/[id]/edit/page.tsx",
      `export async function generateStaticParams() {
  const { items } = await serverDemoApi.items({ pageSize: 200 })
  return items.map((item) => ({ id: item.id }))
}\n`,
    ],
    [
      "app/demo/(ashy)/groups/[id]/page.tsx",
      `export async function generateStaticParams() {
  const groups = await serverFleetApi.groups()
  return groups.map((group) => ({ id: group.id }))
}\n`,
    ],
    [
      "app/demo/(ashy)/groups/[id]/edit/page.tsx",
      `export async function generateStaticParams() {
  const groups = await serverFleetApi.groups()
  return groups.map((group) => ({ id: group.id }))
}\n`,
    ],
    [
      "app/demo/(ashy)/policies/[id]/page.tsx",
      `export async function generateStaticParams() {
  const policies = await serverFleetApi.policies()
  return policies.map((policy) => ({ id: policy.id }))
}\n`,
    ],
    [
      "app/demo/(ashy)/executions/[region]/[key]/page.tsx",
      `export async function generateStaticParams() {
  const { items } = await serverFleetApi.executions({ pageSize: 500 })
  return items.map((e) => ({ region: e.region, key: e.key }))
}\n`,
    ],
    [
      "app/demo/(ashy)/reports/groups/[id]/page.tsx",
      `export async function generateStaticParams() {
  const groups = await serverFleetApi.groups()
  return groups.map((group) => ({ id: group.id }))
}\n`,
    ],
    [
      "app/demo/(ashy)/reports/streams/[id]/page.tsx",
      `export async function generateStaticParams() {
  const groups = await serverFleetApi.groups()
  const ids = new Set<string>()
  for (const g of groups) {
    const report = await serverFleetApi.groupReport(g.id)
    for (const s of report.streams) ids.add(s.id)
  }
  return [...ids].map((id) => ({ id }))
}\n`,
    ],
  ]

  for (const [rel, snippet] of staticParamsAdditions) {
    const src = read(stageDir, rel)
    write(stageDir, rel, `${src}\n${snippet}`)
  }

  // Remove server-only routes/middleware and test suites incompatible with `output: "export"`
  const serverOnlyPaths = [
    "app/api",
    "app/login",
    "app/mock-backend",
    "app/healthz",
    "app/studio",
    "app/demo/(ashy)/[...rest]",
    "proxy.ts",
    "tests",
    "e2e",
  ]
  for (const rel of serverOnlyPaths) {
    rmSync(join(stageDir, rel), { recursive: true, force: true })
  }
}

export async function buildShowcase({ mount, stageDir, outDir }) {
  buildStaticMock(stageDir)
  patchApiClients(stageDir)
  patchLayoutsAndBasePath(stageDir, mount)
  patchDemoPages(stageDir)

  console.log(`[showcase:ashy] Building static export (basePath: ${mount})...`)
  execFileSync("npx", ["next", "build"], {
    cwd: stageDir,
    stdio: "inherit",
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" },
  })

  const builtOut = join(stageDir, "out")
  if (!existsSync(builtOut)) {
    throw new Error(`[showcase:ashy] Expected static output at ${builtOut}`)
  }

  cpSync(builtOut, outDir, { recursive: true })

  // Provide `/ashy/docs/` as a friendly alias redirecting to `/ashy/` (the docs home).
  const docsAliasDir = join(outDir, "docs")
  mkdirSync(docsAliasDir, { recursive: true })
  const target = `${mount}/`
  writeFileSync(
    join(docsAliasDir, "index.html"),
    `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="refresh" content="0;url=${target}" />
    <link rel="canonical" href="${target}" />
    <title>Ashy Docs</title>
  </head>
  <body>
    <script>window.location.replace(${JSON.stringify(target)});</script>
    <a href="${target}">Continue to Ashy Docs</a>
  </body>
</html>
`
  )
}
