import assert from 'node:assert/strict'
import test from 'node:test'
import { buildQoderPrompt, normalizeMessages, splitSystemPrompt } from '../lib/prompt.js'

function text(value) {
  return { type: 'text', text: value }
}

test('splitSystemPrompt combines request text and leading system messages', () => {
  const result = splitSystemPrompt({
    system: 'Request instructions',
    messages: [
      { role: 'system', content: [text('Leading A')] },
      { role: 'system', content: [text('Leading B')] },
      { role: 'user', content: [text('Hello')] },
    ],
  })
  assert.equal(result.systemPrompt, 'Request instructions\n\nLeading A\n\nLeading B')
  assert.equal(result.rest.length, 1)
  assert.equal(result.rest[0].role, 'user')
})

test('normalizeMessages preserves tool calls, results, and errors', () => {
  const normalized = normalizeMessages([
    { role: 'developer', content: [text('Use the workspace.'), { type: 'tool-addition', toolName: 'echo_text' }] },
    { role: 'user', content: [text('Run echo_text.'), { type: 'image', attachment: { name: 'shot.png' } }] },
    {
      role: 'assistant',
      content: [
        { type: 'reasoning', text: 'Hidden chain.' },
        text('Calling it now.'),
        { type: 'tool-call', id: 'call_1', name: 'echo_text', arguments: '{"text":"hello"}' },
      ],
    },
    { role: 'system', content: [text('Reminder.')] },
    {
      role: 'tool',
      source: { kind: 'tool', callId: 'call_1' },
      toolCallId: 'call_1',
      isError: true,
      content: [text('ECHO: hello')],
    },
  ])

  assert.deepEqual(normalized, [
    { role: 'system', content: 'Use the workspace.' },
    { role: 'user', content: 'Run echo_text.\n[image: shot.png]' },
    {
      role: 'assistant',
      content: 'Calling it now.',
      tool_calls: [{
        id: 'call_1',
        type: 'function',
        function: { name: 'echo_text', arguments: '{"text":"hello"}' },
      }],
    },
    { role: 'system', content: 'Reminder.' },
    {
      role: 'tool',
      tool_call_id: 'call_1',
      name: 'echo_text',
      content: 'ECHO: hello',
      is_error: true,
    },
  ])
})

test('buildQoderPrompt serializes the conversation and mentions tools only when present', () => {
  const withoutTools = buildQoderPrompt({
    system: 'Be concise.',
    messages: [{ role: 'user', content: [text('Hi')] }],
  })
  assert.match(withoutTools.systemPrompt, /Be concise\./)
  assert.match(withoutTools.systemPrompt, /DeepSeek Harness model bridge/)
  assert.doesNotMatch(withoutTools.systemPrompt, /MCP server "dsh"/)
  assert.match(withoutTools.promptText, /"role":"user","content":"Hi"/)

  const withTools = buildQoderPrompt({
    system: 'Be concise.',
    messages: [{ role: 'user', content: [text('Hi')] }],
    tools: [
      { name: 'echo_text', description: 'Echo', parameters: { type: 'object' } },
      { name: 'deferred_tool', description: 'Later', parameters: { type: 'object' }, deferLoading: true },
    ],
  })
  assert.match(withTools.systemPrompt, /MCP server "dsh"/)
  assert.match(withTools.systemPrompt, /mcp__dsh__<tool>/)
})

test('buildQoderPrompt omits the tools note for deferred-only tools', () => {
  const built = buildQoderPrompt({
    messages: [{ role: 'user', content: [text('Hi')] }],
    tools: [{ name: 'deferred_tool', description: 'Later', parameters: { type: 'object' }, deferLoading: true }],
  })
  assert.doesNotMatch(built.systemPrompt, /MCP server "dsh"/)
})
