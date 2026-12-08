import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

// Task sets for private repositories live outside the repository (validation/PRIVATE_TASKSETS.md).
test('DC-4: no benchmark task sets are committed under validation/', () => {
  const files = execFileSync('git', ['ls-files', 'validation'], { encoding: 'utf8' }).split('\n').filter(Boolean)
  const tasksets = files.filter(file => /(^|\/)(tasks|draft-tasks)\.json$|(^|\/)TASKSET\.sha256$|\/tasksets\//.test(file))
  assert.deepEqual(tasksets, [])
})
