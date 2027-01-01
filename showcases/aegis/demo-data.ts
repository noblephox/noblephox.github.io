import type {
  Addresses,
  AegisDomain,
  AegisGroup,
  AegisProject,
  AegisUser,
  AuditEntry,
  CAKey,
  DnsRecord,
  DomainToken,
  ExternalSite,
  LogEvent,
  LogPolicy,
  PathRule,
  SSOConfig,
  SSOSession,
} from "@/lib/aegis-api"

/* A made-up company behind a made-up server, and what the demo's pages share. */

export const VERSION = "__VERSION__"
export const DOMAIN = "example.com"
export const PANEL_DOMAIN = `aegis.${DOMAIN}`

const HOUR = 3_600_000
const DAY = 24 * HOUR
export const inDays = (days: number) => new Date(Date.now() + days * DAY).toISOString()
export const hoursAgo = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString()

export function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) =>
    b.toString(16).padStart(2, "0")
  ).join("")
}
export const fingerprint = () => randomHex(32)

/** Looks like a PEM file and says what it is. */
export function fakePem(kind: string, name: string): string {
  const text = `Made up by the Aegis demo, not a real key or certificate: ${name} ${randomHex(48)}`
  const lines = btoa(text).match(/.{1,64}/g) ?? []
  return `-----BEGIN ${kind}-----\n${lines.join("\n")}\n-----END ${kind}-----\n`
}

export function makeCA(id: number, ageDays: number, days: number): CAKey {
  return {
    id,
    role: "active",
    cert_pem: fakePem("CERTIFICATE", `Aegis Root CA ${id}`),
    fingerprint: fingerprint(),
    serial: randomHex(16),
    not_before: inDays(-ageDays),
    not_after: inDays(days - ageDays),
    created_at: inDays(-ageDays),
  }
}

/* ---------- Addresses ---------- */

type Person = {
  name: string
  groups: string[]
  note?: string
  off?: true
  /** Days the certificate is still good for; negative: it has run out. */
  cert?: number
  /** Days the token is still good for; 0: for ever. */
  token?: number
  sso?: true
  /** Hours since they were last seen. */
  seen?: number
  sessions?: [browser: keyof typeof BROWSERS, ip: string][]
}

const BROWSERS = {
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
  iphone:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
  linux: "Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0",
}

const PEOPLE: Person[] = [
  { name: "admin", groups: ["sudo", "ops"], note: "This is you", cert: 290, token: 180, sso: true, seen: 0.1, sessions: [["mac", "198.51.100.14"], ["iphone", "198.51.100.88"]] },
  { name: "mira", groups: ["sudo", "ops", "dev"], note: "On call for the EU servers", cert: 145, token: 0, sso: true, seen: 1.5, sessions: [["linux", "203.0.113.42"]] },
  { name: "alice", groups: ["dev"], note: "Frontend", cert: 4, sso: true, seen: 4, sessions: [["mac", "198.51.100.21"]] },
  { name: "bob", groups: ["ops", "dev"], note: "Build pipeline", cert: 82, token: 2, sso: true, seen: 0.4, sessions: [["linux", "192.0.2.77"]] },
  { name: "carol", groups: ["finance"], note: "Accounting", cert: 210, sso: true, seen: 72 },
  { name: "dave", groups: ["dev"], note: "Left in autumn", off: true, cert: -12, seen: 900 },
  { name: "erin", groups: ["design", "dev"], note: "Design system", cert: 60, sso: true, seen: 11, sessions: [["mac", "198.51.100.64"]] },
  { name: "backup-bot", groups: ["ops"], note: "Nightly backups", token: 0, seen: 7 },
  { name: "grace", groups: ["support"], note: "Support", sso: true, seen: 30 },
  { name: "ivan", groups: [], note: "Starts on Monday, no team yet", sso: true },
]

/** Users made in the demo share this page: an export has pages only for the ones it knew. */
export const ADDED_USER_PAGE = "added"
export const USER_PAGES = [...PEOPLE.map(({ name }) => name), ADDED_USER_PAGE]
export const userHref = (name: string) =>
  name !== ADDED_USER_PAGE && USER_PAGES.includes(name)
    ? `/users/${name}`
    : `/users/${ADDED_USER_PAGE}?name=${encodeURIComponent(name)}`

/** More than the demo starts with, for the ones that are made in it. */
export const PROJECT_IDS = Array.from({ length: 60 }, (_, i) => String(i + 1))

/** Domains added in the demo share a page too. */
export const ADDED_DOMAIN_PAGE = "added"
export const DOMAIN_PAGES = [DOMAIN, "example.org", "example.net", ADDED_DOMAIN_PAGE]
export const domainHref = (name: string) =>
  name !== ADDED_DOMAIN_PAGE && DOMAIN_PAGES.includes(name)
    ? `/domains/${name}`
    : `/domains/${ADDED_DOMAIN_PAGE}?name=${encodeURIComponent(name)}`
