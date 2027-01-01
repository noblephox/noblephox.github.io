import type {
  Addresses,
  AegisDomain,
  AegisGroupDetail,
  AegisProject,
  AegisServer,
  AegisUser,
  DomainDetail,
  DomainsResponse,
  LogPolicy,
  LogPolicyResponse,
  PathRule,
  ProjectPatch,
  ServersResponse,
  SSOConfig,
  StatusResponse,
  UsedName,
} from "@/lib/aegis-api"
import {
  DOMAIN,
  SERVER_IP,
  type Server,
  type StoredDomain,
  type StoredGroup,
  type StoredProject,
  VERSION,
  createServer,
  fakePem,
  fingerprint,
  hoursAgo,
  inDays,
  makeCA,
  randomHex,
} from "@/lib/demo-data"

/*
 * The Aegis daemon for the demo: the management API (`internal/api` in Aegis), kept in the
 * memory of this tab. Nothing is signed, hashed or sent anywhere, and a reload starts over.
 */

const ACTOR = "admin"
const ANSWER_MS = 80
const PORTAL_ANSWERS_MS = 6000
/** Until the name servers know a new record. */
const DNS_KNOWN_MS = 8000
/** Until somebody has run the command on the new server. */
const SERVER_JOINS_MS = 12_000

let server: Server | null = null
const db = () => (server ??= createServer())

class Refusal extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

const now = () => new Date().toISOString()
const nextId = (rows: { id: number }[]) => Math.max(0, ...rows.map(({ id }) => id)) + 1
const text = (value: unknown) => String(value ?? "").trim()

function record(action: string, type: string, target: string, details?: object) {
  const { audit } = db()
  audit.unshift({
    id: nextId(audit),
    timestamp: now(),
    actor: ACTOR,
    action,
    target_type: type,
    target_id: target,
    details_json: details && JSON.stringify(details),
  })
}

/** The fields that differ, as the daemon writes them to the audit log. */
function changesOf<T extends object>(before: T, after: T, fields: (keyof T)[]) {
  const changes: Record<string, unknown> = {}
  for (const field of fields)
    if (JSON.stringify(before[field]) !== JSON.stringify(after[field]))
      changes[String(field)] = { from: before[field], to: after[field] }
  return Object.keys(changes).length ? changes : null
}

const NAME = /^[a-z0-9][a-z0-9._-]{0,62}$/
function validName(kind: "username" | "group", raw: unknown): string {
  const name = text(raw).toLowerCase()
  if (kind === "username" && name === "root")
    throw new Refusal(400, 'username "root" is reserved for root CLI')
  if (!NAME.test(name))
    throw new Refusal(
      400,
      `invalid ${kind} "${text(raw)}": use up to 63 small letters, digits, dots, dashes and underscores, and start with a letter or digit`
    )
  return name
}
const validGroups = (raw: unknown) =>
  [...new Set(((raw as string[]) ?? []).filter(Boolean).map((g) => validName("group", g)))]

/* ---------- Views ---------- */

const ssoView = (sso: Server["sso"]): SSOConfig => ({ ...sso, secret: undefined }) as SSOConfig
const ssoEnv = (sso: Server["sso"]) => [
  `PORT=${sso.portal_port}`,
  "AUTH_MODE=proxy",
  `AUTH_SCOPE=${sso.cookie_domain}`,
  `PROXY_SECRET=${sso.secret}`,
]

const userView = (user: AegisUser): AegisUser => ({
  ...user,
  active_sessions: db().sessions.filter(({ user_id }) => user_id === user.id).length,
})

function groupView(group: StoredGroup): AegisGroupDetail {
  const users = db().users.filter((u) => u.groups.includes(group.name))
  const projects = db().projects.filter((p) =>
    [p.groups, ...p.rules.map((r) => r.groups)].some((names) => names.includes(group.name))
  )
  return {
    ...group,
    user_count: users.length,
    project_count: projects.length,
    users: users.map((u) => u.username),
    projects: projects.map((p) => p.name),
  }
}

/** The main lines of what the daemon writes for Caddy (`internal/caddy/render.go`). */
function caddyfile(p: StoredProject): string {
  if (p.domains.length === 0)
    return `# Project: ${p.name}\n# It has no domain, so Caddy does not serve it.\n`
  const { sso } = db()
  // Open without sign-in: what is for anyone, but not what a rule above keeps for groups.
  const open = p.rules.filter((r) => r.access === "anyone").map((r) => r.path)
  const kept = p.rules.filter((r) => r.access === "groups").map((r) => r.path)
  const all = p.rest_access === "anyone"
  const portal = p.sso_enabled && sso.enabled
  const strip = (indent: string) =>
    ["X-Forwarded-User", "X-Forwarded-Groups", "X-Auth-Method", "X-Proxy-Secret", "X-Aegis-*"].map(
      (header) => `${indent}request_header -${header}`
    )
  const to = p.server ? `unix//run/aegis-tunnel/project-${p.id}.sock` : p.upstream
  const upstream = (indent: string) => [
    `${indent}reverse_proxy ${to} {`,
    `${indent}    header_up -Aegis-Token`,
    `${indent}    header_up X-Proxy-Secret <project-proxy-secret>`,
    `${indent}}`,
  ]
  const lines = [`# Project: ${p.name}`, `${[...p.domains].sort().join(", ")} {`, "    import aegis_errors"]
  lines.push("    header ?Strict-Transport-Security max-age=31536000")
  if (p.auth_mode === "public")
    return [...lines, ...strip("    "), "", ...upstream("    "), "}", ""].join("\n")

  if (p.mtls_enabled) {
    const optional = p.sso_enabled || p.token_enabled || open.length > 0 || all
    lines.push(
      "    tls {",
      "        client_auth {",
      `            mode ${optional ? "verify_if_given" : "require_and_verify"}`,
      "            trust_pool file /var/lib/aegis/ca.pem",
      "        }",
      "    }",
      ""
    )
  }
  lines.push(...strip("    "), "")
  if (portal)
    lines.push(
      "    handle /_auth/logout {",
      "        reverse_proxy 127.0.0.1:18081",
      "    }",
      ""
    )
  if (open.length > 0 || all)
    lines.push(
      "    @public_paths {",
      `        path ${all ? "*" : open.join(" ")}`,
      ...(kept.length > 0 ? [`        not path ${kept.join(" ")}`] : []),
      "    }",
      "    handle @public_paths {",
      ...upstream("        "),
      "    }",
      ""
    )
  lines.push(
    "    handle {",
    "        forward_auth 127.0.0.1:18081 {",
    "            uri /internal/verify",
    "            header_up X-Aegis-Internal-Secret <internal-secret>",
    "            copy_headers X-Forwarded-User X-Forwarded-Groups X-Auth-Method",
    "        }",
    ...upstream("        "),
    "    }",
    "}",
    ""
  )
  return lines.join("\n")
}

