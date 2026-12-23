/**
 * Public member log of a group (R2 step A, docs/plan-zeuge.md): every join and every leave, chained like the audit log,
 * without names and without times (rule 1). Replaying it gives exactly the published member list. A question records how
 * long the log was when it opened; recounters check that the question's members come from the log and nowhere else.
 *
 * What it does not show: whether a person stands behind a join. That needs the witness (step B).
 *
 * Shared by server, browser and the public counting tool: relative imports with .ts extension, no Node built-ins.
 */
import { canonicalJson, type Sha256 } from "./format.ts"

export const MEMBER_LOG_VERSION = "ocv-members-v1"

/**
 * join: a new person at the next free position. rejoin: a person already known, with a new device (device change); its
 * place is filled like a join, but it may never be a late joiner of a running question (that would be a second vote).
 * leave: the member at `position` leaves (device change, deletion);
 * its place stays, empty. void: a place that was already empty before the log began (backfill, never later).
 */
export type MemberKind = "join" | "rejoin" | "leave" | "void"

export type MemberEntry = {
  seq: number
  groupId: string
  kind: MemberKind
  position: number
  /** join: the new member; leave: the member that leaves; void: "0". */
  commitment: string
  prevHash: string
  entryHash: string
}

const NUMBER = /^[0-9]{1,80}$/

export const memberGenesisInput = (groupId: string) => `${MEMBER_LOG_VERSION}|genesis|${groupId}`

export function memberEntryInput(e: Omit<MemberEntry, "entryHash">): string {
  const { seq, groupId, kind, position, commitment, prevHash } = e
  return `${MEMBER_LOG_VERSION}|entry|${canonicalJson({ seq, groupId, kind, position, commitment, prevHash })}`
}

export type MemberReplay =
  | { ok: true; leaves: string[]; lastHash: string; entries: number }
  | { ok: false; seq: number; problem: string }

/**
 * Checks chain and rules of a member log and replays it. `upTo` stops after that many entries (state at that moment).
 * Rules: seq counts from 1 without gaps; each entry links to the one before; a join takes exactly the next position and
 * never "0"; a leave names the member that is really there; a void (backfill only) never comes after a leave or rejoin.
 */
export async function replayMembers(sha256: Sha256, groupId: string, entries: MemberEntry[], upTo = entries.length): Promise<MemberReplay> {
  if (!Array.isArray(entries) || !Number.isSafeInteger(upTo) || upTo < 0 || upTo > entries.length) {
    return { ok: false, seq: 0, problem: "Mitgliederprotokoll fehlt oder ist zu kurz" }
  }
  const leaves: string[] = []
  let prev = await sha256(memberGenesisInput(groupId))
  let started = false
  for (let i = 0; i < upTo; i++) {
    const e = entries[i]
    const seq = i + 1
    if (!e || e.seq !== seq) return { ok: false, seq, problem: "Reihenfolge stimmt nicht" }
    if (e.groupId !== groupId) return { ok: false, seq, problem: "Eintrag gehört zu einer anderen Gruppe" }
    if (e.prevHash !== prev) return { ok: false, seq, problem: "Kette unterbrochen" }
    if ((await sha256(memberEntryInput(e))) !== e.entryHash) return { ok: false, seq, problem: "Prüfwert passt nicht zum Eintrag" }
    if (typeof e.commitment !== "string" || !NUMBER.test(e.commitment) || !Number.isSafeInteger(e.position)) {
      return { ok: false, seq, problem: "ungültiger Eintrag" }
    }
    if (e.kind === "join" || e.kind === "rejoin") {
      if (e.position !== leaves.length) return { ok: false, seq, problem: "Beitritt nicht an der nächsten Stelle" }
      if (e.commitment === "0") return { ok: false, seq, problem: "Beitritt ohne Mitglied" }
      leaves.push(e.commitment)
      if (e.kind === "rejoin") started = true
    } else if (e.kind === "leave") {
      if (e.position < 0 || e.position >= leaves.length) return { ok: false, seq, problem: "Austritt an einer unbekannten Stelle" }
      if (leaves[e.position] !== e.commitment || e.commitment === "0") return { ok: false, seq, problem: "Austritt eines anderen Mitglieds" }
      leaves[e.position] = "0"
      started = true
    } else if (e.kind === "void") {
      if (started) return { ok: false, seq, problem: "leerer Platz nachträglich eingefügt" }
      if (e.position !== leaves.length || e.commitment !== "0") return { ok: false, seq, problem: "ungültiger leerer Platz" }
      leaves.push("0")
    } else {
      return { ok: false, seq, problem: "unbekannte Art des Eintrags" }
    }
    prev = e.entryHash
  }
  return { ok: true, leaves, lastHash: prev, entries: upTo }
}

/**
 * Do the members of a question come from the log? The first `prefixSize` members must equal the log's state after
 * `memberSeq` entries (the moment the question opened); every later member must be a join (a new person, never a
 * rejoin) after that moment, in order.
 */
export async function questionMembersProblem(
  sha256: Sha256,
  groupId: string,
  info: { prefixSize: number; memberSeq: number },
  leaves: string[],
  log: MemberEntry[] | undefined,
): Promise<string | null> {
  if (!log) return "Mitgliederprotokoll fehlt"
  const at = await replayMembers(sha256, groupId, log, info.memberSeq)
  if (!at.ok) return `Mitgliederprotokoll, Eintrag ${at.seq}: ${at.problem}`
  const full = await replayMembers(sha256, groupId, log)
  if (!full.ok) return `Mitgliederprotokoll, Eintrag ${full.seq}: ${full.problem}`
  if (at.leaves.length !== info.prefixSize) return "Zahl der Mitglieder bei Eröffnung passt nicht zum Mitgliederprotokoll"
  for (let i = 0; i < info.prefixSize; i++) {
    if (leaves[i] !== at.leaves[i]) return `Mitglied an Stelle ${i} stand bei Eröffnung so nicht im Mitgliederprotokoll`
  }
  let j = info.memberSeq
  for (let i = info.prefixSize; i < leaves.length; i++) {
    while (j < log.length && !(log[j].kind === "join" && log[j].commitment === leaves[i])) j++
    if (j >= log.length) return `Nachzügler an Stelle ${i} ist im Mitgliederprotokoll nicht nach der Eröffnung beigetreten`
    j++
  }
  return null
}
