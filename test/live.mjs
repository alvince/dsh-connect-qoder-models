/**
 * Optional live smoke test against the signed-in local qoderclicn account.
 * It fetches the real model catalog and sends one short direct model request,
 * which consumes a small amount of Qoder quota.
 */

import assert from 'node:assert/strict'
import { QoderAdapter } from '../lib/adapter.js'

const adapter = new QoderAdapter()
try {
  const models = await adapter.listModels('qoder')
  assert.ok(models.length > 0, 'the Qoder model catalog returned no models')
  console.log(`models: ${models.length} (${models.slice(0, 4).map(model => model.name).join(', ')}, ...)`)

  const model = models.find(entry => entry.name === 'DeepSeek-Flash') ?? models[0]
  const resolved = await adapter.resolveModel('qoder', model.id)
  const effort = resolved.reasoning?.efforts.find(entry => entry.id === 'high')?.id
  console.log(`resolved: ${resolved.id} (${resolved.name}), context=${resolved.context.contextWindow}, effort=${effort ?? 'provider default'}`)

  let text = ''
  let finish
  let usage
  for await (const chunk of adapter.stream({
    provider: 'qoder',
    model: resolved.id,
    ...(effort === undefined ? {} : { reasoningEffort: effort }),
    maxTokens: 128,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply with exactly: QODER_LIVE_OK' }] }],
  })) {
    if (chunk.type === 'text-delta') text += chunk.text
    else if (chunk.type === 'finish') finish = chunk.reason.kind
    else if (chunk.type === 'usage') usage = chunk.usage
  }
  assert.match(text, /QODER_LIVE_OK/)
  assert.equal(finish, 'stop')
  console.log(`text: ${JSON.stringify(text.trim())}`)
  console.log(`usage: ${JSON.stringify(usage)}`)
  console.log('live smoke ok')
} finally {
  adapter.dispose()
}
