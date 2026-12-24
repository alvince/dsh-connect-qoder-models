import assert from 'node:assert/strict'
import test from 'node:test'
import {
  finishReasonForGateway,
  RemoteChatTranslator,
  readSseEvents,
  translateRemoteChatStream,
  usageFromGateway,
  unwrapRemoteEvent,
} from '../lib/qoder-stream.js'

function streamFrom(text, chunkSize = 7) {
  const bytes = new TextEncoder().encode(text)
  return new ReadableStream({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        controller.enqueue(bytes.subarray(offset, offset + chunkSize))
      }
      controller.close()
    },
  })
}

async function collect(iterable) {
  const chunks = []
  for await (const chunk of iterable) chunks.push(chunk)
  return chunks
}

test('usageFromGateway maps disjoint token counters and reasoning tokens', () => {
  assert.deepEqual(usageFromGateway({
    prompt_tokens: 36, completion_tokens: 13, total_tokens: 51,
    prompt_tokens_details: { cached_tokens: 0 },
    completion_tokens_details: { reasoning_tokens: 11 },
  }), { inputTokens: 36, outputTokens: 13, reasoningTokens: 11, totalTokens: 51 })
  assert.deepEqual(usageFromGateway({
    prompt_tokens: 234, completion_tokens: 24, total_tokens: 386,
    prompt_tokens_details: { cached_tokens: 128 },
    completion_tokens_details: { reasoning_tokens: 17 },
  }), { inputTokens: 106, outputTokens: 24, cacheReadTokens: 128, reasoningTokens: 17, totalTokens: 386 })
  assert.equal(usageFromGateway({ prompt_tokens: 0, completion_tokens: 0 }), undefined)
  assert.equal(usageFromGateway(null), undefined)
})

test('finishReasonForGateway maps tool calls, length, and stop', () => {
  assert.deepEqual(finishReasonForGateway('tool_calls'), { kind: 'tool-calls' })
  assert.deepEqual(finishReasonForGateway('function_call'), { kind: 'tool-calls' })
  assert.deepEqual(finishReasonForGateway('length'), { kind: 'max-tokens' })
  assert.deepEqual(finishReasonForGateway('stop'), { kind: 'stop' })
  assert.deepEqual(finishReasonForGateway(undefined), { kind: 'stop' })
})

test('RemoteChatTranslator streams reasoning, text, and incremental tool calls', () => {
  const translator = new RemoteChatTranslator()
  const chunks = []
  chunks.push(...translator.pushChunk({ choices: [{ delta: { role: 'assistant', reasoning_content: 'Think' }, index: 0 }] }))
  chunks.push(...translator.pushChunk({ choices: [{ delta: { reasoning_content: ' more.' }, index: 0 }] }))
  chunks.push(...translator.pushChunk({ choices: [{ delta: { content: 'He' }, index: 0 }] }))
  chunks.push(...translator.pushChunk({ choices: [{ delta: { content: 'llo' }, index: 0 }] }))
  chunks.push(...translator.pushChunk({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'echo_text', arguments: '{"te' } }] }, index: 0 }] }))
  chunks.push(...translator.pushChunk({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'xt":"hi"}' } }] }, index: 0 }] }))
  chunks.push(...translator.pushChunk({
    choices: [{ delta: {}, index: 0, finish_reason: 'tool_calls' }],
    usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
  }))
  chunks.push(...translator.finish())

  assert.deepEqual(chunks, [
    { type: 'block-start', index: 0, blockType: 'reasoning' },
    { type: 'reasoning-delta', index: 0, text: 'Think' },
    { type: 'reasoning-delta', index: 0, text: ' more.' },
    { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'Think more.' } },
    { type: 'block-start', index: 1, blockType: 'text' },
    { type: 'text-delta', index: 1, text: 'He' },
    { type: 'text-delta', index: 1, text: 'llo' },
    { type: 'block-end', index: 1, block: { type: 'text', text: 'Hello' } },
    { type: 'block-start', index: 2, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 2, id: 'call_1', name: 'echo_text', argumentsDelta: '{"te' },
    { type: 'tool-call-delta', index: 2, id: 'call_1', name: 'echo_text', argumentsDelta: 'xt":"hi"}' },
    { type: 'block-end', index: 2, block: { type: 'tool-call', id: 'call_1', name: 'echo_text', arguments: '{"text":"hi"}' } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 4, totalTokens: 14 } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ])
})

