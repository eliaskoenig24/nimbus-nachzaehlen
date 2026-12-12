/**
 * Everything a person marks on one ballot in one number (migrations 010, 014).
 *
 * Importance and the statements („Siehst du das auch so?“, E38) are part of the anonymous vote itself, so
 * they are exactly as checkable as the answer, and a person can answer each statement only once (one
 * nullifier per question):
 *   base   = choice + options × (importance − 1)              (importance only with a scale)
 *   answer = base + options × scale × Σ mark[k] × 3^k           (mark: 0 = not answered, 1 = Ja, 2 = Nein)
 * Questions without importance and without statements keep answer = choice.
 *
 * No imports: runs with plain Node (counting tool), in the browser and on the server.
 */

type Shape = { options: string[]; importanceScale?: number; statements?: string[] }

/** A statement on the ballot: not answered, Ja or Nein. */
export type Mark = 0 | 1 | 2
export const MARK_YES = 1
export const MARK_NO = 2

/** At most this many statements on one ballot (E38). */
export const MAX_STATEMENTS = 3

const baseValues = (q: Shape) => q.options.length * (q.importanceScale ?? 1)
const statementCount = (q: Shape) => q.statements?.length ?? 0

/** Number of valid answer values for a question. */
export function answerValues(q: Shape): number {
  return baseValues(q) * 3 ** statementCount(q)
}

/**
 * Null if choice, importance or a mark is out of range. Importance is required exactly when the question
 * has a scale; marks may be left out (= none answered), otherwise one per statement.
 */
export function encodeAnswer(q: Shape, choice: number, importance: number | null, marks: number[] = []): number | null {
  if (!Number.isInteger(choice) || choice < 0 || choice >= q.options.length) return null
  let base: number
  if (q.importanceScale === undefined) {
    if (importance !== null) return null
    base = choice
  } else {
    if (importance === null || !Number.isInteger(importance) || importance < 1 || importance > q.importanceScale) return null
    base = choice + q.options.length * (importance - 1)
  }
  const n = statementCount(q)
  if (marks.length !== 0 && marks.length !== n) return null
  let packed = 0
  for (let k = marks.length - 1; k >= 0; k--) {
    const m = marks[k]
    if (m !== 0 && m !== 1 && m !== 2) return null
    packed = packed * 3 + m
  }
  return base + baseValues(q) * packed
}

/**
 * Assumes a valid answer (0 ≤ answer < answerValues). importance is null for questions without a scale;
 * marks has one entry per statement (empty without statements).
 */
export function decodeAnswer(q: Shape, answer: number): { choice: number; importance: number | null; marks: Mark[] } {
  const values = baseValues(q)
  const base = answer % values
  let rest = Math.floor(answer / values)
  const marks: Mark[] = []
  for (let k = 0; k < statementCount(q); k++) {
    marks.push((rest % 3) as Mark)
    rest = Math.floor(rest / 3)
  }
  if (q.importanceScale === undefined) return { choice: base, importance: null, marks }
  return { choice: base % q.options.length, importance: Math.floor(base / q.options.length) + 1, marks }
}
