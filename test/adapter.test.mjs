import assert from 'node:assert/strict'
import test from 'node:test'
import { QoderAdapter } from '../lib/adapter.js'

function catalogFixture() {
  return {
    chat: [
      {
        key: 'dfmodel', display_name: 'DeepSeek-Flash', enable: true, is_vl: true, is_reasoning: false,
        max_input_tokens: 180000, source: 'system',
        price_factor: 0.1, original_price_factor: 0.3, is_new: true,
        context_config: { '200K': { token_count: 200000, is_default: true } },
        thinking_config: {
          disabled: {},
          enabled: { is_default: true, efforts: { high: { is_default: true }, max: {}, low: {} } },
        },
      },
      {
        key: 'qmodel_latest', display_name: 'Qwen4-Max', enable: true, is_vl: true, is_reasoning: true,
        max_input_tokens: 1000000, source: 'system',
        price_factor: 0.4, is_new: true,
        context_config: { '200K': { token_count: 200000, is_default: true } },
        thinking_config: {
          disabled: {},
          enabled: { is_default: true, efforts: { xhigh: {}, high: { is_default: true }, low: {} } },
        },
      },
      {
        key: 'auto', display_name: 'Auto', enable: true, is_vl: true, is_reasoning: true,
        max_input_tokens: 200000, source: 'system',
        price_factor: 0.3,
        context_config: { '200K': { token_count: 200000, is_default: true } },
      },
      {
        key: 'gmodel', display_name: 'GLM-5.4', enable: true, is_vl: false, is_reasoning: true,
        max_input_tokens: 180000, source: 'system',
        price_factor: 0.8, is_new: true,
        context_config: { '200K': { token_count: 200000, is_default: true } },
        thinking_config: { enabled: { is_default: true, efforts: { high: { is_default: true }, low: {}, max: {} } } },
      },
    ],
  }
}

function defaultSse(text = 'Hello') {
  const frames = [
    { choices: [{ delta: { role: 'assistant', content: text }, index: 0 }] },
    { choices: [{ delta: {}, finish_reason: 'stop', index: 0 }] },
    { choices: [], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } },
  ]
  return frames
    .map(frame => `data:${JSON.stringify({ statusCodeValue: 200, body: JSON.stringify(frame) })}\n\n`)
    .join('') + `data:${JSON.stringify({ statusCodeValue: 200, body: '[DONE]' })}\n\n`
}

function streamFromText(text) {
  const bytes = new TextEncoder().encode(text)
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes)
      controller.close()
    },
  })
}

function createFakeRuntime({ raw = catalogFixture(), sseText = defaultSse(), chatHandler } = {}) {
  const calls = { fetchModels: [], fetchChat: [], close: 0 }
  return {
    calls,
    async fetchModels(options = {}) {
      calls.fetchModels.push(options)
      return raw
    },
    async fetchChat(body, options) {
      calls.fetchChat.push({ body, options })
      if (chatHandler !== undefined) return await chatHandler(body, options)
      return { body: streamFromText(sseText), status: 200 }
    },
    close() {
      calls.close += 1
    },
  }
}