function projectView({ secret, ...project }: StoredProject, reveal = false): AegisProject {
  return {
    ...project,
    caddyfile_preview: caddyfile({ secret, ...project }),
    env: [
      `AUTH_MODE=${project.auth_mode === "public" ? "public" : "headers"}`,
      `PROXY_SECRET=${reveal ? secret : `<hidden: aegis projects env ${project.name}>`}`,
    ],
    new_domains: project.domains.filter((d) => stateOf(d).state === "new"),
    loopback_warning: !project.server && !/^(https?:\/\/)?(127\.|localhost|\[::1\])/.test(project.upstream),
  }
}

function statusView(): StatusResponse {
  const { ca, sso, users, groups, projects, sessions, external } = db()
  const panel = projects.find((p) => p.id === 1)
  return {
    version: VERSION,
    domain: DOMAIN,
    actor: ACTOR,
    caddy_reachable: true,
    caddy_sync: { state: "in_step" },
    panel_project_id: panel?.id ?? 0,
    panel_domain: panel?.domains[0] ?? "",
    panel_auth_mode: panel?.auth_mode ?? "",
    panel_group: panel?.groups.join(",") ?? "",
    sso: ssoView(sso),
    ca_keys: ca,
    counts: {
      users: users.length,
      groups: groups.length,
      sudo_users: users.filter((u) => u.enabled && u.groups.includes("sudo")).length,
      active_certs: users.filter((u) => u.mtls).length,
      active_tokens: users.filter((u) => u.token).length,
      active_sso_users: users.filter((u) => u.sso).length,
      active_sessions: sessions.length,
      projects: projects.length,
      protected_projects: projects.filter((p) => p.auth_mode === "protected").length,
      public_projects: projects.filter((p) => p.auth_mode === "public").length,
      external_sites: external.length,
    },
  }
}

function logsView(): LogPolicyResponse {
  const { audit, policy } = db()
  return {
    policy,
    log_dir: "/var/log/aegis",
    audit_stats: {
      count: audit.length,
      bytes: JSON.stringify(audit).length,
      oldest: audit.at(-1)?.timestamp ?? null,
    },
    daemon_logs: { files: 3, bytes: 3_421_184 },
    caddy_logs: { files: 6, bytes: 18_912_768 },
  }
}

/* ---------- Domains ---------- */