/** The name in an address that `domainHref` made. */
export const domainIn = (href: string) =>
  decodeURIComponent(href.split("?name=")[1] ?? href.slice("/domains/".length))

const readers = new Set<() => void>()
export const readAgain = () => readers.forEach((read) => read())
export function onReadAgain(read: () => void): () => void {
  readers.add(read)
  return () => void readers.delete(read)
}

/* ---------- What the server starts with ---------- */

export type StoredProject = Omit<
  AegisProject,
  "caddyfile_preview" | "env" | "loopback_warning"
> & { secret: string }
export type StoredGroup = Omit<AegisGroup, "user_count" | "project_count">

const anyone = (path: string): PathRule => ({ path, access: "anyone", groups: [] })
const only = (path: string, ...groups: string[]): PathRule => ({ path, access: "groups", groups })

const PROJECTS: Partial<StoredProject>[] = [
  { name: "aegis-panel", domains: [PANEL_DOMAIN], upstream: "127.0.0.1:3100", mtls_enabled: true, sso_enabled: true, groups: ["sudo"], rules: [anyone("/healthz")], note: "This panel" },
  { name: "vault", domains: [`vault.${DOMAIN}`], upstream: "127.0.0.1:3000", mtls_enabled: true, groups: ["sudo", "ops"], note: "Passwords and one-time codes" },
  { name: "grafana", domains: [`grafana.${DOMAIN}`], upstream: "127.0.0.1:3300", mtls_enabled: true, sso_enabled: true, token_enabled: true, groups: ["ops", "dev"], rules: [anyone("/api/health"), only("/admin/*", "ops")], note: "Metrics and alerts" },
  { name: "billing", domains: [`billing.${DOMAIN}`], upstream: "127.0.0.1:4200", mtls_enabled: true, groups: ["finance"], note: "Certificates only" },
  { name: "wiki", domains: [`wiki.${DOMAIN}`, "wiki.example.org"], server: "nas", upstream: "127.0.0.1:8080", sso_enabled: true, groups: ["ops", "dev", "design", "support"], rules: [anyone("/robots.txt")], note: "Handbook, on the NAS" },
  { name: "ci", domains: [`ci.${DOMAIN}`], upstream: "127.0.0.1:8120", token_enabled: true, groups: [], rules: [anyone("/webhooks/*")], note: "No group may use it yet" },
  { name: "blog", domains: [`blog.${DOMAIN}`], upstream: "127.0.0.1:4321", auth_mode: "public", note: "Open to everybody" },
  { name: "status", domains: [`status.${DOMAIN}`], upstream: "127.0.0.1:4400", auth_mode: "public", enabled: false, note: "Paused" },
  { name: "photos", domains: [`photos.${DOMAIN}`], server: "nas", upstream: "192.168.1.20:2342", sso_enabled: true, groups: ["design", "ops"], note: "Runs on the NAS at home" },
  { name: "shop", domains: ["shop.example.org"], upstream: "127.0.0.1:4600", auth_mode: "public", note: "Its DNS record is still to be made" },
]

/** This server's address: one that is set aside for examples. */
export const SERVER_IP = "203.0.113.10"

export type StoredDomain = {
  name: string
  primary: boolean
  dns: "manual" | "cloudflare"
  auto_dns: boolean
  certificates: AegisDomain["certificates"]
  /** When its certificate from Let's Encrypt is there. */
  certified?: number
  token?: DomainToken
  /** What Cloudflare has besides the records that Aegis makes. */
  records: DnsRecord[]
}

const dnsRecord = (
  name: string,
  type: string,
  content: string,
  more: Partial<DnsRecord> = {}
): DnsRecord => ({ type, name, content, proxied: false, ttl: 1, by_aegis: false, ...more })