async function collect(stream) {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

function textOf(chunks) {
  return chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join('')
}

function userRequest(extra = {}) {
  return {
    provider: 'qoder',
    model: 'dfmodel',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Hello' }] }],
    ...extra,
  }
}

test('listModels maps catalog capabilities and caches discovery', async () => {
  const runtime = createFakeRuntime()
  const adapter = new QoderAdapter({ runtime })
  const models = await adapter.listModels('qoder')
  assert.deepEqual(models, [
    {
      provider: 'qoder',
      id: 'dfmodel',
      name: 'DeepSeek-Flash · 0.10x',
      description: '0.10x · original 0.30x · 200K context · default effort High'
        + ' · efforts None/Low/High/Max · vision input · new',
      inputModalities: ['text', 'image'],
      badge: { text: 'New', tone: 'info' },
    },
    {
      provider: 'qoder',
      id: 'qmodel_latest',
      name: 'Qwen4-Max · 0.40x',
      description: '0.40x · 200K context · default effort High'
        + ' · efforts None/Low/High/Extra High · vision input · new',
      inputModalities: ['text', 'image'],
      badge: { text: 'New', tone: 'info' },
    },
    {
      provider: 'qoder',
      id: 'auto',
      name: 'Auto · 0.30x',
      description: '0.30x · 200K context · vision input',
      inputModalities: ['text', 'image'],
    },
    {
      provider: 'qoder',
      id: 'gmodel',
      name: 'GLM-5.4 · 0.80x',
      description: '0.80x · 200K context · default effort High · efforts Low/High/Max · new',
      inputModalities: ['text'],
      badge: { text: 'New', tone: 'info' },
    },
  ])
  assert.deepEqual(await adapter.listModels('qoder'), models)
  assert.equal(runtime.calls.fetchModels.length, 1)
  assert.equal(adapter.providerInfo('qoder').name, 'Qoder')
  assert.equal(adapter.providerRetryPolicy('qoder'), undefined)
  assert.equal(adapter.imageRequestPricing('qoder', 'dfmodel'), undefined)
  await assert.rejects(adapter.listModels('other'), { code: 'NO_ADAPTER' })
  assert.equal(runtime.calls.fetchModels.length, 1)
})

test('resolveModel exposes efforts, context window overrides, and display-name aliases', async () => {
  const runtime = createFakeRuntime()
  const adapter = new QoderAdapter({
    runtime,
    contextWindow: 400000,
    modelContextWindows: { 'DeepSeek-Flash': 1000000 },
  })

  const resolved = await adapter.resolveModel('qoder', 'dfmodel')
  assert.equal(resolved.id, 'dfmodel')
  assert.equal(resolved.name, 'DeepSeek-Flash · 0.10x')
  assert.deepEqual(resolved.inputModalities, ['text', 'image'])
  assert.deepEqual(resolved.context, { contextWindow: 1000000 })
  assert.deepEqual(resolved.reasoning.efforts.map(effort => effort.id), ['none', 'low', 'high', 'max'])
  assert.equal(resolved.reasoning.defaultEffort, 'high')
  assert.equal(resolved.reasoning.efforts[2].name, 'High')

  const alias = await adapter.resolveModel('qoder', 'DeepSeek-Flash')
  assert.equal(alias.id, 'DeepSeek-Flash')
  assert.deepEqual(alias.context, { contextWindow: 1000000 })

  const auto = await adapter.resolveModel('qoder', 'auto')
  assert.deepEqual(auto.context, { contextWindow: 400000 })
  assert.equal('reasoning' in auto, false)

  const prepared = await adapter.prepareCall('qoder', 'dfmodel')
  assert.equal(prepared.model.id, 'dfmodel')
  assert.equal(typeof prepared.stream, 'function')

  await assert.rejects(adapter.resolveModel('qoder', 'missing'), { code: 'MODEL_NOT_FOUND' })
  await assert.rejects(adapter.resolveModel('other', 'dfmodel'), { code: 'NO_ADAPTER' })
  await assert.rejects(adapter.resolveModel('qoder', '  '), { code: 'INVALID_REQUEST' })
})

test('resolveModel reads the configured default effort live and ignores unsupported levels', async () => {
  const runtime = createFakeRuntime()
  let defaultEffort = 'low'
  const adapter = new QoderAdapter({ runtime, getDefaultEffort: () => defaultEffort })

  assert.equal((await adapter.resolveModel('qoder', 'dfmodel')).reasoning.defaultEffort, 'low')
  assert.match((await adapter.listModels('qoder'))[0].description, /default effort Low/)
  defaultEffort = 'medium'
  assert.equal((await adapter.resolveModel('qoder', 'dfmodel')).reasoning.defaultEffort, 'high')
  defaultEffort = 'high'
  assert.equal((await adapter.resolveModel('qoder', 'dfmodel')).reasoning.defaultEffort, 'high')
})

test('stream applies the default effort only when a request omits reasoningEffort', async () => {
  const runtime = createFakeRuntime()
  const adapter = new QoderAdapter({ runtime, getDefaultEffort: () => 'low' })

  await collect(adapter.stream(userRequest()))
  assert.equal(runtime.calls.fetchChat[0].body.parameters.reasoning_effort, 'low')
  assert.equal(runtime.calls.fetchChat[0].body.parameters.enable_thinking, true)

  await collect(adapter.stream(userRequest({ reasoningEffort: 'high' })))
  assert.equal(runtime.calls.fetchChat[1].body.parameters.reasoning_effort, 'high')
})

test('stream builds a remote-chat request and translates the response', async () => {
  const runtime = createFakeRuntime({ sseText: defaultSse('Hello there') })
  const adapter = new QoderAdapter({ runtime })
  const chunks = await collect(adapter.stream(userRequest({
    system: 'Be brief.',
    reasoningEffort: 'high',
    maxTokens: 123,
    sessionId: 'session-42',
  })))

  assert.equal(textOf(chunks), 'Hello there')
  assert.deepEqual(chunks.at(-1), { type: 'finish', reason: { kind: 'stop' } })
  assert.deepEqual(chunks.find(chunk => chunk.type === 'usage'), {
    type: 'usage', usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 },
  })
  assert.equal(runtime.calls.fetchChat.length, 1)
  const { body, options } = runtime.calls.fetchChat[0]
  assert.equal(body.model_config.key, 'dfmodel')
  assert.equal(body.model_config.display_name, 'DeepSeek-Flash')
  assert.equal(body.session_id, 'session-42')
  assert.equal(body.system, 'Be brief.')
  assert.equal(body.parameters.max_tokens, 123)
  assert.equal(body.parameters.reasoning_effort, 'high')
  assert.equal(body.parameters.enable_thinking, true)
  assert.equal(body.parameters.context_length, 200000)
  assert.equal(options.modelKey, 'dfmodel')
  assert.equal(options.modelSource, 'system')
  assert.ok(options.signal instanceof AbortSignal)
})

