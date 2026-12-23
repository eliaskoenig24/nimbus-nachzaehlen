/**
 * The member tree in blocks (E54, docs/grundstock.md, spec §6). Shared by server, phone and the public
 * counting tool, so: relative imports only, no Node built-ins.
 *
 * Semaphore's tree (LeanIMT) hashes the same way at every level and lets a lone left node move up
 * unchanged. Two consequences carry everything here:
 * - A complete, aligned part of the tree (2^l members) has the same node whatever comes after it.
 *   So the tree of the first n members is fixed by at most 33 such parts ("peaks", the frontier), and
 *   the root after each new member needs about 32 hashes, never the whole tree.
 * - A Merkle path can be put together layer by layer: inside the member's tile of 256, inside its
 *   block of 256 tiles (65,536 members), then over all block roots.
 *
 * Positions can exceed 2^31, so no bit operators on them (JavaScript's are 32 bit).
 */
import { Group, type MerkleProof } from "@semaphore-protocol/core"
import { poseidon2 } from "poseidon-lite/poseidon2"

/** Members per tile: the phone hashes only its own tile of members. */
export const TILE_BITS = 8
/** Members per block (2^16 = 65,536): what one download contains. */
export const BLOCK_BITS = 16
/** Most members a tree can hold (Semaphore allows depth up to 32). */
export const MAX_TREE_BITS = 32

export const hashPair = (left: string, right: string) => poseidon2([BigInt(left), BigInt(right)]).toString()

const bit = (n: number, l: number) => Math.floor(n / 2 ** l) % 2 === 1

/** Peaks per level: frontier[l] is the node of the complete part of 2^l members, if the size has bit l. */
export type Frontier = (string | null)[]

export const emptyFrontier = (): Frontier => Array.from({ length: MAX_TREE_BITS + 1 }, () => null)

/** A node that became complete while appending: level, index in that level, value. */
export type NewNode = { level: number; idx: number; value: string }

/** Appends one member. Returns the new frontier and every node that became complete (level 0 = the member). */
export function pushLeaf(frontier: Frontier, size: number, leaf: string): { frontier: Frontier; created: NewNode[] } {
  if (size >= 2 ** MAX_TREE_BITS) throw new Error("Baum voll")
  const next = [...frontier]
  const created: NewNode[] = [{ level: 0, idx: size, value: leaf }]
  let node = leaf
  let l = 0
  while (bit(size, l)) {
    const left = next[l]
    if (left === null) throw new Error("Spitzen passen nicht zur Größe")
    node = hashPair(left, node)
    next[l] = null
    l++
    created.push({ level: l, idx: Math.floor(size / 2 ** l), value: node })
  }
  next[l] = node
  return { frontier: next, created }
}

/** Root of the part of the tree below `level`, from its peaks; null if there is none. */
export function foldBelow(frontier: Frontier, level: number): string | null {
  let acc: string | null = null
  for (let l = 0; l < level; l++) {
    const peak = frontier[l]
    if (peak !== null && peak !== undefined) acc = acc === null ? peak : hashPair(peak, acc)
  }
  return acc
}

/** Root of the whole tree; "0" for an empty one (as Semaphore stores it). */
export const frontierRoot = (frontier: Frontier) => foldBelow(frontier, MAX_TREE_BITS + 1) ?? "0"

/** Which nodes form the frontier of the first `size` members: [level, index]. */
export function peakPositions(size: number): [number, number][] {
  const out: [number, number][] = []
  for (let l = 0; l <= MAX_TREE_BITS; l++) if (bit(size, l)) out.push([l, Math.floor(size / 2 ** l) - 1])
  return out
}

/** Frontier of the first `size` members, from nodes of any tree that contains them in the same order. */
export function frontierFrom(size: number, nodeAt: (level: number, idx: number) => string): Frontier {
  const f = emptyFrontier()
  for (const [l, idx] of peakPositions(size)) f[l] = nodeAt(l, idx)
  return f
}

/** Checks that a frontier is well formed for this size (published data comes from outside). */
export function frontierProblem(frontier: unknown, size: number): string | null {
  if (!Array.isArray(frontier) || frontier.length !== MAX_TREE_BITS + 1) return "Spitzen unvollständig"
  for (let l = 0; l <= MAX_TREE_BITS; l++) {
    const p = frontier[l]
    if (bit(size, l) !== (typeof p === "string")) return "Spitzen passen nicht zur Größe"
    if (typeof p === "string" && !/^(0|[1-9][0-9]{0,77})$/.test(p)) return "ungültige Spitze"
  }
  return null
}

/** Root of a list of nodes as one LeanIMT (members "0" included). */
export function rootOf(nodes: readonly string[]): string {
  let f = emptyFrontier()
  nodes.forEach((n, i) => (f = pushLeaf(f, i, n).frontier))
  return frontierRoot(f)
}

function lean(nodes: readonly string[]): Group {
  const g = new Group()
  for (const n of nodes) {
    if (n === "0") {
      // Group refuses 0 directly; inserting and removing gives exactly the tree with a 0 member.
      g.addMember(1n)
      g.removeMember(g.size - 1)
    } else g.addMember(BigInt(n))
  }
  return g
}

/** One layer of a path: the nodes of the member's tile, block or the block roots, and the position in it. */
export type Layer = { nodes: readonly string[]; index: number }

/**
 * Merkle path for Semaphore's generateProof, from the layers bottom up. The root of each layer must be
 * the node at `index` of the next one (checked: wrong data from the server fails here, not later).
 * Every layer except the top must be complete (2^bits nodes) unless it is the last part of the tree.
 */
export function pathFromLayers(layers: readonly Layer[]): MerkleProof {
  if (layers.length === 0) throw new Error("keine Ebenen")
  let index = 0
  let used = 0
  let siblings: bigint[] = []
  let leaf: bigint | null = null
  let root: bigint = 0n
  for (const [i, layer] of layers.entries()) {
    const p = lean(layer.nodes).generateMerkleProof(layer.index)
    const above = layers[i + 1]
    if (above && p.root.toString() !== above.nodes[above.index]) throw new Error(`Ebene ${i + 1} passt nicht zur nächsten`)
    leaf ??= p.leaf
    // LeanIMT paths only list levels that have a sibling; the index bits follow the same levels.
    index += p.index * 2 ** used
    used += p.siblings.length
    siblings = [...siblings, ...p.siblings]
    root = p.root
  }
  return { root, leaf: leaf as bigint, index, siblings }
}

/**
 * Proof depth for a tree of this size: 16 while it fits (the depth used since the start), otherwise 32.
 * Only these two have circuit files (src/lib/vote/artifacts.ts); a depth-32 proof fits every smaller tree.
 */
export function proofDepth(size: number): 16 | 32 {
  return size <= 2 ** 16 ? 16 : 32
}
