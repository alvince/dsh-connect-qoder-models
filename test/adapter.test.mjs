import assert from 'node:assert/strict'
import { chmodSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { QoderAdapter } from '../lib/adapter.js'

const fakeCommand = fileURLToPath(new URL('./fixtures/fake-qoder.mjs', import.meta.url))
chmodSync(fakeCommand, 0o755)

const echoTool = {
  name: 'echo_text',
  description: 'Echo text back',
  parameters: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
  },
}

function request(model, prompt, extra = {}) {
  return {
    provider: 'qoder',
    model,
    messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
    ...extra,
  }
}

async function collect(stream) {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

test('listModels discovers models through the CLI and caches them', async () => {
  const adapter = new QoderAdapter({ command: fakeCommand })
  const models = await adapter.listModels('qoder')
  assert.deepEqual(models, [
    { provider: 'qoder', id: 'Fake-One', name: 'Fake-One', inputModalities: ['text'] },
    { provider: 'qoder', id: 'Fake-Two', name: 'Fake-Two', inputModalities: ['text'] },
  ])
  assert.equal(await adapter.listModels('qoder'), models)
  await assert.rejects(adapter.listModels('other'), { code: 'NO_ADAPTER' })
})

test('resolveModel reports a text-only exact model', async () => {
  const adapter = new QoderAdapter({ command: fakeCommand })
  assert.deepEqual(await adapter.resolveModel('qoder', 'Fake-One'), {
    provider: 'qoder',
    id: 'Fake-One',
    name: 'Fake-One',
    inputModalities: ['text'],
  })
  await assert.rejects(adapter.resolveModel('qoder', '  '), { code: 'INVALID_REQUEST' })
})

test('adapter exposes the LLM adapter metadata hooks', () => {
  const adapter = new QoderAdapter({ command: fakeCommand })
  assert.deepEqual(adapter.providerInfo('qoder'), { id: 'qoder', name: 'Qoder' })
  assert.equal(adapter.providerRetryPolicy('qoder'), undefined)
  assert.equal(adapter.imageRequestPricing('qoder', 'Fake-One'), undefined)
  assert.deepEqual(
    adapter.imageRequestTarget('qoder', 'Fake-One', { width: 12, height: 8, bytes: 42 }),
    { width: 12, height: 8, maxImageBytes: 42, imageTargetBytes: 42 },
  )
})

test('listModels reports an unavailable qoderclicn clearly', async () => {
  const adapter = new QoderAdapter({ command: '/definitely/missing/qoderclicn' })
  await assert.rejects(
    adapter.listModels('qoder'),
    error => error.code === 'QODER_UNAVAILABLE' && /qoderclicn/.test(error.message),
  )
})

test('stream translates partial thinking and text and emits model usage', async () => {
  const adapter = new QoderAdapter({ command: fakeCommand })
  const chunks = await collect(adapter.stream(request('Fake-One', 'hello')))
  const reasoning = chunks
    .filter(chunk => chunk.type === 'reasoning-delta')
    .map(chunk => chunk.text)
    .join('')
  const text = chunks
    .filter(chunk => chunk.type === 'text-delta')
    .map(chunk => chunk.text)
    .join('')
  assert.equal(reasoning, 'Checking the request.')
  assert.equal(text, 'Hello from fake')
  assert.deepEqual(chunks.find(chunk => chunk.type === 'usage'), {
    type: 'usage',
    usage: { inputTokens: 3, outputTokens: 5 },
  })
  assert.deepEqual(chunks.at(-1), { type: 'finish', reason: { kind: 'stop' } })
})

test('stream returns native MCP tool invocations as DSH tool calls', async () => {
  const adapter = new QoderAdapter({ command: fakeCommand, toolCallDebounceMs: 40 })
  const chunks = await collect(adapter.stream(request('Fake-One', 'USE_TOOL', { tools: [echoTool] })))
  const toolEnd = chunks.find(chunk => chunk.type === 'block-end' && chunk.block.type === 'tool-call')
  assert.ok(toolEnd)
  assert.equal(toolEnd.block.name, 'echo_text')
  assert.deepEqual(JSON.parse(toolEnd.block.arguments), { text: 'from-fake' })
  assert.ok(chunks.some(chunk => chunk.type === 'text-delta' && chunk.text === 'Calling the harness tool.'))
  assert.deepEqual(chunks.at(-1), { type: 'finish', reason: { kind: 'tool-calls' } })
})

test('stream surfaces qoderclicn result errors', async () => {
  const adapter = new QoderAdapter({ command: fakeCommand })
  await assert.rejects(
    collect(adapter.stream(request('Fake-One', 'TRIGGER_ERROR'))),
    error => error.code === 'QODER_ERROR' && error.message === 'fake failure',
  )
})

test('stream aborts a running qoderclicn child', async () => {
  const adapter = new QoderAdapter({ command: fakeCommand })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort('test timeout'), 100)
  try {
    await assert.rejects(
      collect(adapter.stream(request('Fake-One', 'TRIGGER_HANG', { signal: controller.signal }))),
      { code: 'ABORTED' },
    )
  } finally {
    clearTimeout(timer)
  }
})

test('unsupported request controls are rejected before spawning', async () => {
  const adapter = new QoderAdapter({ command: fakeCommand })
  await assert.rejects(
    collect(adapter.stream(request('Fake-One', 'hello', { temperature: 0.2 }))),
    { code: 'UNSUPPORTED_OPTION' },
  )
  await assert.rejects(
    collect(adapter.stream(request('Fake-One', 'hello', { maxTokens: 0 }))),
    { code: 'INVALID_REQUEST' },
  )
})