const DOMAINS = (): StoredDomain[] => [
  {
    name: DOMAIN,
    primary: true,
    dns: "cloudflare",
    auto_dns: true,
    certificates: "cloudflare",
    certified: 0,
    token: { state: "ok", zone: DOMAIN, expires_on: inDays(212), checked_at: hoursAgo(0.05) },
    records: [
      dnsRecord(DOMAIN, "A", SERVER_IP, { ttl: 300 }),
      dnsRecord(DOMAIN, "MX", "mx1.mail.example.net", { priority: 10, ttl: 3600 }),
      dnsRecord(DOMAIN, "MX", "mx2.mail.example.net", { priority: 20, ttl: 3600 }),
      dnsRecord(DOMAIN, "TXT", "v=spf1 include:_spf.mail.example.net -all"),
      dnsRecord(`_dmarc.${DOMAIN}`, "TXT", `v=DMARC1; p=quarantine; rua=mailto:postmaster@${DOMAIN}`),
      dnsRecord(`mail._domainkey.${DOMAIN}`, "TXT", "v=DKIM1; k=rsa; p=made-up-by-the-demo"),
      dnsRecord(`www.${DOMAIN}`, "CNAME", DOMAIN, { proxied: true, comment: "Marketing site" }),
      dnsRecord(`docs.${DOMAIN}`, "A", SERVER_IP, { ttl: 300, comment: "In the server's own Caddyfile" }),
    ],
  },
  { name: "example.org", primary: false, dns: "manual", auto_dns: true, certificates: "port80", records: [] },
  {
    name: "example.net",
    primary: false,
    dns: "cloudflare",
    auto_dns: true,
    certificates: "port80",
    token: {
      state: "readonly",
      detail: "The token can only read the records. Aegis needs the permission Zone / DNS / Edit.",
      zone: "example.net",
      checked_at: hoursAgo(0.05),
    },
    records: [dnsRecord("example.net", "TXT", "v=spf1 -all")],
  },
]

/** Names whose owner has not made the record yet. */
const MISSING_NAMES = ["shop.example.org"]

export type StoredServer = {
  name: string
  state: "connected" | "offline" | "waiting" | "expired"
  version: string
  last_seen?: string
  join_expires?: string
  /** Where its SSH server is; "" closes the way. */
  ssh: string
}

const SERVERS = (): StoredServer[] => [
  { name: "nas", state: "connected", version: VERSION, last_seen: hoursAgo(0), ssh: "127.0.0.1:22" },
  { name: "office", state: "waiting", version: "", join_expires: hoursAgo(-0.7), ssh: "127.0.0.1:22" },
]

export const EVERYONE = "everyone"
const GROUPS: [name: string, description: string][] = [
  [EVERYONE, "Added to new users and projects"],
  ["sudo", "May use this panel"],
  ["ops", "Servers and deployment"],
  ["dev", "Developers"],
  ["finance", "Billing and accounting"],
  ["design", "Design"],
  ["support", "Customer support"],
]

const change = (from: unknown, to: unknown) => ({ from, to })
const AUDIT: [hours: number, actor: string, action: string, type: string, target: string, details?: object][] = [
  [2, "admin", "project.update", "project", "status", { enabled: change(true, false) }],
  [5, "mira", "user.token.rotate", "user", "bob", { prefix: "aeg_9f2a41c7" }],
  [9, "admin", "user.create", "user", "ivan", { groups: [], enabled: true, note: "Starts on Monday, no team yet" }],
  [20, "admin", "server.add", "server", "office"],
  [22, "admin", "domain.add", "domain", "example.org", { dns: "manual" }],
  [26, "mira", "user.update", "user", "erin", { groups: change(["design"], ["design", "dev"]) }],
  [31, "admin", "project.create", "project", "ci", { name: "ci", domains: [`ci.${DOMAIN}`], auth: "token" }],
  [52, "mira", "logs.policy.update", "logs", "policy", { audit_ttl_days: change(30, 90) }],
  [75, "admin", "user.sso.set_password", "user", "grace"],
  [98, "admin", "sso.update", "sso", `auth.${DOMAIN}`, { session_ttl_sec: change(86_400, 604_800) }],
  [110, "Aegis", "server.join", "server", "nas"],
  [111, "admin", "server.add", "server", "nas"],
  [120, "root", "backup.create", "backup", `aegis-backup-${DOMAIN}.enc`],
  [900, "mira", "user.update", "user", "dave", { enabled: change(true, false) }],
  [2800, "root", "frontend.add", "project", "aegis-panel", { group: "sudo" }],
]

const EVENTS: [minutes: number, LogEvent["level"], component: string, event: string, rest: Partial<LogEvent>][] = [
  [3, "info", "auth", "verify.allow", { actor: "admin", host: PANEL_DOMAIN, method: "mtls", ip: "198.51.100.14" }],
  [11, "info", "auth", "verify.allow", { actor: "bob", host: `grafana.${DOMAIN}`, method: "token", ip: "192.0.2.77" }],
  [24, "warn", "auth", "verify.deny", { actor: "ivan", host: `grafana.${DOMAIN}`, method: "sso", ip: "198.51.100.55", detail: 'reason="not in an allowed group"' }],
  [48, "info", "sso", "login.success", { actor: "erin", host: `auth.${DOMAIN}`, method: "sso", ip: "198.51.100.64" }],
  [95, "error", "auth", "verify.deny", { actor: "dave", host: `vault.${DOMAIN}`, method: "mtls", ip: "192.0.2.104", detail: 'reason="user is disabled"' }],
  [140, "warn", "sso", "login.failed", { host: `auth.${DOMAIN}`, method: "sso", ip: "192.0.2.104", detail: 'reason="wrong name or password"' }],
  [215, "info", "caddy", "config.sync", { detail: "projects=9" }],
  [430, "info", "auth", "verify.allow", { actor: "backup-bot", host: `grafana.${DOMAIN}`, method: "token", ip: "192.0.2.15" }],
]

