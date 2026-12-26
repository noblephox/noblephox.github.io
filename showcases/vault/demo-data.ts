import type {
  CredentialEntry,
  TotpEntry,
  VaultPayload,
} from "@/lib/crypto/vault-schema"

/* Made-up entries for the demo. No name, password or secret here is anybody's. */

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()

type Credential = Pick<
  CredentialEntry,
  "title" | "username" | "password" | "url" | "tags"
> &
  Partial<Pick<CredentialEntry, "notes" | "favorite">>

const CREDENTIALS: Credential[] = [
  { title: "GitHub", username: "sam-rivera", password: "vQ7!pinecone-Harbor-29", url: "https://github.com", tags: ["work", "dev"], favorite: true, notes: "Recovery codes are in the safe." },
  { title: "Google", username: "sam.rivera@example.com", password: "Lantern#84-quiet-Mosaic", url: "https://accounts.google.com", tags: ["personal"], favorite: true },
  { title: "Cloudflare", username: "ops@example.com", password: "k2$Zt9&wRm5!xLq8", url: "https://dash.cloudflare.com", tags: ["work", "infra"], favorite: true, notes: "DNS for example.com and example.org." },
  { title: "Hetzner", username: "ops@example.com", password: "Gravel_71_orbit_Velvet", url: "https://console.hetzner.cloud", tags: ["work", "infra"] },
  { title: "Stripe", username: "billing@example.com", password: "nB4^hy7Tq!2vJe9s", url: "https://dashboard.stripe.com", tags: ["work", "finance"] },
  { title: "Figma", username: "sam.rivera@example.com", password: "Copper-Walnut-630!", url: "https://www.figma.com", tags: ["work"] },
  { title: "Spotify", username: "sam.rivera@example.com", password: "summer2019", url: "https://open.spotify.com", tags: ["personal"], notes: "Old and weak. Change it." },
  { title: "Netflix", username: "family@example.com", password: "Popcorn&Blanket_52", url: "https://www.netflix.com", tags: ["personal", "shared"] },
  { title: "Staging database", username: "app_rw", password: "9fK!uW3zPq#7bXd2", url: "", tags: ["infra"], notes: "postgres://db.staging.example.com:5432/app\nOnly through the VPN." },
  { title: "Office Wi-Fi", username: "Example Guest", password: "meadow-kettle-419", url: "", tags: ["shared"] },
]

type Totp = Pick<TotpEntry, "issuer" | "account" | "secret" | "tags"> &
  Partial<Pick<TotpEntry, "algorithm" | "digits" | "period" | "favorite" | "notes">>

const TOTPS: Totp[] = [
  { issuer: "GitHub", account: "sam-rivera", secret: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", tags: ["work", "dev"], favorite: true },
  { issuer: "Google", account: "sam.rivera@example.com", secret: "KRSXG5CTMVRXEZLUKRSXG5CTMVRXEZLU", tags: ["personal"], favorite: true },
  { issuer: "Cloudflare", account: "ops@example.com", secret: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", tags: ["work", "infra"] },
  { issuer: "Stripe", account: "billing@example.com", secret: "MFRGGZDFMZTWQ2LKMFRGGZDFMZTWQ2LK", tags: ["work", "finance"] },
  { issuer: "Discord", account: "samr", secret: "NBSWY3DPFQQHO33SNRSCCIDENBSWY3DP", tags: ["personal"] },
  { issuer: "Company VPN", account: "sam@example.com", secret: "ORSXG5BRGIZTINJWG44DSMBRORSXG5BR", tags: ["work", "infra"], algorithm: "SHA256", digits: 8, period: 60, notes: "Eight digits, one minute." },
]

export function demoPayload(): VaultPayload {
  return {
    schema_version: 1,
    vault_id: crypto.randomUUID(),
    created_at: daysAgo(240),
    updated_at: daysAgo(1),
    settings: { auto_lock_minutes: 15, clipboard_clear_seconds: 30 },
    credentials: CREDENTIALS.map((entry, i) => ({
      notes: "",
      favorite: false,
      ...entry,
      id: crypto.randomUUID(),
      created_at: daysAgo(240 - i * 17),
      updated_at: daysAgo(1 + i * 9),
    })),
    totps: TOTPS.map((entry, i) => ({
      algorithm: "SHA1",
      digits: 6,
      period: 30,
      notes: "",
      favorite: false,
      ...entry,
      id: crypto.randomUUID(),
      created_at: daysAgo(230 - i * 21),
      updated_at: daysAgo(3 + i * 14),
    })),
  }
}
