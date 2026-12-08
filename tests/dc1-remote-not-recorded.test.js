import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { repositoryIdentity, remoteHash } from '../src/benchmark/campaign.js'

test('DC-1: run manifests record a hash of the origin URL, never the URL', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'stellar-dc1-'))
  try {
    const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' })
    git('init', '-q')
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'root')
    const url = 'https://git.internal.example/team/private-repo.git'
    git('remote', 'add', 'origin', url)
    const identity = await repositoryIdentity(root)
    assert.equal(identity.rootCommits.length, 1)
    assert.equal(identity.remoteHash, remoteHash(url))
    assert.match(identity.remoteHash, /^sha256:[0-9a-f]{16}$/)
    assert.ok(!JSON.stringify(identity).includes('internal.example'))
    assert.ok(!('remote' in identity))
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('DC-1: committed validation results contain no repository URLs', async () => {
  const files = execFileSync('git', ['ls-files', 'validation'], { encoding: 'utf8' }).split('\n').filter(f => /\.(json|jsonl|md)$/.test(f))
  for (const file of files) {
    const text = await fs.readFile(file, 'utf8').catch(() => '')
    assert.ok(!/"remote"\s*:\s*"/.test(text), `${file} records a remote URL`)
    assert.ok(!/git@[\w.-]+:|https?:\/\/(?!127\.0\.0\.1|localhost)[\w.-]+\/[\w.-]+\/[\w.-]+\.git/.test(text), `${file} contains a repository URL`)
  }
})