export type Server = {
  addresses: { [F in keyof Addresses]: Pick<Addresses[F], "mode" | "address"> }
  ca: CAKey[]
  sso: SSOConfig & { secret: string }
  groups: StoredGroup[]
  users: AegisUser[]
  sessions: SSOSession[]
  projects: StoredProject[]
  external: ExternalSite[]
  audit: AuditEntry[]
  events: LogEvent[]
  policy: LogPolicy
  domains: StoredDomain[]
  /** Names without a DNS record, and since when new ones are known. */
  missing: Set<string>
  fresh: Map<string, number>
  servers: StoredServer[]
}

export function createServer(): Server {
  const server: Server = {
    addresses: { ipv4: { mode: "auto", address: "" }, ipv6: { mode: "auto", address: "" } },
    domains: DOMAINS(),
    missing: new Set(MISSING_NAMES),
    fresh: new Map(),
    servers: SERVERS(),
    ca: [makeCA(1, 120, 3650)],
    sso: {
      enabled: true,
      state: "active",
      host: `auth.${DOMAIN}`,
      cookie_domain: `.${DOMAIN}`,
      session_ttl_sec: 604_800,
      portal_port: 3200,
      secret: randomHex(24),
    },
    groups: GROUPS.map(([name, description]) => ({
      name,
      description,
      created_at: inDays(-118),
      default_users: name === EVERYONE,
      default_projects: name === EVERYONE,
    })),
    users: [],
    sessions: [],
    projects: PROJECTS.map((project, i) => ({
      id: i + 1,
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
      created_at: inDays(-110 + i * 11),
      updated_at: hoursAgo(2 + i * 31),
      secret: randomHex(24),
      ...project,
    })),
    external: [{ domain: `docs.${DOMAIN}`, upstreams: ["127.0.0.1:8090"] }],
    audit: AUDIT.map(([hours, actor, action, target_type, target_id, details], i) => ({
      id: AUDIT.length - i,
      timestamp: hoursAgo(hours),
      actor,
      action,
      target_type,
      target_id,
      details_json: details && JSON.stringify(details),
    })),
    events: EVENTS.map(([minutes, level, component, event, rest]) => ({
      ts: hoursAgo(minutes / 60),
      level,
      component,
      event,
      ...rest,
    })),
    policy: {
      audit_ttl_days: 90,
      audit_max_mb: 50,
      log_ttl_days: 30,
      log_max_size_mb: 25,
      log_max_total_mb: 200,
      caddy_access_logs: true,
    },
  }

  PEOPLE.forEach((person, i) => {
    const id = i + 1
    const seen = person.seen === undefined ? null : hoursAgo(person.seen)
    server.users.push({
      id,
      username: person.name,
      enabled: !person.off,
      groups: person.groups.length ? [EVERYONE, ...person.groups] : [],
      note: person.note ?? "",
      version: 1,
      mtls:
        person.cert === undefined
          ? null
          : {
              user_id: id,
              ca_id: 1,
              serial: randomHex(16),
              fingerprint: fingerprint(),
              not_before: inDays(person.cert - 365),
              not_after: inDays(person.cert),
              issued_at: inDays(person.cert - 365),
              last_used_at: seen,
            },
      token:
        person.token === undefined
          ? null
          : {
              user_id: id,
              prefix: `aeg_${randomHex(4)}`,
              expires_at: person.token ? inDays(person.token) : null,
              issued_at: inDays(-28),
              last_used_at: seen,
            },
      sso: person.sso
        ? { user_id: id, updated_at: inDays(-20), last_auth_at: seen }
        : null,
      active_sessions: 0,
      created_at: inDays(-115 + i * 9),
      updated_at: inDays(-20 + i),
    })
    person.sessions?.forEach(([browser, ip], n) =>
      server.sessions.push({
        id: server.sessions.length + 1,
        user_id: id,
        user_agent: BROWSERS[browser],
        ip,
        created_at: hoursAgo(20 + n * 30),
        expires_at: inDays(6 - n),
        last_seen_at: hoursAgo((person.seen ?? 1) + n * 5),
      })
    )
  })
  return server
}
