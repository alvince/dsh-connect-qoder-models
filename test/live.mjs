/**
 * Optional live smoke test against the signed-in local qoderclicn. It sends a
 * short text request and one fake tool call, which consumes a small amount of
 * Qoder account quota.
 */

import assert from 'node:assert/strict'
import { QoderAdapter } from '../lib/adapter.js'

const adapter = new QoderAdapter()
const models = await adapter.listModels('qoder')
assert.ok(models.length > 0, 'qoderclicn --list-models returned no models')
console.log(`models: ${models.length} (${models.slice(0, 4).map(model => model.id).join(', ')}, ...)`)

let text = ''
for await (const chunk of adapter.stream({
  provider: 'qoder',
  model: models[0].id,
  messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply with exactly: QODER_LIVE_OK' }] }],
})) {
  if (chunk.type === 'text-delta') text += chunk.text
}
assert.match(text, /QODER_LIVE_OK/)
console.log(`text: ${JSON.stringify(text.trim())}`)

const echoTool = {
  name: 'echo_text',
  description: 'Echo the provided text back',
  parameters: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
  },
}
let toolName
let toolArguments
let finish
for await (const chunk of adapter.stream({
  provider: 'qoder',
  model: models[0].id,
  messages: [{
    role: 'user',
    content: [{ type: 'text', text: 'Use the echo_text tool to echo the text live-check, then stop.' }],
  }],
  tools: [echoTool],
})) {
  if (chunk.type === 'block-end' && chunk.block.type === 'tool-call') {
    toolName = chunk.block.name
    toolArguments = chunk.block.arguments
  }
  if (chunk.type === 'finish') finish = chunk.reason.kind
}
assert.equal(toolName, 'echo_text')
assert.deepEqual(JSON.parse(toolArguments), { text: 'live-check' })
assert.equal(finish, 'tool-calls')
console.log(`tool: ${toolName} ${toolArguments}`)
console.log('live smoke ok')
