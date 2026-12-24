import assert from 'node:assert/strict'
import test from 'node:test'
import { buildRemoteChatRequest } from '../lib/qoder-request.js'

const visionModel = {
  key: 'dfmodel', name: 'DeepSeek-Flash', vision: true, isReasoning: false,
  maxInputTokens: 180000, efforts: [{ id: 'none' }, { id: 'low' }, { id: 'high' }, { id: 'max' }],
}

const textModel = {
  key: 'gmodel', name: 'GLM-5.4', vision: false, isReasoning: true,
  maxInputTokens: 180000, efforts: [{ id: 'high' }],
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

test('builds a text request with system prompt, tools, identifiers, and default parameters', async () => {
  const options = {
    provider: 'qoder',
    model: 'dfmodel',
    system: 'Be concise.',
    sessionId: 'session-1',
    maxTokens: 123,
    messages: [
      { role: 'system', content: [{ type: 'text', text: 'Lead system.' }] },
      { role: 'user', content: [{ type: 'text', text: 'Hi' }] },
    ],
    tools: [
      {
        name: 'echo_text',
        description: 'Echo text back',
        parameters: { type: 'object', properties: { text: { type: 'string' } } },
      },
      { name: 'deferred_tool', description: 'Loaded later', parameters: {}, deferLoading: true },
    ],
  }
  const body = await buildRemoteChatRequest(options, {
    model: visionModel,
    contextWindow: 200000,
    resolveImage: async () => { throw new Error('no image expected') },
  })

  assert.match(body.request_id, uuidPattern)
  assert.equal(body.chat_record_id, body.request_id)
  assert.equal(body.request_set_id, body.request_id)
  assert.equal(body.session_id, 'session-1')
  assert.equal(body.stream, true)
  assert.equal(body.chat_task, 'FREE_INPUT')
  assert.equal(body.is_reply, true)
  assert.equal(body.is_retry, false)
  assert.equal(body.source, 1)
  assert.equal(body.version, '3')
  assert.equal(body.agent_id, 'agent_common')
  assert.equal(body.aliyun_user_type, '')
  assert.equal(body.task_id, 'common')
  assert.equal(body.system, 'Be concise.\n\nLead system.')
  assert.deepEqual(body.messages, [{ role: 'user', content: 'Hi' }])
  assert.deepEqual(body.tools, [{
    type: 'function',
    function: {
      name: 'echo_text',
      description: 'Echo text back',
      parameters: { type: 'object', properties: { text: { type: 'string' } } },
    },
  }])
  assert.deepEqual(body.parameters, { max_tokens: 123, context_length: 200000 })
  assert.deepEqual(body.model_config, {
    key: 'dfmodel',
    display_name: 'DeepSeek-Flash',
    model: '',
    is_vl: true,
    is_reasoning: false,
    max_input_tokens: 180000,
    source: 'system',
    format: 'openai',
    api_key: '',
    url: '',
  })
  assert.deepEqual(body.chat_context, {
    text: 'Hi',
    features: [],
    extra: { context: [], modelConfig: { key: 'dfmodel', is_reasoning: false }, originalContent: 'Hi' },
    chatPrompt: '',
    imageUrls: null,
  })
  assert.equal('custom_model' in body, false)
  assert.equal('patches' in body, false)
})

test('maps reasoning effort selection and falls back to default max tokens', async () => {
  const build = (reasoningEffort) => buildRemoteChatRequest({
    provider: 'qoder', model: 'gmodel', reasoningEffort,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
  }, { model: textModel, contextWindow: 400000, resolveImage: async () => { throw new Error('unexpected') } })

  const high = await build('high')
  assert.deepEqual(high.parameters, {
    max_tokens: 8192, context_length: 400000, reasoning_effort: 'high', enable_thinking: true,
  })
  assert.equal(high.chat_context.extra.modelConfig.is_reasoning, true)

  const none = await build('none')
  assert.equal(none.parameters.reasoning_effort, 'none')
  assert.equal(none.parameters.enable_thinking, false)
  assert.equal(none.chat_context.extra.modelConfig.is_reasoning, false)

  const defaults = await build(undefined)
  assert.equal('reasoning_effort' in defaults.parameters, false)
  assert.equal('enable_thinking' in defaults.parameters, false)
  assert.equal(defaults.model_config.is_reasoning, true)
})

test('converts assistant reasoning, tool calls, and tool results into message history', async () => {
  const body = await buildRemoteChatRequest({
    provider: 'qoder', model: 'dfmodel',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'Call echo.' }] },
      {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: 'Plan the call.' },
          { type: 'text', text: 'Calling now.' },
          { type: 'tool-call', id: 'call_1', name: 'echo_text', arguments: { text: 'hello' } },
        ],
      },
      {
        role: 'tool', toolCallId: 'call_1', isError: true,
        content: [{ type: 'text', text: 'ECHO: hello' }],
      },
    ],
  }, { model: visionModel, contextWindow: 200000, resolveImage: async () => { throw new Error('unexpected') } })

  assert.deepEqual(body.messages[1], {
    role: 'assistant',
    content: 'Calling now.',
    reasoning_content: 'Plan the call.',
    tool_calls: [{
      id: 'call_1', type: 'function', function: { name: 'echo_text', arguments: '{"text":"hello"}' },
    }],
  })
  assert.deepEqual(body.messages[2], {
    role: 'tool', tool_call_id: 'call_1', content: 'ECHO: hello', is_error: true,
  })
})

