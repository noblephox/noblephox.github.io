import {
  computeGateProof,
  deriveVaultKeys,
  encryptVaultPayload,
  generateSaltB64,
} from "@/lib/crypto/cipher"
import { randomBytes, toBase64Url } from "@/lib/crypto/encoding"
import { getKdfPreset, type KdfParams } from "@/lib/crypto/kdf"
import { demoPayload } from "@/lib/demo-data"
import type {
  ChallengeResponse,
  InitVaultRequest,
  InitVaultResponse,
  RekeyVaultRequest,
  RekeyVaultResponse,
  RevisionDetail,
  RevisionSummary,
  UnlockVaultResponse,
  UpdateVaultResponse,
  VaultStatusResponse,
} from "@/lib/vault-api"

/*
 * Vault's server for the demo: the same API, kept in the memory of this tab. As the real one it
 * only ever holds the encrypted vault. A reload starts over.
 */

type Stored = {
  version: number
  kdf_salt: string
  kdf_params: KdfParams
  gate_seed: string
  gate_proof: string
  encrypted_blob: string
  created_at: string
  updated_at: string
  revisions: RevisionDetail[]
}

const MAX_REVISIONS = 20
const ANSWER_MS = 80

let revisionId = 0
let vault: Promise<Stored | null> | null = null

/** The vault of the demo, made when it is first asked for. */
async function seed(): Promise<Stored> {
  const kdf_salt = generateSaltB64()
  const kdf_params = getKdfPreset("standard").params
  const gate_seed = toBase64Url(randomBytes(32))
  const { encKey, gateKey } = await deriveVaultKeys("", kdf_salt, kdf_params)
  const payload = demoPayload()
  return {
    version: 1,
    kdf_salt,
    kdf_params,
    gate_seed,
    gate_proof: await computeGateProof(gateKey, gate_seed),
    encrypted_blob: await encryptVaultPayload(encKey, kdf_salt, payload, kdf_params),
    created_at: payload.created_at,
    updated_at: payload.updated_at,
    revisions: [],
  }
}

class Refusal extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

const blobBytes = (blob: string) => Math.floor((blob.length * 3) / 4)
const summaries = (stored: Stored): RevisionSummary[] =>
  stored.revisions.map(({ id, version, blob_bytes, created_at }) => ({
    id,
    version,
    blob_bytes,
    created_at,
  }))

async function answer(method: string, path: string, body: unknown): Promise<unknown> {
  vault ??= seed()
  const stored = await vault

  /** The vault, for a request that proves it knows the key. */
  const opened = (proof: string): Stored => {
    if (!stored) throw new Refusal(404, "Vault is not initialized.")
    if (stored.gate_proof !== proof) throw new Refusal(401, "Invalid gate proof.")
    return stored
  }
  const atVersion = (current: Stored, expected: number) => {
    if (current.version !== expected) throw new Refusal(409, "Version conflict.")
  }

  switch (`${method} ${path}`) {
    case "GET /v1/vault/status": {
      if (!stored) return { initialized: false } satisfies VaultStatusResponse
      return {
        initialized: true,
        version: stored.version,
        kdf_salt: stored.kdf_salt,
        kdf_params: stored.kdf_params,
        gate_seed: stored.gate_seed,
        blob_bytes: blobBytes(stored.encrypted_blob),
        revisions_count: stored.revisions.length,
        created_at: stored.created_at,
        updated_at: stored.updated_at,
      } satisfies VaultStatusResponse
    }

    case "POST /v1/vault/challenge":
      return {
        gate_seed: toBase64Url(randomBytes(32)),
        expires_at: new Date(Date.now() + 600_000).toISOString(),
      } satisfies ChallengeResponse

    case "POST /v1/vault/init": {
      if (stored) throw new Refusal(409, "Vault is already initialized.")
      const req = body as InitVaultRequest
      const now = new Date().toISOString()
      vault = Promise.resolve({
        ...req,
        version: 1,
        created_at: now,
        updated_at: now,
        revisions: [],
      })
      return {
        version: 1,
        created_at: now,
        updated_at: now,
        blob_bytes: blobBytes(req.encrypted_blob),
      } satisfies InitVaultResponse
    }

    case "POST /v1/vault/unlock": {
      const current = opened((body as { gate_proof: string }).gate_proof)
      return {
        version: current.version,
        kdf_salt: current.kdf_salt,
        kdf_params: current.kdf_params,
        gate_seed: current.gate_seed,
        encrypted_blob: current.encrypted_blob,
        blob_bytes: blobBytes(current.encrypted_blob),
        created_at: current.created_at,
        updated_at: current.updated_at,
        revisions: summaries(current),
      } satisfies UnlockVaultResponse
    }

    case "PUT /v1/vault": {
      const req = body as {
        gate_proof: string
        expected_version: number
        encrypted_blob: string
      }
      const current = opened(req.gate_proof)
      atVersion(current, req.expected_version)
      // What the vault was before stays as a snapshot.
      current.revisions = [
        {
          id: ++revisionId,
          version: current.version,
          blob_bytes: blobBytes(current.encrypted_blob),
          created_at: current.updated_at,
          encrypted_blob: current.encrypted_blob,
        },
        ...current.revisions,
      ].slice(0, MAX_REVISIONS)
      current.version += 1
      current.encrypted_blob = req.encrypted_blob
      current.updated_at = new Date().toISOString()
      return {
        version: current.version,
        updated_at: current.updated_at,
        blob_bytes: blobBytes(current.encrypted_blob),
        revisions: summaries(current),
      } satisfies UpdateVaultResponse
    }

    case "POST /v1/vault/rekey": {
      const req = body as RekeyVaultRequest
      const current = opened(req.current_gate_proof)
      atVersion(current, req.expected_version)
      Object.assign(current, {
        version: current.version + 1,
        kdf_salt: req.new_kdf_salt,
        kdf_params: req.new_kdf_params,
        gate_seed: req.new_gate_seed,
        gate_proof: req.new_gate_proof,
        encrypted_blob: req.new_encrypted_blob,
        updated_at: new Date().toISOString(),
        revisions: [], // made with the old key
      })
      return {
        version: current.version,
        updated_at: current.updated_at,
        blob_bytes: blobBytes(current.encrypted_blob),
        gate_seed: current.gate_seed,
        revisions: [],
      } satisfies RekeyVaultResponse
    }

    case "DELETE /v1/vault":
      opened((body as { gate_proof: string }).gate_proof)
      vault = Promise.resolve(null)
      return { reset: true }
  }

  const revision = /^\/v1\/vault\/revisions\/(\d+)$/.exec(path)
  if (method === "POST" && revision) {
    const current = opened((body as { gate_proof: string }).gate_proof)
    const found = current.revisions.find(({ id }) => id === Number(revision[1]))
    if (!found) throw new Refusal(404, "Revision not found.")
    return found satisfies RevisionDetail
  }
  throw new Refusal(404, `Not in the demo: ${method} ${path}`)
}

export async function demoFetch(path: string, init: RequestInit = {}): Promise<Response> {
  await new Promise((resolve) => setTimeout(resolve, ANSWER_MS))
  try {
    const body = typeof init.body === "string" ? JSON.parse(init.body) : {}
    return Response.json(await answer((init.method ?? "GET").toUpperCase(), path, body))
  } catch (caught) {
    if (!(caught instanceof Refusal)) throw caught
    return Response.json({ detail: caught.message }, { status: caught.status })
  }
}
