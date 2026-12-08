import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { PROJECT_SCHEMA_VERSION } from './constants.js'
import { StellarError } from './errors.js'

export async function findProjectRoot(start = process.cwd()) {
  let current = path.resolve(start)
  while (true) {
    try {
      await fs.access(path.join(current, '.stellar', 'project.json'))
      return current
    } catch {}
    const parent = path.dirname(current)
    if (parent === current) return null
    current = parent
  }
}

function invalidMetadata(root, reason) {
  return new StellarError(`Invalid .stellar/project.json in ${root}: ${reason}. Fix or delete it, then run 'stellar init'.`, 'PROJECT_METADATA_INVALID', 2)
}

// Parses project.json text; throws PROJECT_METADATA_INVALID unless it is an object with a
// non-empty string projectId.
function parseMetadata(raw, root) {
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw invalidMetadata(root, 'not valid JSON')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw invalidMetadata(root, 'not a JSON object')
  if (typeof parsed.projectId !== 'string' || !parsed.projectId) throw invalidMetadata(root, 'missing projectId')
  return parsed
}

export async function readProjectMetadata(root) {
  const file = path.join(root, '.stellar', 'project.json')
  let raw
  try {
    raw = await fs.readFile(file, 'utf8')
  } catch {
    throw new StellarError(`Not a StellarCode project: ${root}. Run 'stellar init'.`, 'PROJECT_NOT_INITIALIZED', 2)
  }
  const parsed = parseMetadata(raw, root)
  if (parsed.schemaVersion !== PROJECT_SCHEMA_VERSION) throw invalidMetadata(root, `unsupported schemaVersion ${JSON.stringify(parsed.schemaVersion)}`)
  return parsed
}

// Reads existing metadata. Returns null only when the file does not exist; a file that
// exists but is unreadable or corrupt is an error, never a reason to mint a new ID.
async function readExistingMetadata(metadataPath, root) {
  let raw
  try {
    raw = await fs.readFile(metadataPath, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  return parseMetadata(raw, root)
}

// Filesystems without hard links (some network shares, FAT/exFAT, some container mounts).
const NO_HARD_LINKS = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EMLINK'])

// Without hard links the winner's exclusive write may still be in progress when we read;
// a short retry covers it. A file that stays corrupt is still an error.
async function readWinner(metadataPath, root) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await readExistingMetadata(metadataPath, root)
    } catch (error) {
      if (attempt >= 10) throw error
      await new Promise(resolve => setTimeout(resolve, 20))
    }
  }
}

// `link` is injectable so tests can simulate a filesystem without hard links.
export async function initializeProject(root, { dryRun = false, link = fs.link } = {}) {
  const abs = path.resolve(root)
  const stellarDir = path.join(abs, '.stellar')
  const metadataPath = path.join(stellarDir, 'project.json')
  const existing = await readExistingMetadata(metadataPath, abs)
  if (existing) return { root: abs, metadata: existing, created: false }

  const metadata = {
    projectId: crypto.randomUUID(),
    schemaVersion: PROJECT_SCHEMA_VERSION
  }
  if (dryRun) return { root: abs, metadata, created: true, dryRun }
  await fs.mkdir(stellarDir, { recursive: true })
  const text = JSON.stringify(metadata, null, 2) + '\n'
  // Write a temp file, then link() it into place: link fails with EEXIST if the target
  // exists and never exposes a half-written project.json to a concurrent reader.
  const tmp = path.join(stellarDir, `.project.json.${process.pid}.${crypto.randomUUID()}.tmp`)
  await fs.writeFile(tmp, text, { flag: 'wx' })
  try {
    try {
      await link(tmp, metadataPath)
    } catch (error) {
      if (!NO_HARD_LINKS.has(error.code)) throw error
      // No hard links here: create the file exclusively instead. It still fails with
      // EEXIST when another init got there first; a concurrent reader could see the
      // short write in progress, which is the cost of this fallback.
      await fs.writeFile(metadataPath, text, { flag: 'wx' })
    }
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    // Another init won the race: report the ID that is actually on disk.
    const winner = await readWinner(metadataPath, abs)
    if (!winner) throw error
    return { root: abs, metadata: winner, created: false }
  } finally {
    await fs.rm(tmp, { force: true })
  }
  return { root: abs, metadata, created: true, dryRun }
}

export function projectIndexDirectory(appDataDir, projectId) {
  return path.join(appDataDir, 'projects', projectId)
}
