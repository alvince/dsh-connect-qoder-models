import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { QoderCliRuntime, isQoderAuthRejection } from '../lib/cli-runtime.js'

function credentials(overrides = {}) {
  const now = Math.floor(Date.now() / 1000)
  return {
    uid: 'user-1',
    security_oauth_token: 'token-1',
    access_token: 'token-1',
    organization_id: 'org-1',
    organization_tags: ['team'],
    data_policy_agreed: false,
    expire_time: now + 3600,
    ...overrides,
  }
}

function contextRuntime(state) {
  const runtime = new QoderCliRuntime()
  runtime.load = async () => runtime
  runtime.version = '1.2.4'
  runtime.machineId = 'machine-1234567890'
  runtime.readCredentials = () => ({ ...state.credentials })
  runtime.runCliRefresh = async () => {
    state.refreshes += 1
    if (state.refresh !== undefined) state.credentials = state.refresh()
  }
  runtime.glue = {
    generate_runtime_auth_fields(input) {
      const value = JSON.parse(input)
      return JSON.stringify({ encrypt_user_info: `encrypted:${value.security_oauth_token}`, key: 'runtime-key' })
    },
    QoderContext: class {
      constructor(...args) {
        state.contexts.push(args)
      }

      free() {
        state.freed += 1
      }
    },
  }
  return runtime
}

function contextState(overrides = {}) {
  return {
    credentials: credentials(),
    contexts: [],
    freed: 0,
    refreshes: 0,
    refresh: undefined,
    ...overrides,
  }
}

function response(status, body = '') {
  return new Response(body, { status })
}

function gatewayRuntime(responses, state = { refreshes: 0, calls: 0 }) {
  const runtime = new QoderCliRuntime({
    fetchImpl: async () => {
      const next = responses[state.calls]
      state.calls += 1
      return typeof next === 'function' ? next() : next
    },
  })
  runtime.ensureContext = async () => runtime
  runtime.prepareModelListRequest = () => ({ url: 'https://gateway.test/models', headers: {} })
  runtime.prepareInferenceRequest = () => ({ url: 'https://gateway.test/infer', headers: {}, body: '{}' })
  runtime.reauthenticate = async () => {
    state.refreshes += 1
  }
  return runtime
}

test('isQoderAuthRejection recognizes 401 and gateway login-expired responses only', () => {
  assert.equal(isQoderAuthRejection(401, ''), true)
  assert.equal(isQoderAuthRejection(403, '{"code":105,"message":"Login Expired"}'), true)
  assert.equal(isQoderAuthRejection(403, '{"error":{"code":"105"}}'), true)
  assert.equal(isQoderAuthRejection(403, '{"code":403,"message":"Login Expired"}'), true)
  assert.equal(isQoderAuthRejection(403, 'Login Expired'), true)
  assert.equal(isQoderAuthRejection(403, '{"code":403,"message":"Forbidden"}'), false)
  assert.equal(isQoderAuthRejection(403, ''), false)
  assert.equal(isQoderAuthRejection(429, '{"code":105,"message":"Login Expired"}'), false)
  assert.equal(isQoderAuthRejection(500, '{"code":105}'), false)
})

