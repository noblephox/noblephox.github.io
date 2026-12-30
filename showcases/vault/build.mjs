/**
 * Static-export adapter for `noblephox/vault` (its `web/` panel).
 *
 * The encryption is Vault's own and really runs. Only the server is played by
 * `demo-server.ts`, in the memory of the tab, and any passphrase opens the vault.
 */

import { join } from "node:path"

import { Stage, buildStatic, makeStatic } from "../lib/panel.mjs"

const HERE = import.meta.dirname

export async function buildShowcase({ mount, stageDir, outDir }) {
  const stage = new Stage("vault", stageDir)
  stage.copyIn(join(HERE, "demo-server.ts"), "lib/demo-server.ts")
  stage.copyIn(join(HERE, "demo-data.ts"), "lib/demo-data.ts")
  makeStatic(stage, {
    mount,
    headers: { "X-Forwarded-User": "demo", "X-Auth-Method": "mtls" },
  })

  // Any passphrase makes the same key.
  stage.swap(
    "lib/crypto/cipher.ts",
    "passphraseFor(kdfSaltB64, passphrase),",
    'passphraseFor(kdfSaltB64, "demo"),'
  )
  const gate = "app/(vault)/_components/vault-gate.tsx"
  stage.swap(
    gate,
    /if \(!passphrase\) \{\s*refuse\("Enter your passphrase", true\)[\s\S]*?return\s*\}/,
    ""
  )
  stage.swap(
    gate,
    "<FieldDescription>It never leaves this browser</FieldDescription>",
    "<FieldDescription>Demo: type anything, or leave it empty</FieldDescription>"
  )
  stage.swap(
    gate,
    'subtitle="Encrypted credentials and one-time codes"',
    'subtitle="Demo with made-up entries. Nothing is saved: a reload starts over."'
  )

  buildStatic(stage, outDir, {
    AUTH_MODE: "headers",
    ALLOW_UNAUTHENTICATED_PROXY: "1",
  })
}
