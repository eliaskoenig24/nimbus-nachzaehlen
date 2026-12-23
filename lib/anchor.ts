/**
 * Anchor for the daily hash (spec §5, E8): the state of every question's chain at one moment.
 *
 * Published somewhere we do not control (where is still open), it makes one attack visible
 * that the chain alone cannot catch: leaving out entries at the END of a log. A later log
 * must contain the anchored entry at exactly the anchored position.
 *
 * Runs with plain Node (counting tool): relative imports with .ts extension.
 */
import { genesisHash, sha256 } from "./chain.ts"
import { canonicalJson, type LedgerEntry } from "./format.ts"
import { memberGenesisInput, type MemberEntry } from "./members.ts"
import { merkleRoot } from "./merkle.ts"

/** v1: only audit logs. v2 (R2): also every group's member log. Old v1 anchors stay checkable. */
export const ANCHOR_FORMAT_V1 = "ocv-anchor-v1"
export const ANCHOR_FORMAT = "ocv-anchor-v2"

export type AnchorQuestion = {
  questionId: string
  /** Number of entries at anchoring time. */
  entries: number
  /** entryHash of the last entry (genesis hash if there were none). */
  lastHash: string
  /** v2: Merkle root over the anchored entries (merkle.ts), for checking single entries from bundles. */
  root?: string
}

export type AnchorGroup = {
  groupId: string
  /** Number of member log entries at anchoring time. */
  entries: number
  /** entryHash of the last entry (genesis hash if there were none). */
  lastHash: string
}

export type Anchor = {
  format: typeof ANCHOR_FORMAT | typeof ANCHOR_FORMAT_V1
  questions: AnchorQuestion[]
  /** Only in v2. */
  groups?: AnchorGroup[]
  /** Hash over format and questions; this short value is what gets published. */
  anchorHash: string
}

function hashOf(a: Pick<Anchor, "format" | "questions" | "groups">): string {
  return a.format === ANCHOR_FORMAT_V1
    ? sha256(canonicalJson({ format: ANCHOR_FORMAT_V1, questions: a.questions }))
    : sha256(canonicalJson({ format: ANCHOR_FORMAT, questions: a.questions, groups: a.groups ?? [] }))
}

export function anchorGroup(groupId: string, entries: MemberEntry[]): AnchorGroup {
  const last = entries.at(-1)
  return { groupId, entries: entries.length, lastHash: last ? last.entryHash : sha256(memberGenesisInput(groupId)) }
}

export function anchorQuestion(questionId: string, entries: LedgerEntry[]): AnchorQuestion {
  const last = entries.at(-1)
  return {
    questionId,
    entries: entries.length,
    lastHash: last ? last.entryHash : genesisHash(questionId),
    root: merkleRoot(entries.map((e) => e.entryHash)),
  }
}

export function buildAnchor(questions: AnchorQuestion[], groups: AnchorGroup[] = []): Anchor {
  const sorted = [...questions].sort((a, b) => a.questionId.localeCompare(b.questionId))
  const sortedGroups = [...groups].sort((a, b) => a.groupId.localeCompare(b.groupId))
  const base = { format: ANCHOR_FORMAT, questions: sorted, groups: sortedGroups } as const
  return { ...base, anchorHash: hashOf(base) }
}

function validAnchor(anchor: unknown): Anchor | string {
  const a = anchor as Partial<Anchor> | null
  if (!a || (a.format !== ANCHOR_FORMAT && a.format !== ANCHOR_FORMAT_V1) || !Array.isArray(a.questions) || typeof a.anchorHash !== "string") {
    return "Anker hat ein unbekanntes Format"
  }
  if (a.format === ANCHOR_FORMAT && !Array.isArray(a.groups)) return "Anker hat ein unbekanntes Format"
  if (hashOf(a as Anchor) !== a.anchorHash) return "Anker ist in sich nicht stimmig (Gesamt-Prüfwert passt nicht)"
  return a as Anchor
}

/** Like checkAgainstAnchor, for a group's member log: nothing removed or swapped at the end. */
export function checkMemberLogAgainstAnchor(anchor: unknown, groupId: string, entries: MemberEntry[]): AnchorCheck {
  const a = validAnchor(anchor)
  if (typeof a === "string") return { ok: false, problem: a }
  const g = a.groups?.find((x) => x.groupId === groupId)
  if (!g) return { ok: false, problem: "Gruppe kommt im Anker nicht vor" }
  if (entries.length < g.entries) {
    return { ok: false, problem: `Mitgliederprotokoll hat ${entries.length} Einträge, der Anker bestätigt schon ${g.entries}: Einträge fehlen` }
  }
  const atAnchor = g.entries === 0 ? sha256(memberGenesisInput(groupId)) : entries[g.entries - 1].entryHash
  if (atAnchor !== g.lastHash) return { ok: false, problem: `An Position ${g.entries} steht ein anderer Eintrag als im Anker` }
  return { ok: true, anchored: g.entries, addedSince: entries.length - g.entries }
}

export type AnchorCheck =
  | { ok: true; anchored: number; addedSince: number }
  | { ok: false; problem: string }

/**
 * Checks a (later) log of one question against an anchor. More entries than anchored is fine
 * (votes cast since); fewer, or another entry at the anchored position, is not.
 */
export function checkAgainstAnchor(anchor: unknown, questionId: string, entries: LedgerEntry[]): AnchorCheck {
  const a = validAnchor(anchor)
  if (typeof a === "string") return { ok: false, problem: a }
  const q = a.questions.find((x) => x.questionId === questionId)
  if (!q) return { ok: false, problem: "Frage kommt im Anker nicht vor" }
  if (entries.length < q.entries) {
    return { ok: false, problem: `Protokoll hat ${entries.length} Einträge, der Anker bestätigt schon ${q.entries}: Einträge fehlen` }
  }
  const atAnchor = q.entries === 0 ? genesisHash(questionId) : entries[q.entries - 1].entryHash
  if (atAnchor !== q.lastHash) {
    return { ok: false, problem: `An Position ${q.entries} steht ein anderer Eintrag als im Anker` }
  }
  if (q.root !== undefined && merkleRoot(entries.slice(0, q.entries).map((e) => e.entryHash)) !== q.root) {
    return { ok: false, problem: "Merkle-Wurzel passt nicht zum Anker" }
  }
  return { ok: true, anchored: q.entries, addedSince: entries.length - q.entries }
}
