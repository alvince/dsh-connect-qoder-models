import assert from 'node:assert/strict'
import test from 'node:test'
import { apply } from '../lib/index.js'

test('apply registers Qoder and forwards context window configuration', () => {
  let captured
  const ctx = {
    logger: undefined,
    llm: {
      registerAdapter(providers, adapter) {
        captured = { providers, adapter }
        return () => {}
      },
    },
    effect(fn) {
      const dispose = fn()
      dispose()
    },
  }
  apply(ctx, {
    contextWindow: 400000,
    modelContextWindows: { 'DeepSeek-Flash': 1000000 },
  })
  assert.deepEqual(captured.providers, ['qoder'])
  assert.equal(captured.adapter.contextWindowFor({ key: 'dfmodel', name: 'DeepSeek-Flash' }), 1000000)
  assert.equal(captured.adapter.contextWindowFor({ key: 'auto', name: 'Auto' }), 400000)
})

test('apply rejects an empty command override', () => {
  assert.throws(
    () => apply({ llm: { registerAdapter() { return () => {} } }, effect() {} }, { command: '  ' }),
    /command must be a non-empty string/,
  )
})

test('apply resolves attachments lazily', () => {
  const attachments = { readImageRequest() { return undefined } }
  const lookups = []
  let captured
  const ctx = {
    logger: undefined,
    get(name) {
      lookups.push(name)
      return name === 'attachments' ? attachments : undefined
    },
    llm: {
      registerAdapter(providers, adapter) {
        captured = { providers, adapter }
        return () => {}
      },
    },
    effect(fn) {
      fn()()
    },
  }

  apply(ctx)
  assert.deepEqual(lookups, [])
  assert.equal(captured.adapter.resolveAttachments(), attachments)
  assert.deepEqual(lookups, ['attachments'])
})

test('apply forwards the live default effort getter', () => {
  let captured
  let value = 'low'
  const ctx = {
    logger: undefined,
    llm: {
      registerAdapter(providers, adapter) {
        captured = adapter
        return () => {}
      },
    },
    effect(fn) {
      fn()()
    },
  }

  apply(ctx, { defaultEffort: { get: () => value } })
  assert.equal(captured.preferredDefaultEffort(), 'low')
  value = 'max'
  assert.equal(captured.preferredDefaultEffort(), 'max')
})

test('apply marks the plugin settings presentation as custom', () => {
  const fiber = { id: 'plugin-fiber' }
  let configure
  const ctx = {
    logger: undefined,
    fiber,
    llm: { registerAdapter() { return () => {} } },
    effect(fn) {
      fn()()
    },
    inject(services, callback) {
      assert.deepEqual(services, ['settings'])
      callback({
        effect(fn) {
          fn()()
        },
        settings: {
          configure(presentation, owner) {
            configure = { presentation, owner }
            return () => {}
          },
        },
      })
    },
  }

  apply(ctx)
  assert.deepEqual(configure, { presentation: { auto: false }, owner: fiber })
})
