/**
 * Validity rules for votes and the public count (spec §4, §5).
 *
 * Used by the server when accepting a vote, by the public counting tool AND by the result page
 * in the browser, so all apply exactly the same rules. Runs with plain Node (type stripping) and
 * in the browser: relative imports with .ts extension, no path aliases, no node:crypto (the
 * SHA-256 function is passed in).
 */
import { Group, verifyProof } from "@semaphore-protocol/core"
import {
  questionScopeWith,
  verifyChainWith,
  type ChainCheck,
  type LedgerEntry,
  type Sha256,
  type VoteProof,
} from "./format.ts"
import { answerValues, decodeAnswer, MARK_NO, MARK_YES, MAX_STATEMENTS } from "./answer.ts"
import { questionMembersProblem, type MemberEntry } from "./members.ts"
import { emptyFrontier, frontierRoot, pushLeaf } from "./tree.ts"

/** What is published about a question; everything needed to check and count it. */
export type PublishedQuestion = {
  questionId: string
  text: string
  options: string[]
  scope: string
  /**
   * Who may vote, per group (spec §4.1, S3): the members admitted to this question in order of
   * admission. sizes[0] = members at opening; every later size marks a brand-new person who
   * registered while the question ran. roots[i] is the root of the first sizes[i] leaves.
   * The list only grows; a device change never adds the new device to a running question.
   * Only questions opened before E54; newer ones have `trees` instead.
   */
  eligible?: Record<string, EligibleGroup>
  /**
   * Questions opened after E54 (tree in blocks): per group the members at opening (prefixSize) and now
   * (size). Same rule as `eligible`. Members and roots are published separately (TreeData).
   */
  trees?: Record<string, { prefixSize: number; size: number; memberSeq?: number }>
  /** „Wie wichtig ist dir das?“ 1 to this number, inside the answer (./answer.ts). Absent = no importance. */
  importanceScale?: number
  /** „Siehst du das auch so?“ (E38): up to three statements, each Ja/Nein inside the answer. Absent = none. */
  statements?: string[]
}

export type EligibleGroup = { leaves: string[]; sizes: number[]; roots: string[] }

/** Published members and roots of one group of a question with a tree in blocks (ledger file v3). */
export type TreeData = {
  leaves: string[]
  roots: { size: number; root: string }[]
  /** Public member log of the group (R2): the question's members must come from it. */
  members?: MemberEntry[]
}

/**
 * Late joiners come into a running question in rounds of this many (E56): the new person and at least 20 others.
 * A vote of a late joiner can then only be traced to one of 21 new people, never to the single one who just registered.
 */
export const ADMISSION_ROUND = 21

/**
 * Recomputes every root of a tree in blocks from its members: the first at prefixSize, then one after each full
 * admission round (E56). A smaller round would make late voters traceable, so it is reported.
 * Returns a problem text, or null if everything matches.
 */
export function treeProblem(info: { prefixSize: number; size: number }, data: TreeData | undefined): string | null {
  if (!data || !Array.isArray(data.leaves) || !Array.isArray(data.roots)) return "Mitglieder oder Wurzeln fehlen"
  const { prefixSize, size } = info
  if (!Number.isSafeInteger(prefixSize) || !Number.isSafeInteger(size) || prefixSize < 0 || size < prefixSize) return "ungültige Größen"
  if (data.leaves.length !== size) return "Anzahl der Mitglieder passt nicht"
  if ((size - prefixSize) % ADMISSION_ROUND !== 0) return `Aufnahmerunde kleiner als ${ADMISSION_ROUND}: Nachzügler wären erkennbar`
  if (data.roots.length !== (size - prefixSize) / ADMISSION_ROUND + 1) return "Anzahl der Wurzeln passt nicht"
  if (data.leaves.some((l) => typeof l !== "string" || !NUMBER.test(l))) return "ungültiges Mitglied in der Liste"
  let f = emptyFrontier()
  for (let i = 0; i <= size; i++) {
    // Late joiners are brand-new people: never a "0".
    if (i > prefixSize && data.leaves[i - 1] === "0") return "leerer Platz unter den Nachzüglern"
    if (i >= prefixSize && (i - prefixSize) % ADMISSION_ROUND === 0) {
      const r = data.roots[(i - prefixSize) / ADMISSION_ROUND]
      if (r?.size !== i) return "Größen der Wurzeln passen nicht"
      if (r.root !== frontierRoot(f)) return `Wurzel bei ${i} Mitgliedern passt nicht`
    }
    if (i < size) f = pushLeaf(f, i, data.leaves[i]).frontier
  }
  return null
}

/**
 * Recomputes every root of an eligibility list from its leaves. Returns a problem text, or null if
 * sizes and roots are consistent. Incremental: each leaf is hashed into the tree once.
 */
