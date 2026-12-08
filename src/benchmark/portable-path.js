import os from 'node:os'
import path from 'node:path'

// Paths written into benchmark output (manifest, report, comparison) must not carry the
// local absolute path: such files get committed and shared, and the path names the user.
// Inside `base` (the run directory) a path is written relative to it; under the home
// directory it is written as `~/…`; anything else (e.g. a temp dir) is left as is.
export function portablePath(file, base = null) {
  if (file == null) return file
  const abs = path.resolve(String(file))
  if (base != null) {
    const rel = path.relative(path.resolve(base), abs)
    if (rel === '') return '.'
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) return rel.split(path.sep).join('/')
  }
  const home = os.homedir()
  if (home && (abs === home || abs.startsWith(home + path.sep))) return '~' + abs.slice(home.length).split(path.sep).join('/')
  return abs
}

// Inverse of portablePath for reading a recorded path back (old absolute paths still work).
export function resolvePortablePath(file, base = process.cwd()) {
  if (file == null) return file
  const value = String(file)
  if (value === '~' || value.startsWith('~/')) return path.join(os.homedir(), value.slice(1))
  return path.isAbsolute(value) ? value : path.resolve(base, value)
}

export function portablePathMap(map, base = null) {
  return Object.fromEntries(Object.entries(map ?? {}).map(([key, file]) => [key, portablePath(file, base)]))
}
