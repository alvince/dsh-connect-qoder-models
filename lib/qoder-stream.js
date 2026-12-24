/**
 * Translates the Qoder gateway's Server-Sent Events into DeepSeek Harness
 * stream chunks. Gateway frames wrap OpenAI-style chat completion chunks in a
 * status envelope; tool calls arrive through incremental delta fragments.
 */

import { randomUUID } from 'node:crypto'
import { qoderError } from './errors.js'

function nonNegativeInteger(value) {
  return Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0
}

/**
 * Convert gateway OpenAI-style usage counters into DSH TokenUsage.
 * @param {object} raw - Gateway usage object.
 * @returns {object | undefined} DSH TokenUsage when any count is nonzero.
 */
export function usageFromGateway(raw) {
  if (!raw || typeof raw !== 'object') return undefined
  const promptTokens = nonNegativeInteger(raw.prompt_tokens)
  const completionTokens = nonNegativeInteger(raw.completion_tokens)
  const cachedTokens = nonNegativeInteger(raw.prompt_tokens_details?.cached_tokens)
  const reasoningTokens = nonNegativeInteger(raw.completion_tokens_details?.reasoning_tokens)
  if (promptTokens + completionTokens + cachedTokens + reasoningTokens === 0) return undefined
  const usage = {
    inputTokens: Math.max(0, promptTokens - cachedTokens),
    outputTokens: completionTokens,
  }
  if (cachedTokens > 0) usage.cacheReadTokens = cachedTokens
  if (reasoningTokens > 0) usage.reasoningTokens = reasoningTokens
  if (Number.isFinite(raw.total_tokens) && raw.total_tokens >= 0) usage.totalTokens = Math.trunc(raw.total_tokens)
  return usage
}

/**
 * Map an OpenAI-style finish_reason to the Harness finish vocabulary.
 * @param {string | undefined} reason - Gateway finish reason.
 * @returns {{kind: string}} DSH finish reason.
 */
export function finishReasonForGateway(reason) {
  if (reason === 'tool_calls' || reason === 'function_call') return { kind: 'tool-calls' }
  if (reason === 'length' || reason === 'max_tokens' || reason === 'max_output_tokens') return { kind: 'max-tokens' }
  return { kind: 'stop' }
}

/**
 * Incrementally translate OpenAI-style chat completion chunks to DSH chunks.
 */
export class RemoteChatTranslator {
  constructor() {
    this.nextIndex = 0
    this.blocks = []
    this.activeReasoning = undefined
    this.activeText = undefined
    this.toolBlocks = new Map()
    this.usage = undefined
    this.rawFinishReason = undefined
  }

  allocateIndex() {
    const index = this.nextIndex
    this.nextIndex += 1
    return index
  }

  openBlock(kind) {
    const block = { kind, index: this.allocateIndex(), text: '', closed: false }
    this.blocks.push(block)
    return block
  }

  closeReasoning(chunks) {
    const block = this.activeReasoning
    if (block === undefined || block.closed) return
    block.closed = true
    chunks.push({ type: 'block-end', index: block.index, block: { type: 'reasoning', text: block.text } })
    this.activeReasoning = undefined
  }

  closeText(chunks) {
    const block = this.activeText
    if (block === undefined || block.closed) return
    block.closed = true
    chunks.push({ type: 'block-end', index: block.index, block: { type: 'text', text: block.text } })
    this.activeText = undefined
  }

