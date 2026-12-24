import assert from 'node:assert/strict'
import test from 'node:test'
import { finishReasonFor, QoderStreamTranslator } from '../lib/translator.js'

const zeroUsage = {
  input_tokens: 0,
  output_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
}

function pushRecord(translator, record) {
  return translator.push(record)
}

function pushStream(translator, event) {
  return pushRecord(translator, { type: 'stream_event', event })
}

test('partial stream events create reasoning and text blocks once', () => {
  const translator = new QoderStreamTranslator()
  const chunks = []
  chunks.push(...pushStream(translator, { type: 'message_start', message: { usage: zeroUsage } }))
  chunks.push(...pushStream(translator, {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'thinking', thinking: '' },
  }))
  chunks.push(...pushStream(translator, {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'thinking_delta', thinking: 'Think.' },
  }))
  chunks.push(...pushStream(translator, { type: 'content_block_stop', index: 0 }))
  chunks.push(...pushStream(translator, {
    type: 'content_block_start',
    index: 1,
    content_block: { type: 'text', text: '' },
  }))
  chunks.push(...pushStream(translator, {
    type: 'content_block_delta',
    index: 1,
    delta: { type: 'text_delta', text: 'Hello' },
  }))
  chunks.push(...pushStream(translator, { type: 'content_block_stop', index: 1 }))
  const duplicates = pushRecord(translator, {
    type: 'assistant',
    message: {
      content: [
        { type: 'thinking', thinking: 'Think.' },
        { type: 'text', text: 'Hello' },
      ],
      usage: zeroUsage,
    },
  })
  assert.deepEqual(duplicates, [])

  assert.deepEqual(chunks, [
    { type: 'block-start', index: 0, blockType: 'reasoning' },
    { type: 'reasoning-delta', index: 0, text: 'Think.' },
    { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'Think.' } },
    { type: 'block-start', index: 1, blockType: 'text' },
    { type: 'text-delta', index: 1, text: 'Hello' },
    { type: 'block-end', index: 1, block: { type: 'text', text: 'Hello' } },
  ])
})

test('a second streamed message receives fresh sequential block indexes', () => {
  const translator = new QoderStreamTranslator()
  pushStream(translator, { type: 'message_start', message: { usage: zeroUsage } })
  pushStream(translator, {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'text', text: '' },
  })
  pushStream(translator, {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'text_delta', text: 'First' },
  })
  pushStream(translator, { type: 'content_block_stop', index: 0 })
  pushStream(translator, { type: 'message_stop' })

  pushStream(translator, { type: 'message_start', message: { usage: zeroUsage } })
  const chunks = pushStream(translator, {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'text', text: '' },
  })
  assert.deepEqual(chunks, [{ type: 'block-start', index: 1, blockType: 'text' }])
})

test('assistant records are used as a fallback when partial events are absent', () => {
  const translator = new QoderStreamTranslator()
  const chunks = translator.push({
    type: 'assistant',
    message: {
      content: [
        { type: 'thinking', thinking: 'Plan.' },
        { type: 'text', text: 'Answer.' },
        { type: 'tool_use', name: 'mcp_call', input: {} },
      ],
    },
  })
  assert.deepEqual(chunks, [
    { type: 'block-start', index: 0, blockType: 'reasoning' },
    { type: 'reasoning-delta', index: 0, text: 'Plan.' },
    { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'Plan.' } },
    { type: 'block-start', index: 1, blockType: 'text' },
    { type: 'text-delta', index: 1, text: 'Answer.' },
    { type: 'block-end', index: 1, block: { type: 'text', text: 'Answer.' } },
  ])
})

test('usage falls back to modelUsage and ignores all-zero counters', () => {
  const translator = new QoderStreamTranslator()
  translator.push({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'ok',
    stop_reason: 'end_turn',
    usage: zeroUsage,
    modelUsage: {
      fake: {
        inputTokens: 11,
        outputTokens: 7,
        cacheReadInputTokens: 2,
        cacheCreationInputTokens: 1,
      },
    },
  })
  assert.deepEqual(translator.usage, {
    inputTokens: 11,
    outputTokens: 7,
    cacheReadTokens: 2,
    cacheWriteTokens: 1,
  })
})

test('result errors become a stable Qoder failure', () => {
  const translator = new QoderStreamTranslator()
  translator.push({
    type: 'result',
    subtype: 'error_during_execution',
    is_error: true,
    result: 'login expired',
  })
  assert.equal(translator.error?.message, 'login expired')
  assert.equal(translator.error?.code, 'QODER_ERROR')
  assert.equal(translator.result?.is_error, true)
})

test('finishReasonFor maps token limits and defaults to stop', () => {
  assert.deepEqual(finishReasonFor('max_tokens'), { kind: 'max-tokens' })
  assert.deepEqual(finishReasonFor('max_output_tokens'), { kind: 'max-tokens' })
  assert.deepEqual(finishReasonFor('end_turn'), { kind: 'stop' })
  assert.deepEqual(finishReasonFor(undefined), { kind: 'stop' })
})