function validDomain(name: string) {
  if (!/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(name))
    throw new Refusal(400, `invalid domain "${name}"`)
}
const under = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`)
const domainOf = (host: string) => db().domains.find(({ name }) => under(host, name))
const canEdit = (d?: StoredDomain) =>
  d?.dns === "cloudflare" && d.auto_dns && d.token?.state === "ok"
const hint = (host: string) => `Make this DNS record: ${host}  A  ${serverIPs()[0] ?? SERVER_IP}`

/** What becomes of names that came with a change. */
function lookUp(names: string[]) {
  for (const name of names)
    if (canEdit(domainOf(name))) db().fresh.set(name, Date.now())
    else db().missing.add(name)
}

function stateOf(host: string): Pick<UsedName, "state" | "detail"> {
  const { fresh, missing } = db()
  if (canEdit(domainOf(host))) {
    if (Date.now() - (fresh.get(host) ?? 0) > DNS_KNOWN_MS) return { state: "ok" }
    return {
      state: "new",
      detail:
        "Its record is new. Caddy serves it as soon as Cloudflare's name servers know it, within a minute.",
    }
  }
  return missing.has(host) ? { state: "missing", detail: hint(host) } : { state: "ok" }
}

function usedNames(): UsedName[] {
  const { sso, projects } = db()
  return [
    ...(sso.state === "off" ? [] : [{ host: sso.host, project: "", ...stateOf(sso.host) }]),
    { host: sshGate().host, project: "", ssh: true, ...stateOf(sshGate().host) },
    ...projects.flatMap((p) =>
      p.domains.map((host) => ({
        host,
        project: p.name,
        ...(p.enabled ? stateOf(host) : { state: "off" as const }),
      }))
    ),
  ]
}

/** Until the made-up Let's Encrypt has looked at the records. */
const CERTIFIED_MS = 6000

function certificateOf(d: StoredDomain): AegisDomain["certificate"] {
  if (d.dns !== "cloudflare" || d.certificates !== "cloudflare") return null
  return Date.now() - (d.certified ?? 0) > CERTIFIED_MS
    ? { state: "ok", not_after: inDays(71) }
    : { state: "waiting", detail: "Aegis is getting the certificate now." }
}

const domainView = (domain: StoredDomain): AegisDomain => ({
  name: domain.name,
  primary: domain.primary,
  dns: domain.dns,
  auto_dns: domain.auto_dns,
  certificates: domain.certificates,
  certificate: certificateOf(domain),
  cloudflare: domain.dns === "cloudflare" ? domain.token : undefined,
  hosts: usedNames().filter(({ host }) => under(host, domain.name)),
})

function checkTokens(names: StoredDomain[]) {
  for (const { token } of names) if (token) token.checked_at = now()
}

/* ---------- Addresses ---------- */

const FOUND = { ipv4: SERVER_IP, ipv6: "" }
const FAMILIES = ["ipv4", "ipv6"] as const

function addressesView(): Addresses {
  const view = (family: keyof Addresses) => {
    const { mode, address } = db().addresses[family]
    const used = mode === "set" ? address : mode === "auto" ? FOUND[family] : ""
    const check = !used
      ? { state: "unconfirmed" as const, detail: "" }
      : used === FOUND[family]
        ? { state: "here" as const, detail: "" }
        : { state: "unconfirmed" as const, detail: "Nothing answered there. It may still be right." }
    return { mode, address, found: FOUND[family], check }
  }
  return { ipv4: view("ipv4"), ipv6: view("ipv6") }
}

function serverIPs(): string[] {
  const now = addressesView()
  return FAMILIES.map((f) =>
    now[f].mode === "set" ? now[f].address : now[f].mode === "auto" ? now[f].found : ""
  ).filter(Boolean)
}

const addressWords = ({ mode, address }: { mode: string; address: string }) =>
  mode === "set" ? address : mode === "off" ? "off" : "automatic"

function setAddresses({ body }: Request): Addresses {
  const before = db().addresses
  const next = { ...before, ...(body as Partial<typeof before>) }
  db().addresses = next
  if (serverIPs().length === 0) {
    db().addresses = before
    throw new Refusal(
      400,
      next.ipv4.mode === "off" && next.ipv6.mode === "off"
        ? "One address has to stay in use, or no name would lead here."
        : `Aegis finds no ${next.ipv4.mode === "off" ? "IPv6" : "IPv4"} address here, so no name would lead to this server.`
    )
  }
  const changes = Object.fromEntries(
    FAMILIES.filter((f) => addressWords(before[f]) !== addressWords(next[f])).map((f) => [
      f,
      { from: addressWords(before[f]), to: addressWords(next[f]) },
    ])
  )
  if (Object.keys(changes).length > 0) record("addresses.set", "addresses", "addresses", changes)
  return addressesView()
}

function domainsView({ query }: Pick<Request, "query">): DomainsResponse {
  const { domains } = db()
  if (query.get("check") === "1") checkTokens(domains)
  return {
    domains: domains.map(domainView),
    other_hosts: usedNames().filter(({ host }) => !domainOf(host)),
    server_ips: serverIPs(),
    addresses: addressesView(),
  }
}

const findDomain = (name: string) => {
  const domain = db().domains.find((d) => d.name === name)
  if (!domain) throw new Refusal(404, `Domain ${name} not found.`)
  return domain
}

function domainDetail({ name, query }: Request): DomainDetail {
  const domain = findDomain(name)
  if (query.get("check") === "1") checkTokens([domain])
  const view = domainView(domain)
  const made = canEdit(domain)
    ? view.hosts
        .filter(({ state }) => state !== "off")
        .flatMap(({ host }) =>
          serverIPs().map((ip) => ({
            type: ip.includes(":") ? "AAAA" : "A",
            name: host,
            content: ip,
            proxied: false,
            ttl: 60,
            by_aegis: true,
          }))
        )
    : []
  return {
    domain: view,
    records:
      domain.dns === "cloudflare"
        ? [...domain.records, ...made].sort(
            (a, b) => a.name.localeCompare(b.name) || a.type.localeCompare(b.type)
          )
        : [],
    records_error: "",
    server_ips: serverIPs(),
  }
}

function setDomain({ name, body }: Request): DomainsResponse {
  const { domains } = db()
  const wanted = text(name).toLowerCase()
  validDomain(wanted)
  const known = domains.find((d) => d.name === wanted)
  if (!known && body.new === false)
    throw new Refusal(404, `The domain ${wanted} is not here any more.`)
  if (known && body.new)
    throw new Refusal(409, `${wanted} is here already. Change its DNS instead.`)
  for (const other of domains) {
    if (other === known) continue
    if (under(wanted, other.name))
      throw new Refusal(
        409,
        `${wanted} already belongs to the domain ${other.name}. Projects can use it as it is.`
      )
    if (under(other.name, wanted))
      throw new Refusal(
        409,
        `${wanted} contains ${other.name}, which is a domain here already. The two would share sign-in cookies.`
      )
  }
  const dns =
    body.dns === undefined && known ? known.dns : body.dns === "cloudflare" ? "cloudflare" : "manual"
  const token = text(body.token)
  if (dns === "cloudflare" && (body.token !== undefined || !known?.token)) {
    if (!token || /\s/.test(token))
      throw new Refusal(
        400,
        "Cloudflare needs an API token with the permission Zone / DNS / Edit for this domain."
      )
    // Nobody is asked. A short one stands for one that does not work.
    if (token.length < 8)
      throw new Refusal(
        400,
        "Cloudflare does not accept the token. It needs the permission Zone / DNS / Edit for this domain."
      )
  }
  const domain: StoredDomain = known ?? {
    name: wanted,
    primary: false,
    dns,
    auto_dns: true,
    certificates: "port80",
    records: [],
  }
  const could = canEdit(domain)
  domain.dns = dns
  if (typeof body.auto_dns === "boolean") domain.auto_dns = body.auto_dns
  if (body.certificates === "cloudflare" || body.certificates === "port80") {
    if (body.certificates === "cloudflare" && domain.certificates !== "cloudflare")
      domain.certified = Date.now()
    domain.certificates = body.certificates
  }
  if (dns === "manual") {
    domain.token = undefined
    domain.certificates = "port80"
  }
  else if (token)
    domain.token = {
      state: "ok",
      zone: wanted,
      expires_on: inDays(365),
      checked_at: now(),
    }
  if (!known) domains.push(domain)
  const names = usedNames().filter(({ host }) => under(host, wanted))
  if (canEdit(domain) && !could)
    for (const { host } of names) {
      if (db().missing.delete(host)) db().fresh.set(host, Date.now())
    }
  record(known ? "domain.update" : "domain.add", "domain", wanted, {
    dns,
    ...(dns === "cloudflare"
      ? { auto_dns: domain.auto_dns, certificates: domain.certificates }
      : {}),
  })
  return domainsView({ query: new URLSearchParams() })
}

function removeDomain({ name }: Request) {
  const domain = findDomain(name)
  if (domain.primary)
    throw new Refusal(409, `${name} is the primary domain, which always stays.`)
  const used = db().projects.flatMap((p) =>
    p.domains.filter((d) => under(d, name)).map((d) => `${d} (${p.name})`)
  )
  if (used.length > 0)
    throw new Refusal(
      409,
      `Projects still use ${name}: ${used.join(", ")}. Take these off the projects first.`
    )
  db().domains = db().domains.filter((d) => d !== domain)
  record("domain.remove", "domain", name)
}

/* ---------- Servers ---------- */

/** One port for SSH to all servers, at a name of the primary domain. */
const sshGate = () => ({
  enabled: true,
  port: 2222,
  host: `hub.${db().domains[0].name}`,
  fingerprint: "SHA256:mAdE0uPbYtHeDeM0mAdE0uPbYtHeDeM0mAdE0uPbYtH",
  error: "",
})

function serversView(): ServersResponse {
  const { servers, projects } = db()
  return {
    tunnel: { enabled: true, running: true, port: 51_821, endpoint: `${SERVER_IP}:51821`, error: "", ssh: sshGate() },
    servers: servers.map(
      (server): AegisServer => ({
        ...server,
        last_seen: server.state === "connected" ? now() : server.last_seen,
        projects: projects
          .filter((p) => p.server === server.name)
          .map(({ name, upstream }) => ({ name, upstream })),
      })
    ),
  }
}

const findServer = (name: string) => {
  const server = db().servers.find((s) => s.name === name)
  if (!server) throw new Refusal(404, `Server ${name} not found.`)
  return server
}

function joinCommand(name: string) {
  const server = findServer(name)
  const expires = hoursAgo(-1)
  if (server.state !== "connected")
    Object.assign(server, { state: "waiting", join_expires: expires })
  // In the demo somebody runs it at once.
  setTimeout(() => {
    if (!db().servers.includes(server) || server.state === "connected") return
    Object.assign(server, { state: "connected", version: VERSION, join_expires: undefined })
    record("server.join", "server", name)
    db().audit[0].actor = "Aegis"
  }, SERVER_JOINS_MS)
  return {
    name,
    expires,
    command: `curl -fsSL https://github.com/noblephox/aegis/releases/latest/download/install-agent.sh | sudo bash -s -- aegis-join-made-up-by-the-demo-${randomHex(48)}`,
  }
}

