/**
 * Signed state of a question's audit log (startplan T4), in the open C2SP format "tlog-checkpoint" in a "signed note",
 * as used by Certificate Transparency logs and Go's checksum database:
 *
 *   nimbus.vote/frage/<id>        origin
 *   <size>                        number of entries
 *   <base64 Merkle root>          merkle.ts, RFC 6962
 *
 *   — nimbus.vote <base64(key ID ‖ Ed25519 signature)>
 *
 * Nimbus cannot later deny a checkpoint it signed. Two checkpoints that do not fit the same log (different root at the
 * same size, or a later log that does not start with an earlier one) prove that Nimbus showed people different logs.
 * Ed25519 from node:crypto, no own cryptography. Runs with plain Node (copied into the recount kit).
 */
import { createHash, createPrivateKey, createPublicKey, sign, verify, type KeyObject } from "node:crypto"

export const KEY_NAME = "nimbus.vote"
export const checkpointOrigin = (questionId: string) => `${KEY_NAME}/frage/${questionId}`

const PKCS8_ED25519 = Buffer.from("302e020100300506032b657004220420", "hex")
const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex")
const ALG_ED25519 = 0x01

function privateFromSeed(seedHex: string): KeyObject {
  if (!/^[0-9a-f]{64}$/.test(seedHex)) throw new Error("CHECKPOINT_KEY_SEED: 64 Hex-Zeichen")
  return createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, Buffer.from(seedHex, "hex")]), format: "der", type: "pkcs8" })
}

const rawPublic = (k: KeyObject) => Buffer.from(createPublicKey(k).export({ format: "der", type: "spki" })).subarray(SPKI_ED25519.length)

/** C2SP key ID: the first 4 bytes of SHA-256(name ‖ "\n" ‖ 0x01 ‖ public key). */
const keyId = (name: string, pub: Buffer) =>
  createHash("sha256").update(Buffer.concat([Buffer.from(`${name}\n`), Buffer.from([ALG_ED25519]), pub])).digest().subarray(0, 4)

/** Public verifier key in C2SP form "<name>+<key ID hex>+<base64(0x01 ‖ public key)>", to publish (recount repo). */
export function verifierKey(seedHex: string, name = KEY_NAME): string {
  const pub = rawPublic(privateFromSeed(seedHex))
  return `${name}+${keyId(name, pub).toString("hex")}+${Buffer.concat([Buffer.from([ALG_ED25519]), pub]).toString("base64")}`
}

function body(origin: string, size: number, rootHex: string): string {
  if (!/^[0-9a-f]{64}$/.test(rootHex) || !Number.isSafeInteger(size) || size < 0 || /\n/.test(origin)) throw new Error("ungültiger Stand")
  return `${origin}\n${size}\n${Buffer.from(rootHex, "hex").toString("base64")}\n`
}

export function signCheckpoint(seedHex: string, origin: string, size: number, rootHex: string, name = KEY_NAME): string {
  const key = privateFromSeed(seedHex)
  const text = body(origin, size, rootHex)
  const signature = sign(null, Buffer.from(text), key)
  return `${text}\n— ${name} ${Buffer.concat([keyId(name, rawPublic(key)), signature]).toString("base64")}\n`
}

export type OpenedCheckpoint = { ok: true; origin: string; size: number; root: string } | { ok: false; problem: string }

/** Checks a signed checkpoint with the published verifier key and reads it. */
export function openCheckpoint(note: string, vkey: string): OpenedCheckpoint {
  const [name, idHex, keyB64, ...rest] = vkey.trim().split("+")
  const keyBytes = keyB64 ? Buffer.from(keyB64, "base64") : Buffer.alloc(0)
  if (rest.length || !name || !/^[0-9a-f]{8}$/.test(idHex ?? "") || keyBytes.length !== 33 || keyBytes[0] !== ALG_ED25519) {
    return { ok: false, problem: "ungültiger Prüfschlüssel" }
  }
  const pub = keyBytes.subarray(1)
  if (keyId(name, pub).toString("hex") !== idHex) return { ok: false, problem: "ungültiger Prüfschlüssel" }
  const split = note.indexOf("\n\n")
  if (split < 0) return { ok: false, problem: "kein unterschriebener Stand" }
  const text = note.slice(0, split + 1)
  const lines = text.split("\n")
  if (lines.length !== 4 || !/^(0|[1-9][0-9]{0,15})$/.test(lines[1])) return { ok: false, problem: "Stand unlesbar" }
  const rootBytes = Buffer.from(lines[2], "base64")
  if (rootBytes.length !== 32 || rootBytes.toString("base64") !== lines[2]) return { ok: false, problem: "Stand unlesbar" }
  const prefix = `— ${name} `
  const sigLine = note.slice(split + 2).split("\n").find((l) => l.startsWith(prefix))
  if (!sigLine) return { ok: false, problem: "keine Unterschrift von Nimbus" }
  const sig = Buffer.from(sigLine.slice(prefix.length), "base64")
  if (sig.length !== 68 || sig.subarray(0, 4).toString("hex") !== idHex) return { ok: false, problem: "Unterschrift mit fremdem Schlüssel" }
  const spki = createPublicKey({ key: Buffer.concat([SPKI_ED25519, pub]), format: "der", type: "spki" })
  if (!verify(null, Buffer.from(text), spki, sig.subarray(4))) return { ok: false, problem: "Unterschrift ungültig" }
  return { ok: true, origin: lines[0], size: Number(lines[1]), root: rootBytes.toString("hex") }
}
