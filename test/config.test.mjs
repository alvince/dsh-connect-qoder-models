import assert from 'node:assert/strict'
import test from 'node:test'
import { Config, readDefaultEffort } from '../lib/config.js'

test('config_default_effort_is_a_volatile_high_default', () => {
  assert.notEqual(Config, undefined)
  const parsed = Config({})
  assert.equal(parsed.defaultEffort.get(), 'high')
  const entries = Object.values(Config.toJSON().refs)
  assert.ok(entries.some(entry => entry.meta?.volatile === true && entry.meta?.default === 'high'))
})

test('config_rejects_an_unknown_default_effort_level', () => {
  assert.throws(() => Config({ defaultEffort: 'turbo' }), /defaultEffort/)
})

test('read_default_effort_supports_volatile_and_plain_values', () => {
  assert.equal(readDefaultEffort(Config({}).defaultEffort), 'high')
  assert.equal(readDefaultEffort('low'), 'low')
  assert.equal(readDefaultEffort(undefined), undefined)
})