function addServer({ body }: Request) {
  const name = text(body.name).toLowerCase()
  if (!NAME.test(name))
    throw new Refusal(
      400,
      `invalid server name "${text(body.name)}": use up to 63 small letters, digits, dots, dashes and underscores, and start with a letter or digit`
    )
  if (db().servers.some((s) => s.name === name))
    throw new Refusal(409, `There is a server ${name} already.`)
  db().servers.push({ name, state: "waiting", version: "", ssh: "127.0.0.1:22" })
  db().servers.sort((a, b) => a.name.localeCompare(b.name))
  record("server.add", "server", name)
  return joinCommand(name)
}

function changeServer({ name, body }: Request) {
  const server = findServer(name)
  const ssh = text(body.ssh).trim()
  if (ssh && !/^\S+:\d{1,5}$/.test(ssh))
    throw new Refusal(400, `"${ssh}" is not an address with a port, like 127.0.0.1:22`)
  if (ssh !== server.ssh) {
    record("server.ssh", "server", name, { ssh: { from: server.ssh || "off", to: ssh || "off" } })
    server.ssh = ssh
  }
  return serversView()
}

function removeServer({ name }: Request) {
  const server = findServer(name)
  const used = db().projects.filter((p) => p.server === name)
  if (used.length > 0)
    throw new Refusal(
      409,
      `Projects still run on ${name}: ${used.map((p) => p.name).join(", ")}. Move or remove them first.`
    )
  db().servers = db().servers.filter((s) => s !== server)
  record("server.remove", "server", name)
}

/* ---------- Projects ---------- */

