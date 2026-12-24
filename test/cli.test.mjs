import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { buildChildEnv, resolveExecutable } from '../lib/cli.js'

test('resolveExecutable finds a command in PATH and preserves missing commands', () => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-qoder-cli-test-'))
  try {
    const executable = join(directory, 'fake-qoder')
    writeFileSync(executable, '#!/bin/sh\nexit 0\n')
    chmodSync(executable, 0o755)
    const env = { ...process.env, PATH: directory }
    assert.equal(resolveExecutable('fake-qoder', env), executable)
    assert.equal(resolveExecutable('missing-qoder-command', env), 'missing-qoder-command')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('buildChildEnv adds the local bin directory without dropping the existing PATH', () => {
  const env = buildChildEnv({ PATH: '/usr/bin:/bin' })
  assert.ok(env.PATH.startsWith('/usr/bin:/bin'))
  assert.match(env.PATH, /\.local\/bin/)
})
