// Timestamps for the daily anchors (OpenTimestamps, https://opentimestamps.org): proves with the Bitcoin
// blockchain that an anchor existed at the latest at a certain time, without trusting Nimbus or GitHub.
//
//   node zeitstempel.ts           check all proofs, stamp anchors without a proof, complete pending proofs
//   node zeitstempel.ts --pruefen only check, no network, nothing is changed
//
// Stamping uses the official client `ots` (requirements.txt, or another path in OTS). Only a salted hash
// leaves this machine. Exit code 1 = an anchor does not fit its proof (or is gone). An unreachable timestamp
// service is only a warning: the anchor itself must be saved anyway, the next run catches up.
//
// The check here compares the anchor with the hash in its proof. The path from there into the Bitcoin block
// is checked by `ots verify`, see README.
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { readdir, readFile, rm } from "node:fs/promises"
import path from "node:path"
import { promisify } from "node:util"

const run = promisify(execFile)
const ANCHORS = "anker"
const OTS = process.env.OTS ?? "ots"
const ANCHOR = /^\d{4}-\d{2}-\d{2}\.json$/
const PROOF = /^\d{4}-\d{2}-\d{2}\.json\.ots$/
/** Bitcoin confirms within hours; longer means a calendar lost the request. */
const PENDING_WARN_DAYS = 7

// File format of a detached proof: magic, version 1, hash type SHA-256 (0x08), 32 bytes hash, then the path.
const HEADER = Buffer.concat([
  Buffer.from([0x00]), Buffer.from("OpenTimestamps"), Buffer.from([0x00, 0x00]), Buffer.from("Proof"), Buffer.from([0x00]),
  Buffer.from("bf89e2e884e89294", "hex"), Buffer.from([0x01, 0x08]),
])
/** Marks a confirmation in a Bitcoin block (otherwise only promises of the calendar servers are in the proof). */
const BITCOIN_TAG = Buffer.from("0588960d73d71901", "hex")

const today = () => new Date().toISOString().slice(0, 10)
// GitHub shows lines starting with ::warning:: on the page of the run.
const warn = (text: string) => console.log(`${process.env.GITHUB_ACTIONS ? "::warning::" : "Hinweis: "}${text}`)

type State = "ok" | "wartet" | "fehlt"

/** Compares an anchor with its proof. Throws if they do not belong together. */
async function check(file: string): Promise<State> {
  const proof = await readFile(path.join(ANCHORS, `${file}.ots`)).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return null
    throw err
  })
  if (!proof) return "fehlt"
  if (proof.length < HEADER.length + 32 || !proof.subarray(0, HEADER.length).equals(HEADER)) throw new Error("Beweisdatei ist beschädigt")
  const stamped = proof.subarray(HEADER.length, HEADER.length + 32)
  const actual = createHash("sha256").update(await readFile(path.join(ANCHORS, file))).digest()
  if (!stamped.equals(actual)) throw new Error("Anker wurde nach dem Zeitstempel verändert")
  return proof.includes(BITCOIN_TAG, HEADER.length + 32) ? "ok" : "wartet"
}

async function ots(...args: string[]): Promise<string | null> {
  try {
    await run(OTS, args, { timeout: 180_000 })
    return null
  } catch (err) {
    const e = err as { code?: unknown; stderr?: string }
    if (e.code === "ENOENT") return `Programm ${OTS} nicht gefunden`
    return e.stderr?.trim().split("\n").at(-1) || "Fehler"
  }
}

async function main(): Promise<number> {
  const onlyCheck = process.argv.includes("--pruefen")
  const names = await readdir(ANCHORS)
  const anchors = names.filter((f) => ANCHOR.test(f)).sort()
  const states = new Map<string, State>()
  let ok = true

  for (const proof of names.filter((f) => PROOF.test(f))) {
    if (!anchors.includes(proof.slice(0, -4))) {
      console.error(`FEHLER: Zu ${proof} fehlt der Anker.`)
      ok = false
    }
  }
  for (const file of anchors) {
    try {
      states.set(file, await check(file))
    } catch (err) {
      console.error(`FEHLER bei ${file}: ${err instanceof Error ? err.message : "Fehler"}`)
      ok = false
    }
  }

  const having = (s: State) => [...states].filter(([, state]) => state === s).map(([file]) => file)
  if (!onlyCheck) {
    const waiting = having("wartet") // stamped by an earlier run; a fresh stamp is never late
    for (const file of waiting) {
      const target = path.join(ANCHORS, `${file}.ots`)
      await ots("upgrade", target) // still pending is no error
      await rm(`${target}.bak`, { force: true })
      states.set(file, await check(file))
    }
    const late = waiting.filter((f) => states.get(f) === "wartet" && Date.parse(today()) - Date.parse(f.slice(0, 10)) > PENDING_WARN_DAYS * 86_400_000)
    if (late.length) warn(`${late.length} Anker älter als ${PENDING_WARN_DAYS} Tage noch ohne Bestätigung aus Bitcoin: ${late.join(", ")}`)
    const missing = having("fehlt")
    if (missing.length) {
      const problem = await ots("stamp", ...missing.map((f) => path.join(ANCHORS, f)))
      if (problem) warn(`Zeitstempel nicht möglich, der nächste Lauf holt es nach: ${problem}`)
      for (const file of missing) states.set(file, await check(file))
    }
  }

  console.log(
    `Zeitstempel: ${having("ok").length} in Bitcoin bestätigt, ${having("wartet").length} warten auf Bestätigung, ${having("fehlt").length} ohne.`,
  )
  return ok ? 0 : 1
}

main()
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : "Fehler")
    process.exit(1)
  })
