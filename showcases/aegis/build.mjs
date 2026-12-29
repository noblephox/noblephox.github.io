/**
 * Static-export adapter for `noblephox/aegis` (its `frontend/` panel).
 *
 * `demo-server.ts` plays the Go daemon in the memory of the tab. The panel's pages read from the
 * daemon while the server renders them; `demo-pages.tsx` has the same pages reading in the browser,
 * so that a change made in the demo is still there on the next page.
 */

import { join } from "node:path"

import { Stage, buildStatic, makeStatic } from "../lib/panel.mjs"

const HERE = import.meta.dirname
const PANEL = "app/(panel)"

const page = (title, component) => `import type { Metadata } from "next"

import { ${component} } from "@/app/(panel)/_components/demo-pages"

export const metadata: Metadata = { title: ${JSON.stringify(title)} }

export default function Page() {
  return <${component} />
}
`

/** A page with one thing in its address. Only the addresses listed here exist. */
const pageOf = (title, component, param, values) => `import type { Metadata } from "next"

import { ${component} } from "@/app/(panel)/_components/demo-pages"
${values.import}

export const metadata: Metadata = { title: ${JSON.stringify(title)} }
export const dynamicParams = false

export function generateStaticParams() {
  return ${values.list}.map((${param}) => ({ ${param} }))
}

export default async function Page({ params }: { params: Promise<{ ${param}: string }> }) {
  return <${component} ${param}={(await params).${param}} />
}
`

export async function buildShowcase({ mount, stageDir, outDir }) {
  const stage = new Stage("aegis", stageDir)
  const { version } = JSON.parse(stage.read("package.json"))
  stage.copyIn(join(HERE, "demo-server.ts"), "lib/demo-server.ts")
  stage.copyIn(join(HERE, "demo-data.ts"), "lib/demo-data.ts")
  stage.copyIn(join(HERE, "demo-pages.tsx"), `${PANEL}/_components/demo-pages.tsx`)
  stage.swap("lib/demo-data.ts", "__VERSION__", version)
  makeStatic(stage, {
    mount,
    headers: { "X-Forwarded-User": "admin", "X-Auth-Method": "mtls" },
  })

  stage.write(`${PANEL}/(overview)/page.tsx`, page("Overview", "OverviewDemo"))
  stage.write(`${PANEL}/projects/page.tsx`, page("Projects", "ProjectsDemo"))
  stage.write(`${PANEL}/projects/new/page.tsx`, page("New project", "NewProjectDemo"))
  stage.write(`${PANEL}/users/page.tsx`, page("Users", "UsersDemo"))
  stage.write(`${PANEL}/groups/page.tsx`, page("Groups", "GroupsDemo"))
  stage.write(`${PANEL}/audit/page.tsx`, page("Logs", "AuditDemo"))
  stage.write(`${PANEL}/settings/page.tsx`, page("Settings", "SettingsDemo"))
  stage.write(
    `${PANEL}/projects/[id]/page.tsx`,
    pageOf("Project", "ProjectDemo", "id", {
      import: 'import { PROJECT_IDS } from "@/lib/demo-data"',
      list: "PROJECT_IDS",
    })
  )
  stage.write(`${PANEL}/domains/page.tsx`, page("Domains", "DomainsDemo"))
  stage.write(`${PANEL}/servers/page.tsx`, page("Servers", "ServersDemo"))
  stage.write(
    `${PANEL}/domains/[name]/page.tsx`,
    pageOf("Domain", "DomainDemo", "name", {
      import: 'import { DOMAIN_PAGES } from "@/lib/demo-data"',
      list: "DOMAIN_PAGES",
    })
  )
  stage.write(
    `${PANEL}/users/[username]/page.tsx`,
    pageOf("User", "UserDemo", "username", {
      import: 'import { USER_PAGES } from "@/lib/demo-data"',
      list: "USER_PAGES",
    })
  )

  // A user made in the demo has no page of their own: see `userHref`.
  const USER_LINK = /`\/users\/\$\{encodeURIComponent\(([^()]+)\)\}`/g
  const linking = stage.filesWith(`${PANEL}/_components/*.tsx`, "`/users/${")
  for (const rel of linking) {
    stage.swap(rel, USER_LINK, "userHref($1)")
    addImport(stage, rel, 'import { userHref } from "@/lib/demo-data"')
  }
  // The same for domains.
  stage.swap(
    "lib/names.ts",
    /export const domainHref = \(name: string\) =>\s*`\/domains\/\$\{encodeURIComponent\(name\)\}`;/,
    'export { domainHref } from "@/lib/demo-data";\nimport { domainHref } from "@/lib/demo-data";'
  )
  const reach = `${PANEL}/_components/project-reach.tsx`
  stage.swap(reach, 'decodeURIComponent(href.slice("/domains/".length))', "domainIn(href)")
  addImport(stage, reach, 'import { domainIn } from "@/lib/demo-data"')
  // `router.refresh()` asks the server for the page again; here the page itself reads again.
  for (const rel of stage.filesWith(`${PANEL}/_components/*.tsx`, "router.refresh()")) {
    stage.swap(rel, /router\.refresh\(\)/g, "readAgain()")
    addImport(stage, rel, 'import { readAgain } from "@/lib/demo-data"')
  }

  const layout = `${PANEL}/layout.tsx`
  stage.swap(
    layout,
    "const older = (await orNull(serverAegisApi.ssoGet()))?.older;",
    "const older = false;"
  )
  stage.swap(layout, 'METHOD_LABEL[method ?? ""] ?? "proxy"', '"Demo, nothing is saved"')
  stage.swap(
    `${PANEL}/_components/settings-ca-card.tsx`,
    'href="/api/ca/cert"',
    'href={`data:application/x-pem-file,${encodeURIComponent(keys[0]?.cert_pem ?? "")}`}'
  )

  buildStatic(stage, outDir, { ALLOW_UNAUTHENTICATED_PROXY: "1" })
}

/** Below `"use client"`, which has to stay the first line. */
function addImport(stage, rel, line) {
  stage.swap(rel, /^(["']use client["'];?\n)/, `$1\n${line}\n`)
}