test('readCredentials accepts both browser OAuth and personal-token stores', () => {
  const directory = mkdtempSync(join(tmpdir(), 'qoder-runtime-test-'))
  try {
    const authDirectory = join(directory, '.auth')
    mkdirSync(authDirectory, { recursive: true })
    writeFileSync(join(authDirectory, 'user'), 'encrypted-store')
    writeFileSync(join(authDirectory, 'machine_id'), '1234567890abcdef')
    const runtime = new QoderCliRuntime({ env: { ...process.env, QODER_CONFIG_DIR: directory } })
    runtime.profile = { configDirEnv: 'QODER_CONFIG_DIR', configDirName: '.qoder-cn' }
    let stored
    runtime.glue = {
      credential_storage_decrypt(cipherText, machineId) {
        assert.equal(cipherText, 'encrypted-store')
        assert.equal(machineId, '1234567890abcdef')
        return JSON.stringify(stored)
      },
    }

    stored = credentials({
      login_method: 'browser',
      refresh_token: 'browser-refresh',
      refresh_token_expire_time: Math.floor(Date.now() / 1000) + 86400,
    })
    assert.deepEqual(runtime.readCredentials(), stored)
    assert.equal('personal_access_token' in runtime.readCredentials(), false)

    stored = credentials({ login_method: 'token', personal_access_token: 'manual-pat' })
    assert.deepEqual(runtime.readCredentials(), stored)
    assert.equal(runtime.readCredentials().personal_access_token, 'manual-pat')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('ensureContext reloads credentials refreshed by the CLI process', async () => {
  const state = contextState()
  const runtime = contextRuntime(state)

  await runtime.ensureContext()
  await runtime.ensureContext()
  assert.equal(state.contexts.length, 1)
  assert.equal(state.refreshes, 0)
  assert.equal(JSON.parse(state.contexts[0][2]).encrypt_user_info, 'encrypted:token-1')

  state.credentials = credentials({ security_oauth_token: 'token-2', access_token: 'token-2' })
  await runtime.ensureContext()
  assert.equal(state.contexts.length, 2)
  assert.equal(state.freed, 1)
  assert.equal(state.refreshes, 0)
  assert.equal(JSON.parse(state.contexts[1][2]).encrypt_user_info, 'encrypted:token-2')
})

test('ensureContext delegates expiring credentials to qoderclicn for both login modes', async () => {
  const now = Math.floor(Date.now() / 1000)
  const expiring = [
    credentials({
      login_method: 'browser',
      refresh_token: 'browser-refresh',
      refresh_token_expire_time: now + 86400,
      security_oauth_token: 'old-token',
      access_token: 'old-token',
      expire_time: now + 30,
    }),
    credentials({
      login_method: 'token',
      personal_access_token: 'manual-pat',
      security_oauth_token: 'old-token',
      access_token: 'old-token',
      expire_time: now + 30,
    }),
  ]
  for (const stored of expiring) {
    const state = contextState({
      credentials: stored,
      refresh: () => credentials({
        login_method: stored.login_method,
        security_oauth_token: 'fresh-token',
        access_token: 'fresh-token',
      }),
    })
    const runtime = contextRuntime(state)

    await runtime.ensureContext()
    assert.equal(state.refreshes, 1)
    assert.equal(state.contexts.length, 1)
    assert.equal(JSON.parse(state.contexts[0][2]).encrypt_user_info, 'encrypted:fresh-token')
  }
})

test('ensureContext rejects credentials that remain expired after refresh', async () => {
  const now = Math.floor(Date.now() / 1000)
  const state = contextState({ credentials: credentials({ expire_time: now - 10 }) })
  const runtime = contextRuntime(state)

  await assert.rejects(runtime.ensureContext(), error => error.code === 'QODER_AUTH_EXPIRED')
  assert.equal(state.contexts.length, 0)
})

test('reauthenticate refreshes the CLI login and rebuilds the signing context', async () => {
  const state = contextState()
  const runtime = contextRuntime(state)

  await runtime.ensureContext()
  await runtime.reauthenticate()
  assert.equal(state.refreshes, 1)
  assert.equal(state.contexts.length, 2)
  assert.equal(state.freed, 1)
})

test('fetchChat refreshes and retries once after HTTP 403 code 105', async () => {
  const state = { refreshes: 0, calls: 0 }
  const runtime = gatewayRuntime([
    () => response(403, '{"code":105,"message":"Login Expired"}'),
    () => response(200, 'data: ok\n\n'),
  ], state)

  const result = await runtime.fetchChat({}, { modelKey: 'dfmodel', modelSource: 'system' })
  assert.equal(result.status, 200)
  assert.equal(state.refreshes, 1)
  assert.equal(state.calls, 2)
})

test('fetchModels refreshes and retries once after HTTP 403 code 105', async () => {
  const state = { refreshes: 0, calls: 0 }
  const runtime = gatewayRuntime([
    () => response(403, '{"code":105,"message":"Login Expired"}'),
    () => response(200, '{"chat":[{"key":"dfmodel"}]}'),
  ], state)

  const catalog = await runtime.fetchModels()
  assert.equal(catalog.chat[0].key, 'dfmodel')
  assert.equal(state.refreshes, 1)
  assert.equal(state.calls, 2)
})

test('fetchChat reports auth rejection with gateway detail after the retry fails', async () => {
  const state = { refreshes: 0, calls: 0 }
  const runtime = gatewayRuntime([
    () => response(403, '{"code":105,"message":"Login Expired"}'),
    () => response(403, '{"code":105,"message":"Login Expired"}'),
  ], state)

  await assert.rejects(
    runtime.fetchChat({}, { modelKey: 'dfmodel', modelSource: 'system' }),
    error => error.code === 'QODER_AUTH_REJECTED' && error.message.includes('HTTP 403') && error.message.includes('Login Expired'),
  )
  assert.equal(state.refreshes, 1)
  assert.equal(state.calls, 2)
})

test('fetchChat keeps non-auth 403 failures single-attempt', async () => {
  const state = { refreshes: 0, calls: 0 }
  const runtime = gatewayRuntime([
    () => response(403, '{"code":403,"message":"Forbidden"}'),
  ], state)

  await assert.rejects(
    runtime.fetchChat({}, { modelKey: 'dfmodel', modelSource: 'system' }),
    error => error.code === 'QODER_INFERENCE_FAILED' && error.message.includes('HTTP 403'),
  )
  assert.equal(state.refreshes, 0)
  assert.equal(state.calls, 1)
})
