// Daily run (GitHub Action, or by hand): saves the current anchor and every audit log of
// Nimbus in this repository and recounts each log against the last earlier anchor.
//
//   node taeglich.ts                       (site: https://nimbus.vote)
//   NIMBUS_URL=https://… node taeglich.ts  (another instance)
//
// Exit code 0 = everything checks out. Anything else: a log is broken, shorter than an earlier
// anchor confirmed, or the site could not be reached. Git history keeps every earlier state.
import { execFile } from "node:child_process"
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { promisify } from "node:util"
import { checkMemberLogAgainstAnchor } from "./lib/anchor.ts"
import { sha256 } from "./lib/chain.ts"
import { replayMembers, type MemberEntry } from "./lib/members.ts"
import { checkpointOrigin, openCheckpoint } from "./lib/checkpoint.ts"
import { BUNDLE_SIZE, bundleRoots, merkleRoot, rootFromBundles } from "./lib/merkle.ts"
import { compareManifests, manifestProblem, referencedAssets, type ClientManifest } from "./lib/manifest.ts"
import { createHash } from "node:crypto"

const run = promisify(execFile)
const SITE = (process.env.NIMBUS_URL ?? "https://nimbus.vote").replace(/\/+$/, "")
const QUESTION_ID = /^[a-z0-9-]{1,63}$/
const ANCHORS = "anker"
const LOGS = "protokolle"
const MEMBERS = "mitglieder"
/** The log in bundles of 256 (startplan T5): stapel/<Frage>/<Nummer>.json. A full bundle is never loaded twice. */
const BUNDLES = "stapel"
/** Signed states (checkpoints) of every day, per question: staende/<Frage>/<Größe>.txt (startplan T4). */
const STATES = "staende"
/** Public verifier key of Nimbus (npm run checkpoint-key); without it checkpoints are not checked yet. */
const KEY_FILE = "schluessel.txt"
/** Code lists from an own rebuild of a published commit (startplan S4), named <Build-Kennung>.json. */
const EXPECTED = "erwartet"
const GROUP_ID = /^[a-z0-9-]{1,63}$/

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Abruf fehlgeschlagen (${res.status}): ${url}`)
  return res.json()
}

type Anchor = { format: string; questions: { questionId: string }[]; groups?: { groupId: string }[] }

/** Latest anchor file before `today` that `matches`. */
async function previousAnchor(today: string, matches: (a: Anchor) => boolean): Promise<string | null> {
  const files = (await readdir(ANCHORS)).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f) && f < `${today}.json`)
  for (const file of files.sort().reverse()) {
    const a = JSON.parse(await readFile(path.join(ANCHORS, file), "utf8")) as Anchor
    if (matches(a)) return path.join(ANCHORS, file)
  }
  return null
}

const previousAnchorFor = (questionId: string, today: string) =>
  previousAnchor(today, (a) => a.questions?.some((q) => q.questionId === questionId) ?? false)

/** Member log of a group (R2): chain and rules, and nothing removed since an earlier anchor. */
async function checkGroup(groupId: string, today: string): Promise<boolean> {
  const log = (await getJson(`${SITE}/api/groups/${groupId}/log`)) as { entries?: MemberEntry[] }
  const entries = Array.isArray(log?.entries) ? log.entries : []
  await writeFile(path.join(MEMBERS, `${groupId}.json`), `${JSON.stringify(log, null, 2)}\n`)
  const replay = await replayMembers(sha256, groupId, entries)
  if (!replay.ok) {
    console.error(`FEHLER im Mitgliederprotokoll ${groupId}, Eintrag ${replay.seq}: ${replay.problem}`)
    return false
  }
  const previous = await previousAnchor(today, (a) => a.groups?.some((g) => g.groupId === groupId) ?? false)
  if (previous) {
    const check = checkMemberLogAgainstAnchor(JSON.parse(await readFile(previous, "utf8")), groupId, entries)
    if (!check.ok) {
      console.error(`FEHLER im Mitgliederprotokoll ${groupId}: ${check.problem}`)
      return false
    }
  }
  console.log(`Mitgliederprotokoll ${groupId}: ${entries.length} Einträge, in Ordnung.`)
  return true
}

async function main(): Promise<number> {
  await mkdir(ANCHORS, { recursive: true })
  await mkdir(LOGS, { recursive: true })
  await mkdir(MEMBERS, { recursive: true })
  const today = new Date().toISOString().slice(0, 10)

  const anchor = (await getJson(`${SITE}/api/anchor`)) as Anchor
  if (!["ocv-anchor-v1", "ocv-anchor-v2"].includes(anchor?.format) || !Array.isArray(anchor.questions)) {
    console.error("Anker hat ein unbekanntes Format.")
    return 1
  }
  // A timestamped anchor (zeitstempel.ts) stays as it is: a second run on the same day must not break its proof.
  const stamped = await readFile(path.join(ANCHORS, `${today}.json.ots`)).then(() => true, () => false)
  if (!stamped) await writeFile(path.join(ANCHORS, `${today}.json`), `${JSON.stringify(anchor, null, 2)}\n`)
  console.log(`Anker ${today}: ${anchor.questions.length} Fragen${stamped ? " (heute schon gespeichert und gestempelt)" : ""}.`)

  let ok = true
  for (const { questionId } of anchor.questions) {
    if (!QUESTION_ID.test(questionId)) {
      console.error(`Ungültige Fragen-ID im Anker: ${JSON.stringify(questionId)}`)
      ok = false
      continue
    }
    const file = path.join(LOGS, `${questionId}.json`)
    let log: unknown
    try {
      log = await logByBundles(questionId)
    } catch (err) {
      console.error(`FEHLER in den Stapeln von ${questionId}: ${err instanceof Error ? err.message : "Fehler"}`)
      ok = false
      continue
    }
    await writeFile(file, `${JSON.stringify(log, null, 2)}\n`)
    const previous = await previousAnchorFor(questionId, today)
    const args = ["count.ts", file, ...(previous ? ["--anchor", previous] : [])]
    try {
      const { stdout } = await run(process.execPath, args)
      console.log(stdout)
    } catch (err) {
      ok = false
      console.log((err as { stdout?: string }).stdout ?? "")
      console.error(`FEHLER bei ${questionId}`)
    }
    if (!(await checkStates(questionId, file).catch((err: unknown) => {
      console.error(`FEHLER beim Stand von ${questionId}: ${err instanceof Error ? err.message : "Fehler"}`)
      return false
    }))) ok = false
  }
  for (const { groupId } of anchor.groups ?? []) {
    if (!GROUP_ID.test(groupId)) {
      console.error(`Ungültige Gruppen-ID im Anker: ${JSON.stringify(groupId)}`)
      ok = false
      continue
    }
    if (!(await checkGroup(groupId, today).catch(() => false))) ok = false
  }
  if (!(await checkCode().catch((err: unknown) => {
    console.error(`FEHLER beim Prüfen des Codes: ${err instanceof Error ? err.message : "Fehler"}`)
    return false
  }))) ok = false
  return ok ? 0 : 1
}

type Entry = { seq: number; questionId: string; prevHash: string; entryHash: string }
type BundleIndex = { questionId: string; bundleSize: number; size: number; lastHash: string; root: string; roots: string[] }

/**
 * Loads the log bundle by bundle (startplan T5): only new bundles and the last, still growing one. A full bundle saved
 * on an earlier day must still have the same root; if Nimbus changed an old vote, this fails here at once. Every
 * bundle is checked against the overview, the overview against its root. Servers without bundles: the whole log.
 */
async function logByBundles(questionId: string): Promise<unknown> {
  const base = `${SITE}/api/questions/${questionId}/ledger`
  const res = await fetch(`${base}/bundles`)
  if (res.status === 404) return getJson(base)
  if (!res.ok) throw new Error(`Übersicht nicht abrufbar (${res.status})`)
  const index = (await res.json()) as BundleIndex
  if (index.questionId !== questionId || index.bundleSize !== BUNDLE_SIZE) throw new Error("Übersicht gehört nicht zu dieser Frage")
  if (!Number.isSafeInteger(index.size) || index.roots.length !== Math.ceil(index.size / BUNDLE_SIZE)) throw new Error("Übersicht unstimmig")
  if (rootFromBundles(index.roots) !== index.root) throw new Error("Übersicht passt nicht zu ihrer Wurzel")
  const dir = path.join(BUNDLES, questionId)
  await mkdir(dir, { recursive: true })
  const saved = new Set((await readdir(dir)).filter((f) => /^\d+\.json$/.test(f)).map((f) => Number(f.slice(0, -5))))
  for (const n of saved) if (n >= index.roots.length) throw new Error(`Stapel ${n} war schon gespeichert und fehlt jetzt`)
  const entries: Entry[] = []
  let loaded = 0
  for (let n = 0; n < index.roots.length; n++) {
    const file = path.join(dir, `${n}.json`)
    let bundle: Entry[] | null = null
    if (saved.has(n)) {
      const old = (JSON.parse(await readFile(file, "utf8")) as { entries: Entry[] }).entries
      if (old.length === BUNDLE_SIZE) {
        if (merkleRoot(old.map((e) => e.entryHash)) !== index.roots[n]) throw new Error(`Stapel ${n} hat sich seit dem Speichern verändert`)
        bundle = old
      }
    }
    if (!bundle) {
      bundle = ((await getJson(`${base}/bundles/${n}`)) as { entries: Entry[] }).entries
      loaded++
      if (merkleRoot(bundle.map((e) => e.entryHash)) !== index.roots[n]) throw new Error(`Stapel ${n} passt nicht zur Übersicht`)
      if (bundle.some((e, i) => e.seq !== n * BUNDLE_SIZE + i + 1 || e.questionId !== questionId)) throw new Error(`Stapel ${n} in falscher Reihenfolge`)
      await writeFile(file, `${JSON.stringify({ format: "ocv-bundle-v1", questionId, bundle: n, entries: bundle })}\n`)
    }
    entries.push(...bundle)
  }
  if (bundleRoots(entries.map((e) => e.entryHash)).join() !== index.roots.join() || (entries.at(-1)?.entryHash ?? index.lastHash) !== index.lastHash) {
    throw new Error("Stapel ergeben nicht die Übersicht")
  }
  console.log(`Stapel ${questionId}: ${index.roots.length} insgesamt, ${loaded} neu geladen, alle passen zur Wurzel.`)
  // Question, members and roots without the entries; counting then checks chain and every proof as before.
  const head = (await getJson(`${base}?eintraege=nein`)) as Record<string, unknown>
  return { ...head, entries }
}

/**
 * Signed states (startplan T4): today's checkpoint must carry Nimbus' signature and fit the log, and every checkpoint
 * saved on earlier days must still fit it. Otherwise Nimbus showed different logs at different times.
 */
async function checkStates(questionId: string, ledgerFile: string): Promise<boolean> {
  const vkey = await readFile(KEY_FILE, "utf8").then((t) => t.trim(), () => "")
  if (!vkey) {
    console.log(`Stand ${questionId}: nicht geprüft (keine Datei ${KEY_FILE}).`)
    return true
  }
  const hashes = ((JSON.parse(await readFile(ledgerFile, "utf8")) as { entries: { entryHash: string }[] }).entries ?? []).map((e) => e.entryHash)
  const dir = path.join(STATES, questionId)
  await mkdir(dir, { recursive: true })
  const res = await fetch(`${SITE}/api/questions/${questionId}/ledger/checkpoint`)
  const note = res.ok ? await res.text() : ""
  const today = openCheckpoint(note, vkey)
  if (!today.ok) {
    console.error(`FEHLER im Stand ${questionId}: ${today.problem}`)
    return false
  }
  if (today.origin !== checkpointOrigin(questionId)) {
    console.error(`FEHLER im Stand ${questionId}: gehört zu ${today.origin}`)
    return false
  }
  await writeFile(path.join(dir, `${today.size}.txt`), note)
  const problems: string[] = []
  for (const f of (await readdir(dir)).filter((x) => /^\d+\.txt$/.test(x))) {
    const saved = openCheckpoint(await readFile(path.join(dir, f), "utf8"), vkey)
    if (!saved.ok) problems.push(`gespeicherter Stand ${f}: ${saved.problem}`)
    else if (saved.size > hashes.length) problems.push(`Stand mit ${saved.size} Einträgen, das Protokoll hat nur ${hashes.length}`)
    else if (merkleRoot(hashes.slice(0, saved.size)) !== saved.root) problems.push(`Stand mit ${saved.size} Einträgen passt nicht zum heutigen Protokoll`)
  }
  for (const p of problems) console.error(`FEHLER im Stand ${questionId}: ${p}`)
  if (problems.length === 0) console.log(`Stand ${questionId}: unterschrieben, ${today.size} Einträge, alle früheren Stände passen.`)
  return problems.length === 0
}

const bytesHash = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex")

/**
 * Served code (startplan S4): every file in the code list is downloaded and hashed, the start page loads nothing
 * outside the list, and, once someone rebuilt the commit, the list equals that rebuild.
 * Limit: code sent only to single people on other days stays invisible to this check.
 */
async function checkCode(): Promise<boolean> {
  const manifest = (await getJson(`${SITE}/api/build`)) as ClientManifest
  const problem = await manifestProblem(bytesHash, manifest)
  if (problem) {
    console.error(`FEHLER in der Code-Liste: ${problem}`)
    return false
  }
  const problems: string[] = []
  for (const f of manifest.files) {
    const res = await fetch(new URL(f.path, SITE))
    if (!res.ok) problems.push(`nicht abrufbar: ${f.path}`)
    else if (bytesHash(new Uint8Array(await res.arrayBuffer())) !== f.sha256) problems.push(`andere Datei ausgeliefert: ${f.path}`)
  }
  const listed = new Set(manifest.files.map((f) => f.path))
  const page = await fetch(SITE)
  for (const asset of referencedAssets(await page.text())) if (!listed.has(asset)) problems.push(`Startseite lädt Datei außerhalb der Liste: ${asset}`)
  const expectedFile = path.join(EXPECTED, `${manifest.buildId}.json`)
  const expected = await readFile(expectedFile, "utf8").then((t) => JSON.parse(t) as ClientManifest, () => null)
  if (expected) problems.push(...compareManifests(expected, manifest))
  for (const p of problems) console.error(`FEHLER im Code: ${p}`)
  if (problems.length) return false
  console.log(
    `Code ${manifest.buildId}: ${manifest.files.length} Dateien wie gelistet ausgeliefert` +
      (expected ? ", gleich wie der eigene Nachbau." : `. Noch nicht nachgebaut (keine Datei ${expectedFile}).`),
  )
  return true
}

main()
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : "Fehler")
    process.exit(1)
  })