test('stream rejects unsupported efforts and request controls before inference', async () => {
  const runtime = createFakeRuntime()
  const adapter = new QoderAdapter({ runtime })
  await assert.rejects(
    collect(adapter.stream(userRequest({ reasoningEffort: 'xhigh' }))),
    { code: 'UNSUPPORTED_REASONING_EFFORT' },
  )
  await assert.rejects(collect(adapter.stream(userRequest({ temperature: 0.2 }))), { code: 'UNSUPPORTED_OPTION' })
  await assert.rejects(collect(adapter.stream(userRequest({ stop: ['END'] }))), { code: 'UNSUPPORTED_OPTION' })
  await assert.rejects(collect(adapter.stream(userRequest({ maxTokens: 0 }))), { code: 'INVALID_REQUEST' })
  await assert.rejects(collect(adapter.stream(userRequest({ model: 'missing' }))), { code: 'MODEL_NOT_FOUND' })
  await assert.rejects(collect(adapter.stream(userRequest({ provider: 'other' }))), { code: 'NO_ADAPTER' })
  assert.equal(runtime.calls.fetchChat.length, 0)
})

test('stream inlines images through the attachment service and skips offloaded ones', async () => {
  const reads = []
  const attachments = {
    async readImageRequest(ref, target) {
      reads.push({ ref, target })
      return { data: Uint8Array.from([1, 2, 3]), mediaType: ref.mediaType, bytes: 3, width: 8, height: 8 }
    },
  }
  const runtime = createFakeRuntime()
  const adapter = new QoderAdapter({ runtime, resolveAttachments: () => attachments })
  const chunks = await collect(adapter.stream(userRequest({
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: 'Look.' },
        { type: 'image', attachment: { attachmentId: 'sha256:red', mediaType: 'image/png', bytes: 10, width: 8, height: 8, name: 'red.png' } },
        { type: 'image', attachment: { attachmentId: 'sha256:old', mediaType: 'image/png', bytes: 9, width: 8, height: 8, name: 'old.png' }, offloaded: true },
      ],
    }],
  })))
  assert.equal(textOf(chunks), 'Hello')
  assert.equal(reads.length, 1)
  assert.equal(reads[0].ref.attachmentId, 'sha256:red')
  assert.deepEqual(reads[0].target, { width: 8, height: 8, maxImageBytes: 10, imageTargetBytes: 10 })
  const content = runtime.calls.fetchChat[0].body.messages[0].content
  assert.deepEqual(content[1], { type: 'image_url', image_url: { url: 'data:image/png;base64,AQID' } })
  assert.match(content[2].text, /image omitted to fit request image limits; "old\.png" \(sha256:old\)/)
  assert.deepEqual(runtime.calls.fetchChat[0].body.messages[0].contents, content)
})

test('stream reports a missing attachment service and read failures', async () => {
  const runtime = createFakeRuntime()
  const bare = new QoderAdapter({ runtime })
  const withImage = userRequest({
    messages: [{
      role: 'user',
      content: [{ type: 'image', attachment: { attachmentId: 'sha256:red', mediaType: 'image/png', bytes: 10, width: 8, height: 8, name: 'red.png' } }],
    }],
  })
  await assert.rejects(collect(bare.stream(withImage)), { code: 'ATTACHMENT_UNAVAILABLE' })

  const failing = new QoderAdapter({
    runtime,
    resolveAttachments: () => ({ async readImageRequest() { throw new Error('disk unreadable') } }),
  })
  await assert.rejects(
    collect(failing.stream(withImage)),
    error => error.code === 'ATTACHMENT_READ_FAILED'
      && /red\.png/.test(error.message)
      && /disk unreadable/.test(error.message),
  )
  assert.equal(runtime.calls.fetchChat.length, 0)
})

test('stream aborts an in-flight response and dispose cancels active calls', async () => {
  const chatHandler = (_body, options) => new Promise((resolve) => {
    resolve({
      body: new ReadableStream({
        start(controller) {
          options.signal.addEventListener('abort', () => {
            controller.error(Object.assign(new Error('aborted'), { name: 'AbortError' }))
          }, { once: true })
        },
      }),
    })
  })
  const runtime = createFakeRuntime({ chatHandler })
  const adapter = new QoderAdapter({ runtime })
  const controller = new AbortController()
  const pending = collect(adapter.stream(userRequest({ signal: controller.signal })))
  await new Promise(resolve => setTimeout(resolve, 10))
  controller.abort('stop')
  await assert.rejects(pending, { code: 'ABORTED' })
  assert.equal(runtime.calls.fetchChat.length, 1)

  const pendingDispose = collect(adapter.stream(userRequest()))
  await new Promise(resolve => setTimeout(resolve, 10))
  adapter.dispose()
  await assert.rejects(pendingDispose, { code: 'ABORTED' })
  assert.equal(runtime.calls.close, 1)
})