test('inlines retained images as data URLs and keeps placeholders for offloaded images', async () => {
  const reads = []
  const body = await buildRemoteChatRequest({
    provider: 'qoder', model: 'dfmodel',
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: 'Compare.' },
        { type: 'image', attachment: { attachmentId: 'sha256:red', mediaType: 'image/png', bytes: 3, name: 'red.png' } },
        { type: 'image', attachment: { attachmentId: 'sha256:blue', mediaType: 'image/jpeg', bytes: 4 } },
        { type: 'image', attachment: { attachmentId: 'sha256:old', mediaType: 'image/png', bytes: 9, name: 'old.png' }, offloaded: true },
      ],
    }],
  }, {
    model: visionModel,
    contextWindow: 200000,
    resolveImage: async (ref) => {
      reads.push(ref.attachmentId)
      return { mediaType: ref.mediaType, data: ref.attachmentId === 'sha256:red' ? 'AQID' : 'BAUG' }
    },
  })

  assert.deepEqual(reads, ['sha256:red', 'sha256:blue'])
  const message = body.messages[0]
  assert.equal(message.role, 'user')
  assert.ok(Array.isArray(message.content))
  assert.deepEqual(message.contents, message.content)
  assert.deepEqual(message.content.slice(0, 3), [
    { type: 'text', text: 'Compare.' },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,AQID' } },
    { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,BAUG' } },
  ])
  assert.equal(message.content[3].type, 'text')
  assert.match(message.content[3].text, /image omitted to fit request image limits; "old\.png" \(sha256:old\)/)
})

test('replaces images with text when the selected model lacks vision', async () => {
  let reads = 0
  const body = await buildRemoteChatRequest({
    provider: 'qoder', model: 'gmodel',
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: 'Look.' },
        { type: 'image', attachment: { attachmentId: 'sha256:red', mediaType: 'image/png', bytes: 3, name: 'red.png' } },
      ],
    }],
  }, {
    model: textModel,
    contextWindow: 200000,
    resolveImage: async () => { reads += 1; return { mediaType: 'image/png', data: 'AQID' } },
  })
  assert.equal(reads, 0)
  assert.equal(typeof body.messages[0].content, 'string')
  assert.match(body.messages[0].content, /does not support image input/)
})