const PROJECT_FIELDS: (keyof StoredProject)[] = [
  "name",
  "domains",
  "server",
  "upstream",
  "enabled",
  "auth_mode",
  "mtls_enabled",
  "sso_enabled",
  "token_enabled",
  "groups",
  "rules",
  "rest_access",
  "note",
]

const NEW_PROJECT = (): StoredProject => ({
  id: 0,
  name: "",
  domains: [],
  server: "",
  upstream: "",
  enabled: true,
  auth_mode: "protected",
  mtls_enabled: false,
  sso_enabled: false,
  token_enabled: false,
  groups: [],
  groups_match: "any",
  rules: [],
  rest_access: "groups",
  note: "",
  version: 1,
  created_at: now(),
  updated_at: now(),
  secret: randomHex(24),
})

function validRules(raw: PathRule[]): PathRule[] {
  const seen = new Set<string>()
  return raw.map(({ path: typed, access, groups }) => {
    const path = text(typed)
    if (!/^\/\S*$/.test(path) || path === "/*")
      throw new Refusal(400, `path "${path}" must start with / and name a part of the site`)
    if (seen.has(path.toLowerCase())) throw new Refusal(400, `there are two rules for ${path}`)
    seen.add(path.toLowerCase())
    if (access === "groups" && path.replace(/\*$/, "").includes("*"))
      throw new Refusal(400, `path "${path}": in a rule for groups, * can only be at the end`)
    return { path, access, groups: access === "groups" ? validGroups(groups).sort() : [] }
  })
}

function mergeProject(base: StoredProject, patch: ProjectPatch): StoredProject {
  const next: StoredProject = {
    ...base,
    ...patch,
    version: base.version,
    groups_match: "any",
  }
  next.name = text(next.name)
  next.domains = [
    ...new Set((next.domains ?? []).map((d) => text(d).toLowerCase()).filter(Boolean)),
  ].sort()
  next.server = text(next.server)
  next.upstream = text(next.upstream)
  next.note = text(next.note)
  next.groups = validGroups(next.groups)
  next.rules = validRules(next.rules ?? [])
  if (!next.name) throw new Refusal(400, "name must not be empty")
  for (const domain of next.domains) {
    validDomain(domain)
    if (db().sso.state !== "off" && domain === db().sso.host)
      throw new Refusal(400, `domain "${domain}" is reserved for the built-in SSO portal`)
    if (!domainOf(domain))
      throw new Refusal(
        400,
        `"${domain}" is under none of the domains here. Add its domain first: sudo aegis domains add <domain>`
      )
  }
  if (next.server && !db().servers.some(({ name }) => name === next.server))
    throw new Refusal(400, `there is no server "${next.server}"; see: aegis servers`)
  if (!/^(https?:\/\/)?[^\s/]+:\d{1,5}$/.test(next.upstream))
    throw new Refusal(400, `invalid upstream "${next.upstream}": use host:port`)
  if (next.auth_mode === "public") {
    next.mtls_enabled = next.sso_enabled = next.token_enabled = false
    next.groups = []
    next.rules = []
    next.rest_access = "groups"
  } else if (!next.mtls_enabled && !next.sso_enabled && !next.token_enabled) {
    throw new Refusal(
      400,
      "protected project must enable at least one auth method (mtls, sso, or token)"
    )
  }
  return next
}

function refuseTaken({ id, name, domains }: StoredProject) {
  const others = db().projects.filter((p) => p.id !== id)
  if (others.some((p) => p.name.toLowerCase() === name.toLowerCase()))
    throw new Refusal(409, `another project is already called "${name}"; choose another name`)
  for (const domain of domains) {
    const owner = others.find((p) => p.domains.includes(domain))
    if (owner)
      throw new Refusal(
        409,
        `${domain} is already registered: it is a domain of the project "${owner.name}"`
      )
  }
}

const changedElsewhere = (kind: string) =>
  new Refusal(409, `The ${kind} was changed somewhere else meanwhile, so nothing was saved.`)

/* ---------- Requests ---------- */

type Body = Record<string, unknown>
type Request = { body: Body; query: URLSearchParams; name: string }

const findUser = (name: string) => {
  const user = db().users.find(({ username }) => username === name)
  if (!user) throw new Refusal(404, `User ${name} not found.`)
  return user
}
const findProject = (id: string) => {
  const project = db().projects.find((p) => String(p.id) === id)
  if (!project) throw new Refusal(404, `Project ${id} not found.`)
  return project
}
const findGroup = (name: string) => {
  const group = db().groups.find((g) => g.name === name)
  if (!group) throw new Refusal(404, `Group ${name} not found.`)
  return group
}

/** Groups named for a user or project exist from then on, as in the daemon. */
function addGroups(names: string[]) {
  for (const name of names)
    if (!db().groups.some((g) => g.name === name))
      db().groups.push({
        name,
        description: "",
        created_at: now(),
        default_users: false,
        default_projects: false,
      })
}

const defaultGroups = (of: "default_users" | "default_projects") =>
  db()
    .groups.filter((g) => g[of])
    .map((g) => g.name)

function touch(user: AegisUser) {
  user.version += 1
  user.updated_at = now()
}

