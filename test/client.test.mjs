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

function createHookRuntime() {
  const cells = []
  const effects = []
  let cursor = 0
  let pendingEffects = []
  let Component
  let props
  let tree

  function render() {
    cursor = 0
    pendingEffects = []
    tree = Component(props)
    const currentEffects = pendingEffects
    for (const entry of currentEffects) {
      const previous = effects[entry.index]
      previous?.cleanup?.()
      effects[entry.index] = { deps: entry.deps, cleanup: entry.effect() }
    }
    return tree
  }

  const React = {
    createElement(type, elementProps, ...children) {
      return {
        type,
        props: elementProps ?? {},
        children: children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false),
      }
    },
    useState(initial) {
      const index = cursor++
      if (!(index in cells)) cells[index] = typeof initial === 'function' ? initial() : initial
      return [cells[index], next => {
        const value = typeof next === 'function' ? next(cells[index]) : next
        if (Object.is(value, cells[index])) return
        cells[index] = value
        render()
      }]
    },
    useEffect(effect, deps) {
      const index = cursor++
      const previous = effects[index]
      const changed = previous === undefined
        || deps === undefined
        || previous.deps === undefined
        || previous.deps.length !== deps.length
        || deps.some((value, position) => !Object.is(value, previous.deps[position]))
      if (changed) pendingEffects.push({ index, effect, deps })
    },
  }

  return {
    React,
    mount(component, initialProps) {
      Component = component
      props = initialProps
      return render()
    },
    get tree() {
      return tree
    },
  }
}

function createForm(initial, outcomes = {}) {
  let snapshot = initial
  const listeners = new Set()
  const calls = []

  function publish(next) {
    snapshot = next
    for (const listener of listeners) listener()
  }

  return {
    calls,
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    async set(field, value) {
      calls.push({ op: 'set', field, value })
      if (outcomes.set !== undefined) return outcomes.set(field, value)
      publish({
        ...snapshot,
        value: { ...snapshot.value, [field]: value },
        user: { ...(snapshot.user ?? {}), [field]: value },
        revision: snapshot.revision + 1,
      })
      return true
    },
    async unset(field) {
      calls.push({ op: 'unset', field })
      if (outcomes.unset !== undefined) return outcomes.unset(field)
      const user = { ...(snapshot.user ?? {}) }
      delete user[field]
      publish({
        ...snapshot,
        value: { ...snapshot.value, [field]: snapshot.base?.[field] },
        user: Object.keys(user).length === 0 ? undefined : user,
        revision: snapshot.revision + 1,
      })
      return true
    },
    publish,
  }
}

function findNodes(node, predicate, found = []) {
  if (node === null || node === undefined || typeof node !== 'object') return found
  if (Array.isArray(node)) {
    for (const child of node) findNodes(child, predicate, found)
    return found
  }
  if (predicate(node)) found.push(node)
  for (const child of node.children ?? []) findNodes(child, predicate, found)
  return found
}

function textOf(node) {
  if (typeof node === 'string') return node
  if (node === null || node === undefined || typeof node !== 'object') return ''
  return (node.children ?? []).map(textOf).join('')
}

function mountSettings(form) {
  const runtime = createHookRuntime()
  const module = definition.factory(name => {
    assert.equal(name, 'react')
    return runtime.React
  })
  let Component
  module.apply({
    effect: fn => fn(),
    locale: { register: () => () => {}, bind: () => key => key },
    configForms: {
      get: () => form,
      whileServed: (_namespaces, register) => register(new Set()),
    },
    slots: {
      inject: (_name, register) => register(),
      register: (_options, component) => {
        Component = component
        return () => {}
      },
    },
  })
  runtime.mount(Component, { form, t: key => key === 'defaultSuffix' ? ' (default)' : key })
  return runtime
}

function readySnapshot(fields = {}) {
  return {
    status: 'ready',
    value: { defaultEffort: 'high' },
    base: { defaultEffort: 'high' },
    user: undefined,
    revision: 1,
    writable: true,
    ...fields,
  }
}

function buttonWithText(tree, text) {
  return findNodes(tree, node => node.type === 'button' && textOf(node) === text)[0]
}