/** Appends a leaf; "0" (a member removed before opening) is placed like any other value. */
function addLeaf(group: Group, leaf: string): void {
  if (leaf === "0") {
    // Group refuses 0 directly; inserting and removing gives exactly the tree with a 0 leaf.
    group.addMember(1n)
    group.removeMember(group.size - 1)
  } else {
    group.addMember(BigInt(leaf))
  }
}

export function eligibleProblem(e: EligibleGroup): string | null {
  if (!Array.isArray(e?.leaves) || !Array.isArray(e.sizes) || !Array.isArray(e.roots)) return "unvollständig"
  if (e.sizes.length === 0 || e.sizes.length !== e.roots.length) return "Größen und Wurzeln passen nicht zusammen"
  for (let i = 0; i < e.sizes.length; i++) {
    const size = e.sizes[i]
    if (!Number.isInteger(size) || size < 0 || (i > 0 && size <= e.sizes[i - 1])) return "Größen wachsen nicht"
  }
  if (e.sizes.at(-1) !== e.leaves.length) return "letzte Größe passt nicht zu den Mitgliedern"
  if (e.leaves.some((l) => typeof l !== "string" || !NUMBER.test(l))) return "ungültiges Mitglied in der Liste"
  if (e.roots.some((r) => typeof r !== "string" || !NUMBER.test(r))) return "ungültige Wurzel in der Liste"
  const group = new Group()
  let next = 0
  for (let i = 0; i < e.sizes.length; i++) {
    while (group.size < e.sizes[i]) addLeaf(group, e.leaves[next++])
    const root = group.size === 0 ? "0" : group.root.toString()
    if (root !== e.roots[i]) return `Wurzel ${i + 1} passt nicht zu den ersten ${e.sizes[i]} Mitgliedern`
  }
  return null
}

export type VoteCheck =
  | { ok: true; groupId: string; answer: number; nullifier: string }
  | { ok: false; reason: VoteRejection }

export type VoteRejection =
  | "malformed_proof"
  | "wrong_question"
  | "unknown_root"
  | "invalid_answer"
  | "invalid_proof"

const NUMBER = /^(0|[1-9][0-9]{0,77})$/

/** Shape check only; does not trust any value yet. */
export function parseProof(value: unknown): VoteProof | null {
  if (typeof value !== "object" || value === null) return null
  const p = value as Record<string, unknown>
  const strings = ["merkleTreeRoot", "message", "nullifier", "scope"] as const
  if (strings.some((k) => typeof p[k] !== "string" || !NUMBER.test(p[k] as string))) return null
  if (typeof p.merkleTreeDepth !== "number" || !Number.isInteger(p.merkleTreeDepth)) return null
  if (p.merkleTreeDepth < 1 || p.merkleTreeDepth > 32) return null
  if (!Array.isArray(p.points) || p.points.length !== 8) return null
  if (p.points.some((x) => typeof x !== "string" || !NUMBER.test(x))) return null
  return {
    merkleTreeDepth: p.merkleTreeDepth,
    merkleTreeRoot: p.merkleTreeRoot as string,
    message: p.message as string,
    nullifier: p.nullifier as string,
    scope: p.scope as string,
    points: p.points as string[],
  }
}

/**
 * Every rule except the (expensive) zero-knowledge check. For a question with a tree in blocks, the caller
 * looks the root up (server: database, recount: published roots) and passes its group, or null.
 */
export function checkVoteRules(q: PublishedQuestion, proof: VoteProof, rootGroup?: string | null): VoteCheck {
  // The proof must be made for exactly this question; a proof for another question has
  // another scope, and therefore also another nullifier.
  if (proof.scope !== q.scope) return { ok: false, reason: "wrong_question" }
  // The root must be one published for this question (S3): members at opening, or a brand-new
  // person admitted later. A device added by a device change never gets a root here.
  const eligible = q.eligible
  const groupId =
    proof.merkleTreeRoot === "0"
      ? undefined
      : eligible
        ? Object.keys(eligible).find((g) => eligible[g].roots.includes(proof.merkleTreeRoot))
        : (rootGroup ?? undefined)
  if (!groupId) return { ok: false, reason: "unknown_root" }
  const answer = Number(proof.message)
  if (!Number.isSafeInteger(answer) || answer < 0 || answer >= answerValues(q)) {
    return { ok: false, reason: "invalid_answer" }
  }
  return { ok: true, groupId, answer, nullifier: proof.nullifier }
}

/** All rules including the zero-knowledge proof. */
export async function checkVote(
  q: PublishedQuestion,
  proofValue: unknown,
  rootGroup?: (root: string) => string | null | Promise<string | null>,
): Promise<VoteCheck> {
  const proof = parseProof(proofValue)
  if (!proof) return { ok: false, reason: "malformed_proof" }
  const rules = checkVoteRules(q, proof, rootGroup ? await rootGroup(proof.merkleTreeRoot) : null)
  if (!rules.ok) return rules
  let valid = false
  try {
    valid = await verifyProof(proof as never)
  } catch {
    valid = false
  }
  return valid ? rules : { ok: false, reason: "invalid_proof" }
}