function issueCertificate({ name, body }: Request, replace: boolean) {
  const user = findUser(name)
  if (!replace && user.mtls)
    throw new Refusal(
      409,
      "User already has an active mTLS certificate; use rotate or revoke first."
    )
  const ca = db().ca[0]
  const issued = {
    serial: randomHex(16),
    fingerprint: fingerprint(),
    not_before: now(),
    not_after: inDays(Number(body.days) || 365),
  }
  user.mtls = { user_id: user.id, ca_id: ca.id, issued_at: now(), last_used_at: null, ...issued }
  touch(user)
  record(replace ? "user.mtls.rotate" : "user.mtls.issue", "user", name, {
    serial: issued.serial,
    not_after: issued.not_after,
  })
  return {
    user: userView(user),
    ...issued,
    cert_pem: fakePem("CERTIFICATE", name),
    key_pem: fakePem("PRIVATE KEY", name),
    ca_pem: ca.cert_pem,
    p12_base64: btoa(`Made up by the Aegis demo, not a real certificate: ${name}`),
    p12_password: body.passwordless ? "" : randomHex(8),
  }
}

function issueToken({ name, body }: Request, replace: boolean) {
  const user = findUser(name)
  if (!replace && user.token)
    throw new Refusal(409, "User already has an active token; use rotate or revoke first.")
  const token = text(body.custom_token) || `aeg_${randomHex(4)}_${randomHex(16)}`
  if (token.length < 24) throw new Refusal(400, "token must have at least 24 characters")
  const prefix = token.slice(0, 12)
  const days = Number(body.expires_days) || 0
  const expires_at = days ? inDays(days) : null
  user.token = { user_id: user.id, prefix, expires_at, issued_at: now(), last_used_at: null }
  touch(user)
  record(replace ? "user.token.rotate" : "user.token.issue", "user", name, { prefix })
  return { user: userView(user), token, prefix, expires_at }
}

function endSessions(user: AegisUser): number {
  const before = db().sessions.length
  db().sessions = db().sessions.filter(({ user_id }) => user_id !== user.id)
  return before - db().sessions.length
}

function take(name: string, credential: "mtls" | "token" | "sso", action: string, missing: string) {
  const user = findUser(name)
  if (!user[credential]) throw new Refusal(404, missing)
  user[credential] = null
  if (credential === "sso") endSessions(user)
  touch(user)
  record(action, "user", name)
}

function rotateCA({ body }: Request) {
  const state = db()
  const mode = text(body.mode) || "grace"
  const days = Number(body.ca_days) || 3650
  const id = nextId(state.ca)
  const active = state.ca.filter(({ role }) => role === "active")
  if (mode === "grace")
    state.ca = [makeCA(id, 0, days), ...active.map((key) => ({ ...key, role: "retiring" as const }))]
  else if (mode === "immediate") state.ca = [makeCA(id, 0, days)]
  else if (mode === "finish") state.ca = active
  else throw new Refusal(400, "rotation mode must be grace, finish, or immediate")

  // Certificates of a CA that is gone open nothing any more.
  const kept = new Set(state.ca.map((key) => key.id))
  const stopped = state.users.filter((u) => u.mtls && !kept.has(u.mtls.ca_id))
  for (const user of stopped) {
    user.mtls = null
    touch(user)
  }
  record(`ca.rotate.${mode}`, "ca", state.ca[0].fingerprint.slice(0, 16), {
    mode,
    serial: state.ca[0].serial,
    stopped_users: stopped.map((u) => u.username),
  })
  return { mode, ca_keys: state.ca }
}

function setSSO({ body }: Request) {
  const { sso } = db()
  const before = { ...sso }
  const host = text(body.host).toLowerCase() || (sso.state === "off" ? "" : sso.host)
  if (!host)
    throw new Refusal(
      409,
      "The SSO portal is turned off, so nothing was changed. Set it up with a hostname first."
    )
  if (!`.${host}`.endsWith(`.${DOMAIN}`))
    throw new Refusal(400, `SSO host "${host}" must be under server domain "${DOMAIN}"`)
  const used = db().projects.find((p) => p.domains.includes(host))
  if (used) throw new Refusal(409, `host "${host}" is already used by project "${used.name}"`)

  if (host !== sso.host) lookUp([host])
  sso.host = host
  sso.session_ttl_sec = Number(body.session_ttl_sec) || sso.session_ttl_sec
  sso.portal_port = Number(body.portal_port) || sso.portal_port
  if (before.state !== "active") {
    const active = Boolean(body.activate)
    sso.enabled = active
    sso.state = active ? "active" : "waiting"
    sso.reason = active ? undefined : "the portal does not answer yet"
    // In the demo the portal is installed all by itself.
    if (!active)
      setTimeout(() => {
        if (sso.state !== "waiting") return
        Object.assign(sso, { enabled: true, state: "active", reason: undefined })
        record("sso.active", "sso", sso.host)
      }, PORTAL_ANSWERS_MS)
  }
  record(
    before.state === "off" ? "sso.enable" : "sso.update",
    "sso",
    host,
    changesOf(before, sso, ["state", "host", "portal_port", "session_ttl_sec"]) ?? {}
  )
  return { ...ssoView(sso), env: ssoEnv(sso) }
}

const LIMITS: [field: keyof LogPolicy, min: number, max: number][] = [
  ["audit_ttl_days", 0, 3650],
  ["audit_max_mb", 1, 10_240],
  ["log_ttl_days", 1, 3650],
  ["log_max_size_mb", 1, 1024],
  ["log_max_total_mb", 1, 51_200],
]

const page = <T>(rows: T[], query: URLSearchParams) => rows.slice(0, Number(query.get("limit")) || 100)

