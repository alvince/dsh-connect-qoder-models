import assert from 'node:assert/strict'
import test from 'node:test'
import { parseVersion, resolveProfile, supportedVersionLabel } from '../lib/profiles/index.js'
import { extractGlueSource, extractWasmBytes } from '../lib/profiles/v1_2.js'

test('parseVersion reads the first semantic version tuple', () => {
  assert.deepEqual(parseVersion('qoderclicn 1.2.4'), { major: 1, minor: 2, patch: 4, raw: '1.2.4' })
  assert.deepEqual(parseVersion('1.2.4\n'), { major: 1, minor: 2, patch: 4, raw: '1.2.4' })
  assert.equal(parseVersion('no version here'), undefined)
  assert.equal(parseVersion(''), undefined)
})

test('resolveProfile accepts the supported 1.2.x range and rejects others', () => {
  assert.ok(resolveProfile('1.2.0') !== undefined)
  assert.ok(resolveProfile('1.2.4') !== undefined)
  assert.ok(resolveProfile('1.2.99') !== undefined)
  assert.equal(resolveProfile('1.1.9'), undefined)
  assert.equal(resolveProfile('1.3.0'), undefined)
  assert.equal(resolveProfile('2.0.0'), undefined)
  assert.equal(resolveProfile('unknown'), undefined)
  assert.match(supportedVersionLabel(), /1\.2\.x/)
  assert.match(supportedVersionLabel(), /1\.2\.4/)
})

test('extractGlueSource locates the wasm-bindgen module line by structure', () => {
  const body = 'class X{qodercontext_prepareInferRequest(){n.qodercontext_prepareInferRequest(w)}credential_storage_decrypt}'
  const padding = 'a'.repeat(2200)
  const source = `header\n${padding}${body}${padding}export{it as credential_storage_decrypt};\ntrailer`
  const glue = extractGlueSource(source)
  assert.ok(glue !== undefined)
  assert.ok(glue.startsWith(padding.slice(0, 10)))
  assert.ok(glue.includes('qodercontext_prepareInferRequest'))
  assert.ok(glue.includes('export{'))
  assert.equal(extractGlueSource('nothing relevant here'), undefined)
})

test('extractWasmBytes ignores data without the auth export table', () => {
  assert.equal(extractWasmBytes('no wasm present'), undefined)
  assert.equal(extractWasmBytes(`AGFzbQ${'A'.repeat(2000)}`), undefined)
})