  pushDelta(delta, chunks) {
    if (typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0) {
      if (this.activeReasoning === undefined || this.activeReasoning.closed) {
        const block = this.openBlock('reasoning')
        this.activeReasoning = block
        chunks.push({ type: 'block-start', index: block.index, blockType: 'reasoning' })
      }
      this.activeReasoning.text += delta.reasoning_content
      chunks.push({ type: 'reasoning-delta', index: this.activeReasoning.index, text: delta.reasoning_content })
    }
    if (typeof delta.content === 'string' && delta.content.length > 0) {
      this.closeReasoning(chunks)
      if (this.activeText === undefined || this.activeText.closed) {
        const block = this.openBlock('text')
        this.activeText = block
        chunks.push({ type: 'block-start', index: block.index, blockType: 'text' })
      }
      this.activeText.text += delta.content
      chunks.push({ type: 'text-delta', index: this.activeText.index, text: delta.content })
    }
    if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) {
      this.closeReasoning(chunks)
      this.closeText(chunks)
      this.pushToolCallDeltas(delta.tool_calls, chunks)
    }
  }

  pushToolCallDeltas(toolCallDeltas, chunks) {
    for (const toolDelta of toolCallDeltas) {
      if (!toolDelta || typeof toolDelta !== 'object') continue
      const toolIndex = Number.isInteger(toolDelta.index) ? toolDelta.index : this.toolBlocks.size
      let block = this.toolBlocks.get(toolIndex)
      if (block === undefined) {
        block = {
          kind: 'tool-call',
          index: this.allocateIndex(),
          id: typeof toolDelta.id === 'string' && toolDelta.id.length > 0 ? toolDelta.id : `qoder_${randomUUID()}`,
          generatedId: !(typeof toolDelta.id === 'string' && toolDelta.id.length > 0),
          name: '',
          arguments: '',
          closed: false,
        }
        this.toolBlocks.set(toolIndex, block)
        this.blocks.push(block)
        chunks.push({ type: 'block-start', index: block.index, blockType: 'tool-call' })
      }
      if (block.generatedId && typeof toolDelta.id === 'string' && toolDelta.id.length > 0) {
        block.id = toolDelta.id
        block.generatedId = false
      }
      const fn = toolDelta.function
      let argumentsDelta = ''
      if (fn && typeof fn === 'object') {
        if (typeof fn.name === 'string' && fn.name.length > 0) block.name = fn.name
        if (typeof fn.arguments === 'string') {
          argumentsDelta = fn.arguments
          block.arguments += fn.arguments
        }
      }
      if (block.name.length > 0 || argumentsDelta.length > 0) {
        chunks.push({
          type: 'tool-call-delta',
          index: block.index,
          id: block.id,
          ...(block.name.length > 0 ? { name: block.name } : {}),
          argumentsDelta,
        })
      }
    }
  }

  /**
   * Consume one parsed chat completion chunk.
   * @param {object} chunk - Gateway chunk inside an envelope body.
   * @returns {object[]} DSH StreamChunk values produced so far.
   */
  pushChunk(chunk) {
    const chunks = []
    if (!chunk || typeof chunk !== 'object') return chunks
    if (chunk.usage && typeof chunk.usage === 'object') {
      const usage = usageFromGateway(chunk.usage)
      if (usage !== undefined) this.usage = usage
    }
    const choices = Array.isArray(chunk.choices) ? chunk.choices : []
    for (const choice of choices) {
      if (!choice || typeof choice !== 'object') continue
      if (choice.delta && typeof choice.delta === 'object') this.pushDelta(choice.delta, chunks)
      if (typeof choice.finish_reason === 'string' && choice.finish_reason.length > 0) {
        this.rawFinishReason = choice.finish_reason
      }
    }
    return chunks
  }

  finish() {
    const chunks = []
    for (const block of this.blocks) {
      if (block.closed) continue
      block.closed = true
      if (block.kind === 'reasoning') {
        chunks.push({ type: 'block-end', index: block.index, block: { type: 'reasoning', text: block.text } })
      } else if (block.kind === 'text') {
        chunks.push({ type: 'block-end', index: block.index, block: { type: 'text', text: block.text } })
      } else {
        chunks.push({
          type: 'block-end',
          index: block.index,
          block: { type: 'tool-call', id: block.id, name: block.name, arguments: block.arguments },
        })
      }
    }
    if (this.usage !== undefined) chunks.push({ type: 'usage', usage: this.usage })
    chunks.push({ type: 'finish', reason: finishReasonForGateway(this.rawFinishReason) })
    return chunks
  }
}

/**
 * Read newline-delimited SSE events from a fetch response body stream.
 * @param {ReadableStream<Uint8Array>} stream - Response body stream.
 * @returns {AsyncGenerator<{event: string, data: string}>} SSE events.
 */