/** `*` stands for one part of the address: the name the request is about. */
const ROUTES: Record<string, (request: Request) => unknown> = {
  "GET /status": statusView,

  "GET /ca": () => ({ ca_keys: db().ca }),
  "POST /ca/rotate": rotateCA,

  "GET /sso": ({ query }) => {
    const { sso } = db()
    const env = query.get("reveal_secret") === "1" && sso.state !== "off" ? ssoEnv(sso) : undefined
    return { ...ssoView(sso), env }
  },
  "PUT /sso": setSSO,
  "DELETE /sso": () => {
    const { sso } = db()
    record("sso.disable", "sso", sso.host, {
      state: { from: sso.state, to: "off" },
      revoked_sessions: db().sessions.length,
    })
    Object.assign(sso, { enabled: false, state: "off", reason: undefined })
    db().sessions = []
    return ssoView(sso)
  },

  "GET /projects": () => ({
    managed: db().projects.map((p) => projectView(p)),
    external: db().external,
  }),
  "POST /projects": ({ body }) => {
    const { projects } = db()
    const project = { ...mergeProject({ ...NEW_PROJECT(), groups: defaultGroups("default_projects") }, body), id: nextId(projects) }
    refuseTaken(project)
    addGroups(project.groups)
    projects.push(project)
    lookUp(project.domains)
    record("project.create", "project", project.name, {
      name: project.name,
      domains: project.domains,
      server: project.server,
      upstream: project.upstream,
      groups: project.groups,
    })
    return { project: projectView(project) }
  },
  "POST /projects/preview": ({ body }) => {
    const { id, ...draft } = body
    return projectView({ ...mergeProject(NEW_PROJECT(), draft), id: Number(id) || 0 })
  },
  "GET /projects/*": ({ name, query }) => ({
    project: projectView(findProject(name), query.get("reveal_secret") === "1"),
  }),
  "PUT /projects/*": ({ name, body }) => {
    const project = findProject(name)
    const patch = body as ProjectPatch
    if (patch.version !== undefined && patch.version !== project.version)
      throw changedElsewhere("project")
    const next = mergeProject(project, patch)
    refuseTaken(next)
    const changes = changesOf(project, next, PROJECT_FIELDS)
    if (changes) {
      addGroups(next.groups)
      lookUp(next.domains.filter((d) => !project.domains.includes(d)))
      Object.assign(project, next, { version: project.version + 1, updated_at: now() })
      record("project.update", "project", project.name, changes)
    }
    return { project: projectView(project) }
  },
  "DELETE /projects/*": ({ name }) => {
    const project = findProject(name)
    db().projects = db().projects.filter((p) => p !== project)
    record("project.delete", "project", project.name, { domains: project.domains })
  },

  "GET /addresses": addressesView,
  "PUT /addresses": setAddresses,

  "GET /domains": domainsView,
  "GET /domains/*": domainDetail,
  "PUT /domains/*": setDomain,
  "DELETE /domains/*": removeDomain,

  "GET /servers": serversView,
  "POST /servers": addServer,
  "POST /servers/*/token": ({ name }) => {
    record("server.token", "server", name)
    return joinCommand(name)
  },
  "PATCH /servers/*": changeServer,
  "DELETE /servers/*": removeServer,

  "GET /users": () => ({ users: db().users.map(userView) }),
  "POST /users": ({ body }) => {
    const { users } = db()
    const username = validName("username", body.username)
    if (users.some((u) => u.username === username))
      throw new Refusal(409, `user "${username}" already exists`)
    const user: AegisUser = {
      id: nextId(users),
      username,
      enabled: body.enabled !== false,
      groups: validGroups(body.groups ?? defaultGroups("default_users")),
      note: text(body.note),
      version: 1,
      mtls: null,
      token: null,
      sso: null,
      active_sessions: 0,
      created_at: now(),
      updated_at: now(),
    }
    addGroups(user.groups)
    users.push(user)
    record("user.create", "user", username, {
      groups: user.groups,
      enabled: user.enabled,
      note: user.note,
    })
    return { user }
  },
  "GET /users/*": ({ name }) => {
    const user = findUser(name)
    return {
      user: userView(user),
      sessions: db().sessions.filter(({ user_id }) => user_id === user.id),
    }
  },
  "PUT /users/*": ({ name, body }) => {
    const user = findUser(name)
    if (body.version !== undefined && body.version !== user.version) throw changedElsewhere("user")
    const next = {
      ...user,
      groups: body.groups === undefined ? user.groups : validGroups(body.groups),
      enabled: body.enabled === undefined ? user.enabled : Boolean(body.enabled),
      note: body.note === undefined ? user.note : text(body.note),
    }
    const changes = changesOf(user, next, ["enabled", "groups", "note"])
    if (changes) {
      addGroups(next.groups)
      Object.assign(user, next)
      touch(user)
      record("user.update", "user", name, changes)
    }
    return { user: userView(user) }
  },
  "DELETE /users/*": ({ name }) => {
    const user = findUser(name)
    endSessions(user)
    db().users = db().users.filter((u) => u !== user)
    record("user.delete", "user", name)
  },

  "POST /users/*/mtls": (request) => issueCertificate(request, false),
  "POST /users/*/mtls/rotate": (request) => issueCertificate(request, true),
  "DELETE /users/*/mtls": ({ name }) =>
    take(name, "mtls", "user.mtls.revoke", "User does not have an active mTLS certificate."),
  "POST /users/*/token": (request) => issueToken(request, false),
  "POST /users/*/token/rotate": (request) => issueToken(request, true),
  "DELETE /users/*/token": ({ name }) =>
    take(name, "token", "user.token.revoke", "User does not have an active token."),
  "PUT /users/*/sso": ({ name, body }) => {
    const user = findUser(name)
    if (String(body.password ?? "").length < 8)
      throw new Refusal(400, "password must have at least 8 characters")
    user.sso = {
      user_id: user.id,
      updated_at: now(),
      last_auth_at: user.sso?.last_auth_at ?? null,
    }
    endSessions(user)
    touch(user)
    record("user.sso.set_password", "user", name)
    return { user: userView(user) }
  },
  "DELETE /users/*/sso": ({ name }) =>
    take(name, "sso", "user.sso.disable", "User does not have SSO enabled."),
  "DELETE /users/*/sessions": ({ name }) => {
    const revoked = endSessions(findUser(name))
    record("user.sso.logout", "user", name, { revoked })
    return { revoked }
  },

  "GET /groups": () => ({ groups: db().groups.map(groupView) }),
  "POST /groups": ({ body }) => {
    const name = validName("group", body.name)
    if (db().groups.some((g) => g.name === name))
      throw new Refusal(409, `group "${name}" already exists`)
    const group: StoredGroup = {
      name,
      description: text(body.description),
      created_at: now(),
      default_users: Boolean(body.default_users),
      default_projects: Boolean(body.default_projects),
    }
    db().groups.push(group)
    record("group.create", "group", name, {
      description: group.description,
      default_users: group.default_users,
      default_projects: group.default_projects,
    })
    return { group: groupView(group) }
  },
  "GET /groups/*": ({ name }) => ({ group: groupView(findGroup(name)) }),
  "PUT /groups/*": ({ name, body }) => {
    const group = findGroup(name)
    const next: StoredGroup = {
      ...group,
      description: body.description === undefined ? group.description : text(body.description),
      default_users: Boolean(body.default_users ?? group.default_users),
      default_projects: Boolean(body.default_projects ?? group.default_projects),
    }
    const changes = changesOf(group, next, ["description", "default_users", "default_projects"])
    Object.assign(group, next)
    if (changes) record("group.update", "group", name, changes)
    return { group: groupView(group) }
  },
  "DELETE /groups/*": ({ name, query }) => {
    const group = findGroup(name)
    const { users, projects } = groupView(group)
    const force = query.get("force") === "1"
    if (!force && users.length + projects.length > 0)
      throw new Refusal(
        409,
        `group is in use: ${users.length} users and ${projects.length} projects`
      )
    db().groups = db().groups.filter((g) => g !== group)
    for (const row of [...db().users, ...db().projects])
      row.groups = row.groups.filter((g) => g !== name)
    for (const rule of db().projects.flatMap((p) => p.rules))
      rule.groups = rule.groups.filter((g) => g !== name)
    record("group.delete", "group", name, { force, users, projects })
  },

  "GET /audit": ({ query }) => {
    const type = query.get("target_type")
    const target = query.get("target_id")
    const before = Number(query.get("before")) || Infinity
    return {
      entries: page(
        db().audit.filter(
          (e) =>
            e.id < before &&
            (!type || e.target_type === type) &&
            (!target || e.target_id === target)
        ),
        query
      ),
    }
  },
  "GET /logs/policy": logsView,
  "PUT /logs/policy": ({ body }) => {
    const next = { ...db().policy, ...(body as Partial<LogPolicy>) }
    for (const [field, min, max] of LIMITS) {
      const value = Number(next[field])
      if (!(value >= min && value <= max))
        throw new Refusal(400, `${field} must be between ${min} and ${max}`)
    }
    if (next.log_max_total_mb < next.log_max_size_mb)
      throw new Refusal(400, "log_max_total_mb must be >= log_max_size_mb and <= 51200 MB")
    const changes = changesOf(db().policy, next, Object.keys(next) as (keyof LogPolicy)[])
    db().policy = next
    if (changes) record("logs.policy.update", "logs", "policy", changes)
    return logsView()
  },
  "POST /logs/prune": () => {
    const cleared = { audit_deleted: 0, files_removed: 0 }
    record("logs.prune", "logs", "prune", cleared)
    return { ...logsView(), ...cleared }
  },
  "GET /logs/events": ({ query }) => ({ events: page(db().events, query) }),
}

