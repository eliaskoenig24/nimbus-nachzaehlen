/**
 * Client code manifest (startplan S4): the checksum of every file a browser can load from Nimbus. With a fixed build ID
 * the build is reproducible, so anyone can rebuild a published commit and compare. The daily job in the recount
 * repository downloads every listed file from nimbus.vote and checks it against this list.
 * Plain TypeScript without dependencies: it is copied into the recount kit and runs there with plain Node.
 */
export const CLIENT_MANIFEST_FORMAT = "ocv-client-v1"
export const BUILD_ID = /^[a-z0-9][a-z0-9.-]{0,63}$/

export type ClientFile = { path: string; sha256: string }
export type ClientManifest = { format: string; buildId: string; files: ClientFile[]; manifestHash: string }

type Hash = (data: string | Uint8Array) => string | Promise<string>

const manifestInput = (buildId: string, files: ClientFile[]) =>
  `${CLIENT_MANIFEST_FORMAT}|${buildId}|${files.map((f) => `${f.path} ${f.sha256}`).join("\n")}`

/** Builds the manifest; `files` are served paths ("/_next/static/...", "/semaphore/...") with their bytes. */
export async function buildClientManifest(
  sha256: Hash,
  buildId: string,
  files: { path: string; bytes: Uint8Array }[],
): Promise<ClientManifest> {
  if (!BUILD_ID.test(buildId)) throw new Error("invalid build id")
  const list: ClientFile[] = []
  for (const f of files) {
    if (!f.path.startsWith("/")) throw new Error("path must start with /")
    list.push({ path: f.path, sha256: await sha256(f.bytes) })
  }
  list.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return { format: CLIENT_MANIFEST_FORMAT, buildId, files: list, manifestHash: await sha256(manifestInput(buildId, list)) }
}

/** Checks the shape and the manifest's own hash; returns a problem or null. */
export async function manifestProblem(sha256: Hash, m: unknown): Promise<string | null> {
  const x = m as Partial<ClientManifest> | null
  if (!x || x.format !== CLIENT_MANIFEST_FORMAT) return "unbekanntes Format"
  if (typeof x.buildId !== "string" || !BUILD_ID.test(x.buildId)) return "ungültige Build-Kennung"
  if (!Array.isArray(x.files) || x.files.some((f) => typeof f?.path !== "string" || !f.path.startsWith("/") || f.path.includes("..") || !/^[0-9a-f]{64}$/.test(f?.sha256 ?? ""))) {
    return "ungültige Dateiliste"
  }
  if (x.manifestHash !== (await sha256(manifestInput(x.buildId, x.files)))) return "Prüfwert der Liste passt nicht"
  return null
}

/** Differences between two manifests (expected from an own rebuild, served by the site). */
export function compareManifests(expected: ClientManifest, served: ClientManifest): string[] {
  const problems: string[] = []
  if (expected.buildId !== served.buildId) problems.push(`andere Build-Kennung: ${served.buildId} statt ${expected.buildId}`)
  const want = new Map(expected.files.map((f) => [f.path, f.sha256]))
  const got = new Map(served.files.map((f) => [f.path, f.sha256]))
  for (const [p, h] of got) {
    if (!want.has(p)) problems.push(`zusätzliche Datei: ${p}`)
    else if (want.get(p) !== h) problems.push(`andere Datei: ${p}`)
  }
  for (const p of want.keys()) if (!got.has(p)) problems.push(`fehlende Datei: ${p}`)
  return problems
}

/** Script and style paths a page loads from Nimbus itself; every one of them must be in the manifest. */
export function referencedAssets(html: string): string[] {
  const found = new Set<string>()
  for (const m of html.matchAll(/(?:src|href)="(\/_next\/static\/[^"?#]+)/g)) found.add(m[1])
  return [...found].sort()
}
