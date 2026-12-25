import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

let definition
globalThis.window = {
  __ModuleLoader__: {
    load(value) {
      definition = value
    },
  },
}
await import('../client.js')

function fakeReact() {
  return {
    createElement() {
      return undefined
    },
    useState(value) {
      return [typeof value === 'function' ? value() : value, () => {}]
    },
    useEffect() {},
  }
}

test('client_manifest_exposes_the_web_client_bundle', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.exports['./client'], './client.js')
  assert.ok(pkg.files.includes('client.js'))
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.deepEqual(pkg.dsh.client.inject, [
    '@deepseek-ai/dsh-client-ui-settings',
    '@deepseek-ai/dsh-client-locale',
  ])
  assert.equal(definition.id, 'dsh-connect-qodercli')
})

test('client_registers_a_localized_settings_section_for_its_config_namespace', () => {
  const module = definition.factory(name => {
    assert.equal(name, 'react')
    return fakeReact()
  })
  assert.deepEqual(module.inject, ['slots', 'locale', 'configForms'])

  const registrations = []
  const dicts = []
  const form = { getSnapshot: () => ({}) }
  const ctx = {
    effect(fn) {
      return fn()
    },
    locale: {
      register(namespace, value) {
        dicts.push({ namespace, value })
        return () => {}
      },
      bind() {
        return key => key
      },
    },
    configForms: {
      get(namespace) {
        assert.equal(namespace, 'dsh-connect-qodercli')
        return form
      },
      whileServed(namespaces, register) {
        assert.deepEqual(namespaces, ['dsh-connect-qodercli'])
        return register(new Set(namespaces))
      },
    },
    slots: {
      inject(name, register) {
        assert.equal(name, 'settings.section')
        return register()
      },
      register(options, Component) {
        registrations.push({ options, Component })
        return () => {}
      },
    },
  }

  module.apply(ctx)
  assert.equal(dicts.length, 1)
  assert.equal(dicts[0].namespace, 'settings.qoder')
  assert.deepEqual(Object.keys(dicts[0].value.zh).sort(), Object.keys(dicts[0].value.en).sort())
  assert.equal(registrations.length, 1)
  const { options, Component } = registrations[0]
  assert.equal(options.name, 'settings.section')
  assert.equal(options.id, 'qoder-default-effort')
  assert.equal(options.order, 30)
  assert.equal(options.locale, 'settings.qoder')
  assert.equal(typeof Component, 'function')
  assert.deepEqual(options.inject(), { form })
  assert.equal(options.label(), 'nav')
})