/** The one answer that is a file. */
function backup({ body }: Request): Response {
  if (text(body.passphrase).length < 8)
    throw new Refusal(400, "passphrase must have at least 8 characters")
  const file = `aegis-backup-${DOMAIN}-demo.enc`
  record("backup.create", "backup", file)
  return new Response(`Made up by the Aegis demo at ${hoursAgo(0)}. There is nothing in it.\n`, {
    headers: { "Content-Disposition": `attachment; filename="${file}"` },
  })
}

export async function demoFetch(path: string, init: RequestInit = {}): Promise<Response> {
  await new Promise((resolve) => setTimeout(resolve, ANSWER_MS))
  const url = new URL(path, "http://demo.invalid")
  const method = (init.method ?? "GET").toUpperCase()
  const [, area, name, ...rest] = url.pathname.split("/")
  const request: Request = {
    body: typeof init.body === "string" ? JSON.parse(init.body) : {},
    query: url.searchParams,
    name: decodeURIComponent(name ?? ""),
  }
  try {
    if (`${method} ${url.pathname}` === "POST /backup") return backup(request)
    const route =
      ROUTES[`${method} ${url.pathname}`] ??
      ROUTES[`${method} /${[area, "*", ...rest].join("/")}`]
    if (!route) throw new Refusal(404, `Not in the demo: ${method} ${url.pathname}`)
    const result = route(request)
    // A copy, as over a wire: the page must not hold the server's own rows.
    return result === undefined ? new Response(null, { status: 204 }) : Response.json(result)
  } catch (caught) {
    if (!(caught instanceof Refusal)) throw caught
    return Response.json({ detail: caught.message }, { status: caught.status })
  }
}
