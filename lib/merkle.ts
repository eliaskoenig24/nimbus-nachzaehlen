/**
 * Merkle tree over a question's audit log (startplan A1, model: Certificate Transparency, RFC 6962 / C2SP tlog-tiles).
 * The hash chain stays; the tree is built over the entryHash values in order. With it a single entry can be checked
 * against one short root, without loading millions of entries: one bundle of 256 entries, the roots of all bundles
 * and the root in the anchor are enough.
 *
 * Runs with plain Node (counting tool): relative imports with .ts extension.
 */
import { createHash } from "node:crypto"

/** Entries per bundle; a power of two, so every full bundle is a subtree of the whole tree. */
export const BUNDLE_SIZE = 256

const sha = (...parts: Uint8Array[]) => {
  const h = createHash("sha256")
  for (const p of parts) h.update(p)
  return new Uint8Array(h.digest())
}
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex")
const bytes = (h: string) => {
  if (!/^[0-9a-f]{64}$/.test(h)) throw new Error("invalid hash")
  return new Uint8Array(Buffer.from(h, "hex"))
}
const LEAF = new Uint8Array([0])
const NODE = new Uint8Array([1])

/** Hash of the empty tree (RFC 6962: hash of the empty string). */
export const EMPTY_ROOT = hex(sha())

export const leafHash = (entryHash: string) => hex(sha(LEAF, bytes(entryHash)))
export const nodeHash = (left: string, right: string) => hex(sha(NODE, bytes(left), bytes(right)))

/** Largest power of two smaller than n (n > 1). */
const split = (n: number) => {
  let k = 1
  while (k * 2 < n) k *= 2
  return k
}

/** RFC 6962 tree hash over already hashed leaves. */
function treeOfLeaves(leaves: string[]): string {
  if (leaves.length === 0) return EMPTY_ROOT
  if (leaves.length === 1) return leaves[0]
  const k = split(leaves.length)
  return nodeHash(treeOfLeaves(leaves.slice(0, k)), treeOfLeaves(leaves.slice(k)))
}

/** Root over the entryHash values of a log. */
export const merkleRoot = (entryHashes: string[]) => treeOfLeaves(entryHashes.map(leafHash))

/** Root of each bundle of 256 entries (the last one may be shorter). */
export function bundleRoots(entryHashes: string[]): string[] {
  const roots: string[] = []
  for (let i = 0; i < entryHashes.length; i += BUNDLE_SIZE) roots.push(merkleRoot(entryHashes.slice(i, i + BUNDLE_SIZE)))
  return roots
}

/**
 * Whole root from the bundle roots alone. Works because every split of the tree falls on a bundle border
 * (bundles are a power of two long and only the last one is shorter).
 */
export function rootFromBundles(roots: string[]): string {
  if (roots.length === 0) return EMPTY_ROOT
  if (roots.length === 1) return roots[0]
  const k = split(roots.length)
  return nodeHash(rootFromBundles(roots.slice(0, k)), rootFromBundles(roots.slice(k)))
}

/**
 * Checks one entry with only its bundle: the bundle gives its root, which must be in the list of bundle roots,
 * and that list must give the root that the anchor (or checkpoint) confirms.
 */
export function entryInBundles(
  entryHash: string,
  bundleIndex: number,
  bundle: string[],
  roots: string[],
  root: string,
): "ok" | "not_in_bundle" | "bundle_mismatch" | "root_mismatch" {
  if (!bundle.includes(entryHash)) return "not_in_bundle"
  if (roots[bundleIndex] !== merkleRoot(bundle)) return "bundle_mismatch"
  if (rootFromBundles(roots) !== root) return "root_mismatch"
  return "ok"
}
