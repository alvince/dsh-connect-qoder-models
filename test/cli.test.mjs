import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  buildChildEnv,
  buildQoderArgs,
  parseModelList,
  resolveExecutable,
} from '../lib/cli.js'

test('parseModelList strips the header, ANSI, errors, and duplicates', () => {
  const models = parseModelList('\u001b[1mMODEL\u001b[0m\nAuto\n\nQwen4-Max\nAuto\nError: ignored\n---\n')
  assert.deepEqual(models, ['Auto', 'Qwen4-Max'])
})

test('buildQoderArgs isolates settings and enables MCP only when configured', () => {
  const base = buildQoderArgs({ model: 'Fake-One', systemPromptPath: '/tmp/system.txt' })
  assert.ok(base.includes('--include-partial-messages'))
  assert.ok(base.includes('--setting-sources'))
  assert.ok(base.includes('--strict-mcp-config'))
  assert.ok(base.includes('--no-session-persistence'))
  assert.ok(base.includes('--append-system-prompt-file'))
  assert.ok(!base.includes('--mcp-config'))
  assert.ok(!base.includes('--dangerously-skip-permissions'))

  const withMcp = buildQoderArgs({
    model: 'Fake-One',
    systemPromptPath: '/tmp/system.txt',
    mcpConfigPath: '/tmp/mcp.json',
    maxTokens: 2048,
  })
  assert.ok(withMcp.includes('--mcp-config'))
  assert.ok(withMcp.includes('--dangerously-skip-permissions'))
  assert.equal(withMcp[withMcp.indexOf('--max-output-tokens') + 1], '2048')
  assert.equal(withMcp[withMcp.indexOf('--tools') + 1], '')
})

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