export async function* readSseEvents(stream) {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let eventName = ''
  let dataLines = []
  let finished = false

  function handleLine(line) {
    if (line.endsWith('\r')) line = line.slice(0, -1)
    if (line === '') {
      if (dataLines.length === 0 && eventName.length === 0) return undefined
      const event = { event: eventName, data: dataLines.join('\n') }
      eventName = ''
      dataLines = []
      return event
    }
    if (line.startsWith(':')) return undefined
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'event') eventName = value
    else if (field === 'data') dataLines.push(value)
    return undefined
  }

  try {
    while (true) {
      const result = await reader.read()
      if (result.done) {
        finished = true
        break
      }
      buffer += decoder.decode(result.value, { stream: true })
      let newline = buffer.indexOf('\n')
      while (newline !== -1) {
        const event = handleLine(buffer.slice(0, newline))
        buffer = buffer.slice(newline + 1)
        if (event !== undefined) yield event
        newline = buffer.indexOf('\n')
      }
    }
    buffer += decoder.decode()
    if (buffer.length > 0) {
      const event = handleLine(buffer)
      if (event !== undefined) yield event
    }
    if (dataLines.length > 0 || eventName.length > 0) {
      yield { event: eventName, data: dataLines.join('\n') }
    }
  } finally {
    if (!finished) {
      try {
        await reader.cancel()
      } catch {
        // The stream may already be closed by abort or network failure.
      }
    }
    reader.releaseLock()
  }
}

function invalidStream() {
  return qoderError('Qoder returned an invalid streaming response', 'QODER_INVALID_STREAM')
}

/**
 * Unwrap one gateway SSE data string into a chat chunk, completion, or skip.
 * @param {string} data - SSE data payload.
 * @returns {{kind: 'ignore' | 'done' | 'chunk', value?: object}} Unwrapped payload.
 */
export function unwrapRemoteEvent(data) {
  const trimmed = String(data ?? '').trim()
  if (trimmed.length === 0) return { kind: 'ignore' }
  if (trimmed === '[DONE]') return { kind: 'done' }
  if (trimmed.startsWith('[NOTIFICATIONS]#')) return { kind: 'ignore' }
  let value
  try {
    value = JSON.parse(trimmed)
  } catch {
    throw invalidStream()
  }
  if (value === null || typeof value !== 'object') return { kind: 'ignore' }
  if (typeof value.body === 'string' && value.statusCodeValue !== undefined) {
    const status = Number(value.statusCodeValue)
    if (Number.isFinite(status) && status !== 200) {
      const detail = value.body.trim().slice(0, 500)
      throw qoderError(
        `Qoder inference failed with status ${String(value.statusCodeValue)}${detail.length > 0 ? `: ${detail}` : ''}`,
        'QODER_INFERENCE_FAILED',
      )
    }
    const inner = value.body.trim()
    if (inner.length === 0) return { kind: 'ignore' }
    if (inner === '[DONE]') return { kind: 'done' }
    if (inner.startsWith('[NOTIFICATIONS]#')) return { kind: 'ignore' }
    try {
      value = JSON.parse(inner)
    } catch {
      throw invalidStream()
    }
    if (value === null || typeof value !== 'object') return { kind: 'ignore' }
  }
  if (value.error !== undefined || (value.code !== undefined
    && String(value.code) !== '0' && String(value.code) !== '200' && value.choices === undefined)) {
    const error = value.error && typeof value.error === 'object' ? value.error : value
    const message = typeof error.message === 'string' && error.message.length > 0
      ? error.message
      : 'Qoder inference reported an error'
    throw qoderError(message, 'QODER_INFERENCE_FAILED')
  }
  return { kind: 'chunk', value }
}

/**
 * Translate a gateway SSE body stream into DSH stream chunks.
 * @param {ReadableStream<Uint8Array>} stream - Fetch response body stream.
 * @returns {AsyncGenerator<object>} DSH StreamChunk values.
 */
export async function* translateRemoteChatStream(stream) {
  const translator = new RemoteChatTranslator()
  for await (const event of readSseEvents(stream)) {
    const outcome = unwrapRemoteEvent(event.data)
    if (outcome.kind === 'ignore') continue
    if (outcome.kind === 'done') break
    for (const chunk of translator.pushChunk(outcome.value)) yield chunk
  }
  for (const chunk of translator.finish()) yield chunk
}