export type Tally = {
  /** Problems with the published question itself (scope or roots do not match). */
  questionProblems: string[]
  chain: ChainCheck
  entries: number
  /** Entries that should never have been accepted. Any entry here is a serious finding. */
  invalid: { seq: number; reason: string }[]
  /** Distinct voting IDs (nullifiers) with a valid vote = number of people who voted. */
  voters: number
  /** Counted votes per option; only the last vote per nullifier counts (re-voting, spec §4.4). */
  totals: number[]
  /** Sum of the importance given, per option (null for questions without importance). */
  importanceSums: number[] | null
  /** Per statement how many said Ja and Nein (null for questions without statements). Not answered = neither. */
  statementTotals: { yes: number; no: number }[] | null
}

/**
 * Recounts a question from its published data. Anyone can run this (scripts/count.ts).
 * If the chain is broken, nothing is counted.
 */
export async function tally(
  q: PublishedQuestion,
  entries: LedgerEntry[],
  sha256: Sha256,
  trees?: Record<string, TreeData>,
): Promise<Tally> {
  const questionProblems: string[] = []
  if ((await questionScopeWith(sha256, q.questionId)) !== q.scope) questionProblems.push("Scope passt nicht zur Fragen-ID")
  const scale = q.importanceScale
  if (scale !== undefined && (!Number.isInteger(scale) || scale < 2 || scale > 10)) {
    questionProblems.push("Ungültige Skala für die Wichtigkeit")
  }
  const st = q.statements
  if (st !== undefined && (!Array.isArray(st) || st.length < 1 || st.length > MAX_STATEMENTS ||
      st.some((x) => typeof x !== "string" || x.trim() === ""))) {
    questionProblems.push(`Ungültige Sätze (1 bis ${MAX_STATEMENTS} nicht leere Sätze)`)
  }
  const byRoot = new Map<string, string>()
  if (q.eligible) {
    for (const [groupId, e] of Object.entries(q.eligible)) {
      const problem = eligibleProblem(e)
      if (problem) questionProblems.push(`Gruppe ${groupId}: ${problem}`)
    }
  } else if (q.trees) {
    for (const [groupId, info] of Object.entries(q.trees)) {
      const data = trees?.[groupId]
      const problem =
        treeProblem(info, data) ??
        (typeof info.memberSeq !== "number"
          ? "Stand des Mitgliederprotokolls bei Eröffnung fehlt"
          : await questionMembersProblem(sha256, groupId, { prefixSize: info.prefixSize, memberSeq: info.memberSeq }, data!.leaves, data!.members))
      if (problem) questionProblems.push(`Gruppe ${groupId}: ${problem}`)
      else for (const r of trees![groupId].roots) if (r.root !== "0" && !byRoot.has(r.root)) byRoot.set(r.root, groupId)
    }
  } else questionProblems.push("Wer abstimmen darf, ist nicht veröffentlicht")

  const chain = await verifyChainWith(sha256, q.questionId, entries)
  const result: Tally = {
    questionProblems,
    chain,
    entries: entries.length,
    invalid: [],
    voters: 0,
    totals: q.options.map(() => 0),
    importanceSums: q.importanceScale === undefined ? null : q.options.map(() => 0),
    statementTotals: q.statements === undefined ? null : q.statements.map(() => ({ yes: 0, no: 0 })),
  }
  if (!chain.ok || questionProblems.length > 0) return result

  const lastByNullifier = new Map<string, number>()
  for (const e of entries) {
    const check = await checkVote(q, e.proof, (root) => byRoot.get(root) ?? null)
    if (!check.ok) {
      result.invalid.push({ seq: e.seq, reason: check.reason })
      continue
    }
    // The stored fields must say the same as the proof.
    if (check.answer !== e.answer || check.nullifier !== e.nullifier || check.groupId !== e.groupId ||
        e.proof.merkleTreeRoot !== e.merkleRoot) {
      result.invalid.push({ seq: e.seq, reason: "Eintrag widerspricht seinem Nachweis" })
      continue
    }
    lastByNullifier.set(check.nullifier, check.answer)
  }
  result.voters = lastByNullifier.size
  for (const answer of lastByNullifier.values()) {
    const { choice, importance, marks } = decodeAnswer(q, answer)
    result.totals[choice]++
    if (result.importanceSums && importance !== null) result.importanceSums[choice] += importance
    marks.forEach((m, k) => {
      if (m === MARK_YES) result.statementTotals![k].yes++
      else if (m === MARK_NO) result.statementTotals![k].no++
    })
  }
  return result
}