test('readSseEvents reassembles events split across network chunks', async () => {
  const source = 'event: message\ndata: one\n\ndata: two\ndata: line?\n\n: comment\n\n'
  const events = await collect(readSseEvents(streamFrom(source, 5)))
  assert.deepEqual(events, [
    { event: 'message', data: 'one' },
    { event: '', data: 'two\nline?' },
  ])
})

test('unwrapRemoteEvent handles envelopes, done markers, notifications, and errors', () => {
  assert.deepEqual(unwrapRemoteEvent('[DONE]'), { kind: 'done' })
  assert.deepEqual(unwrapRemoteEvent('[NOTIFICATIONS]#{"notifications":[]}'), { kind: 'ignore' })
  assert.deepEqual(unwrapRemoteEvent(''), { kind: 'ignore' })
  const ok = unwrapRemoteEvent('data:{"statusCodeValue":200,"body":"{\\"choices\\":[{\\"delta\\":{\\"content\\":\\"Hi\\"}}]}"}'.slice(5))
  assert.deepEqual(ok, { kind: 'chunk', value: { choices: [{ delta: { content: 'Hi' } }] } })
  assert.deepEqual(
    unwrapRemoteEvent('{"statusCodeValue":200,"body":"[DONE]"}'),
    { kind: 'done' },
  )
  assert.throws(
    () => unwrapRemoteEvent('{"statusCodeValue":500,"body":"{\\"message\\":\\"boom\\"}"}'),
    error => error.code === 'QODER_INFERENCE_FAILED' && /status 500/.test(error.message),
  )
  assert.throws(
    () => unwrapRemoteEvent('{"statusCodeValue":200,"body":"{\\"code\\":\\"4001\\",\\"message\\":\\"bad model\\"}"}'),
    error => error.code === 'QODER_INFERENCE_FAILED' && /bad model/.test(error.message),
  )
  assert.throws(() => unwrapRemoteEvent('not json'), { code: 'QODER_INVALID_STREAM' })
})

test('translateRemoteChatStream translates a complete enveloped SSE response', async () => {
  const frames = [
    'data:{"statusCodeValue":200,"body":"{\\"choices\\":[{\\"delta\\":{\\"reasoning_content\\":\\"R\\"},\\"index\\":0}]}"}',
    'data:{"statusCodeValue":200,"body":"{\\"choices\\":[{\\"delta\\":{\\"role\\":\\"assistant\\",\\"content\\":\\"Hi\\"},\\"index\\":0}]}"}',
    'data:[NOTIFICATIONS]#{"notifications":[]}',
    'data:{"statusCodeValue":200,"body":"{\\"choices\\":[{\\"delta\\":{},\\"finish_reason\\":\\"stop\\",\\"index\\":0}]}"}',
    'data:{"statusCodeValue":200,"body":"{\\"choices\\":[],\\"usage\\":{\\"prompt_tokens\\":3,\\"completion_tokens\\":2,\\"total_tokens\\":5}}"}',
    'data:{"statusCodeValue":200,"body":"[DONE]"}',
    '',
  ].join('\n\n')
  const chunks = await collect(translateRemoteChatStream(streamFrom(frames + '\n', 11)))
  assert.deepEqual(chunks, [
    { type: 'block-start', index: 0, blockType: 'reasoning' },
    { type: 'reasoning-delta', index: 0, text: 'R' },
    { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'R' } },
    { type: 'block-start', index: 1, blockType: 'text' },
    { type: 'text-delta', index: 1, text: 'Hi' },
    { type: 'block-end', index: 1, block: { type: 'text', text: 'Hi' } },
    { type: 'usage', usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ])
})

test('translateRemoteChatStream surfaces an error status frame', async () => {
  const frames = 'data:{"statusCodeValue":500,"body":"{\\"message\\":\\"upstream failed\\"}"}\n\n'
  await assert.rejects(
    collect(translateRemoteChatStream(streamFrom(frames))),
    error => error.code === 'QODER_INFERENCE_FAILED' && /status 500/.test(error.message),
  )
})