async function settle() {
  await new Promise(resolve => setImmediate(resolve))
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

test('client_renders_loading_unavailable_and_read_only_states', () => {
  const loading = mountSettings(createForm({ status: 'loading', value: undefined, base: undefined, user: undefined, revision: undefined, writable: false }))
  assert.match(textOf(loading.tree), /loading/)
  assert.equal(findNodes(loading.tree, node => node.type === 'select').length, 0)

  const unavailable = mountSettings(createForm({ status: 'unavailable', value: undefined, base: undefined, user: undefined, revision: undefined, writable: false }))
  assert.match(textOf(unavailable.tree), /unavailable/)

  const readOnly = mountSettings(createForm(readySnapshot({ writable: false })))
  assert.match(textOf(readOnly.tree), /readOnly/)
  assert.equal(findNodes(readOnly.tree, node => node.type === 'select')[0].props.disabled, true)
  assert.ok(findNodes(readOnly.tree, node => node.type === 'button').every(node => node.props.disabled))
})

test('client_saves_the_selected_default_effort_and_stages_reset', async () => {
  const form = createForm(readySnapshot())
  const runtime = mountSettings(form)

  let select = findNodes(runtime.tree, node => node.type === 'select')[0]
  assert.equal(select.props.value, 'high')
  assert.deepEqual(select.children.map(option => option.props.value), ['none', 'low', 'medium', 'high', 'xhigh', 'max'])
  assert.match(textOf(select.children[3]), /^effortHigh \(default\)$/)
  assert.equal(buttonWithText(runtime.tree, 'save').props.disabled, true)
  assert.equal(buttonWithText(runtime.tree, 'reset'), undefined)

  select.props.onChange({ target: { value: 'low' } })
  select = findNodes(runtime.tree, node => node.type === 'select')[0]
  assert.equal(select.props.value, 'low')
  assert.equal(buttonWithText(runtime.tree, 'save').props.disabled, false)
  assert.equal(form.calls.length, 0)

  const saving = buttonWithText(runtime.tree, 'save').props.onClick()
  assert.equal(form.calls[0].op, 'set')
  assert.equal(form.calls[0].field, 'defaultEffort')
  assert.equal(form.calls[0].value, 'low')
  await saving
  await settle()

  assert.equal(form.getSnapshot().value.defaultEffort, 'low')
  assert.equal(form.getSnapshot().user.defaultEffort, 'low')
  assert.equal(findNodes(runtime.tree, node => node.type === 'select')[0].props.value, 'low')
  assert.match(textOf(runtime.tree), /saved/)
  assert.equal(buttonWithText(runtime.tree, 'save').props.disabled, true)
  assert.ok(buttonWithText(runtime.tree, 'reset'))

  buttonWithText(runtime.tree, 'reset').props.onClick()
  assert.equal(form.calls.length, 1)
  assert.equal(findNodes(runtime.tree, node => node.type === 'select')[0].props.value, 'high')
  assert.equal(buttonWithText(runtime.tree, 'save').props.disabled, false)
  assert.equal(buttonWithText(runtime.tree, 'reset').props.disabled, true)

  const resetting = buttonWithText(runtime.tree, 'save').props.onClick()
  assert.equal(form.calls[1].op, 'unset')
  assert.equal(form.calls[1].field, 'defaultEffort')
  await resetting
  await settle()

  assert.equal(form.getSnapshot().value.defaultEffort, 'high')
  assert.equal(form.getSnapshot().user, undefined)
  assert.equal(findNodes(runtime.tree, node => node.type === 'select')[0].props.value, 'high')
  assert.equal(buttonWithText(runtime.tree, 'reset'), undefined)
  assert.match(textOf(runtime.tree), /saved/)
})

test('client_keeps_the_draft_when_a_save_is_rejected_or_fails', async () => {
  for (const set of [() => false, () => { throw new Error('offline') }]) {
    const form = createForm(readySnapshot(), { set })
    const runtime = mountSettings(form)
    findNodes(runtime.tree, node => node.type === 'select')[0].props.onChange({ target: { value: 'medium' } })
    await buttonWithText(runtime.tree, 'save').props.onClick()
    await settle()

    assert.equal(form.calls.length, 1)
    assert.equal(findNodes(runtime.tree, node => node.type === 'select')[0].props.value, 'medium')
    assert.equal(buttonWithText(runtime.tree, 'save').props.disabled, false)
    assert.match(textOf(runtime.tree), /saveFailed/)
  }
})

test('client_stages_an_override_removal_and_follows_external_updates', async () => {
  const form = createForm(readySnapshot({
    value: { defaultEffort: 'low' },
    user: { defaultEffort: 'low' },
  }))
  const runtime = mountSettings(form)

  buttonWithText(runtime.tree, 'reset').props.onClick()
  assert.equal(form.calls.length, 0)
  assert.equal(findNodes(runtime.tree, node => node.type === 'select')[0].props.value, 'high')
  assert.equal(buttonWithText(runtime.tree, 'save').props.disabled, false)

  form.publish(readySnapshot({ value: { defaultEffort: 'high' }, user: undefined, revision: 2 }))
  assert.equal(buttonWithText(runtime.tree, 'reset'), undefined)
  assert.equal(buttonWithText(runtime.tree, 'save').props.disabled, true)
  assert.equal(findNodes(runtime.tree, node => node.type === 'select')[0].props.value, 'high')

  form.publish(readySnapshot({
    value: { defaultEffort: 'max' },
    user: { defaultEffort: 'max' },
    revision: 3,
  }))
  assert.equal(findNodes(runtime.tree, node => node.type === 'select')[0].props.value, 'max')
  assert.ok(buttonWithText(runtime.tree, 'reset'))
})
