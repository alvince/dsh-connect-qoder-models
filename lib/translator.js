/**
 * Translates qoderclicn stream-json records into DeepSeek Harness stream
 * chunks. Text and reasoning are streamed from partial events when present,
 * with completed assistant messages as a fallback.
 */

import { qoderError } from './errors.js'

function nonNegativeInteger(value) {
  return Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0
}

function usageFromSnakeCase(raw) {
  if (!raw || typeof raw !== 'object') return undefined
  const inputTokens = nonNegativeInteger(raw.input_tokens)
  const outputTokens = nonNegativeInteger(raw.output_tokens)
  const cacheReadTokens = nonNegativeInteger(raw.cache_read_input_tokens)
  const cacheWriteTokens = nonNegativeInteger(raw.cache_creation_input_tokens)
  if (inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens === 0) return undefined
  return {
    inputTokens,
    outputTokens,
    ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
  }
}

function usageFromModelUsage(modelUsage) {
  if (!modelUsage || typeof modelUsage !== 'object') return undefined
  let inputTokens = 0
  let outputTokens = 0
  let cacheReadTokens = 0
  let cacheWriteTokens = 0
  for (const entry of Object.values(modelUsage)) {
    if (!entry || typeof entry !== 'object') continue
    inputTokens += nonNegativeInteger(entry.inputTokens)
    outputTokens += nonNegativeInteger(entry.outputTokens)
    cacheReadTokens += nonNegativeInteger(entry.cacheReadInputTokens)
    cacheWriteTokens += nonNegativeInteger(entry.cacheCreationInputTokens)
  }
  if (inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens === 0) return undefined
  return {
    inputTokens,
    outputTokens,
    ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
  }
}

/**
 * Map a qoderclicn stop reason to the Harness finish vocabulary.
 * @param {string | undefined} stopReason - Provider stop reason.
 * @returns {{kind: string}} Harness finish reason.
 */
export function finishReasonFor(stopReason) {
  if (stopReason === 'max_tokens' || stopReason === 'max_output_tokens' || stopReason === 'length') {
    return { kind: 'max-tokens' }
  }
  return { kind: 'stop' }
}

/**
 * Create a result failure for an unsuccessful qoderclicn result record.
 * @param {object} record - Result record from qoderclicn.
 * @returns {Error} Error with a stable failure code.
 */
export function resultError(record) {
  const subtype = typeof record?.subtype === 'string' && record.subtype.length > 0
    ? record.subtype
    : 'error'
  const detail = typeof record?.result === 'string' && record.result.trim().length > 0
    ? record.result.trim()
    : typeof record?.error === 'string' && record.error.trim().length > 0
      ? record.error.trim()
      : undefined
  const message = detail === undefined
    ? `qoderclicn returned ${subtype}`
    : detail
  return qoderError(message, 'QODER_ERROR')
}

export class QoderStreamTranslator {
  constructor() {
    this.nextIndex = 0
    this.blocks = new Map()
    this.sawStreamEvents = false
    this.usage = undefined
    this.result = undefined
    this.error = undefined
    this.lastStopReason = undefined
    this.permissionDenied = undefined
  }

  allocateIndex() {
    const index = this.nextIndex
    this.nextIndex += 1
    return index
  }

  observeUsage(rawUsage, modelUsage) {
    const usage = usageFromSnakeCase(rawUsage) ?? usageFromModelUsage(modelUsage)
    if (usage !== undefined) this.usage = usage
  }

  closeOpenBlocks(chunks) {
    for (const block of this.blocks.values()) {
      if (block.closed) continue
      block.closed = true
      chunks.push({
        type: 'block-end',
        index: block.index,
        block: block.type === 'text'
          ? { type: 'text', text: block.text }
          : { type: 'reasoning', text: block.text },
      })
    }
  }

  pushStreamEvent(event, chunks) {
    if (!event || typeof event !== 'object') return
    if (event.type === 'message_start') {
      this.sawStreamEvents = true
      this.closeOpenBlocks(chunks)
      this.blocks.clear()
      this.observeUsage(event.message?.usage)
      return
    }

    if (event.type === 'content_block_start') {
      const contentBlock = event.content_block
      if (!contentBlock || typeof contentBlock !== 'object') return
      if (contentBlock.type !== 'text' && contentBlock.type !== 'thinking') return
      const type = contentBlock.type === 'text' ? 'text' : 'reasoning'
      const block = {
        index: this.allocateIndex(),
        type,
        text: '',
        closed: false,
      }
      this.blocks.set(event.index, block)
      chunks.push({ type: 'block-start', index: block.index, blockType: type })
      const initial = type === 'text' ? contentBlock.text : contentBlock.thinking
      if (typeof initial === 'string' && initial.length > 0) {
        block.text += initial
        chunks.push({
          type: type === 'text' ? 'text-delta' : 'reasoning-delta',
          index: block.index,
          text: initial,
        })
      }
      return
    }

    if (event.type === 'content_block_delta') {
      const block = this.blocks.get(event.index)
      if (!block || block.closed) return
      const delta = event.delta
      if (!delta || typeof delta !== 'object') return
      if (block.type === 'text' && delta.type === 'text_delta' && typeof delta.text === 'string') {
        block.text += delta.text
        chunks.push({ type: 'text-delta', index: block.index, text: delta.text })
      } else if (block.type === 'reasoning' && delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
        block.text += delta.thinking
        chunks.push({ type: 'reasoning-delta', index: block.index, text: delta.thinking })
      }
      return
    }

    if (event.type === 'content_block_stop') {
      const block = this.blocks.get(event.index)
      if (!block || block.closed) return
      block.closed = true
      chunks.push({
        type: 'block-end',
        index: block.index,
        block: block.type === 'text'
          ? { type: 'text', text: block.text }
          : { type: 'reasoning', text: block.text },
      })
      return
    }

    if (event.type === 'message_delta') {
      this.observeUsage(event.usage)
      if (typeof event.delta?.stop_reason === 'string') this.lastStopReason = event.delta.stop_reason
      return
    }

    if (event.type === 'message_stop') {
      this.closeOpenBlocks(chunks)
    }
  }

  pushAssistant(record, chunks) {
    this.observeUsage(record.message?.usage)
    if (this.sawStreamEvents) return
    const content = Array.isArray(record.message?.content) ? record.message.content : []
    for (const block of content) {
      if (!block || typeof block !== 'object') continue
      if (block.type === 'text' && typeof block.text === 'string') {
        const index = this.allocateIndex()
        chunks.push({ type: 'block-start', index, blockType: 'text' })
        if (block.text.length > 0) chunks.push({ type: 'text-delta', index, text: block.text })
        chunks.push({ type: 'block-end', index, block: { type: 'text', text: block.text } })
      } else if (block.type === 'thinking' && typeof block.thinking === 'string') {
        const index = this.allocateIndex()
        chunks.push({ type: 'block-start', index, blockType: 'reasoning' })
        if (block.thinking.length > 0) chunks.push({ type: 'reasoning-delta', index, text: block.thinking })
        chunks.push({ type: 'block-end', index, block: { type: 'reasoning', text: block.thinking } })
      }
    }
  }

  pushResult(record) {
    this.observeUsage(record.usage, record.modelUsage)
    const stopReason = typeof record.stop_reason === 'string'
      ? record.stop_reason
      : this.lastStopReason
    this.result = {
      subtype: record.subtype,
      is_error: record.is_error === true,
      result: typeof record.result === 'string' ? record.result : '',
      stop_reason: stopReason,
    }
    if (this.result.is_error || (typeof record.subtype === 'string' && record.subtype !== 'success')) {
      this.error = resultError(record)
    }
  }

  /**
   * Consume one qoderclicn record and return the chunks it produced.
   * @param {object} record - Parsed qoderclicn stream-json record.
   * @returns {object[]} Harness StreamChunk values.
   */
  push(record) {
    const chunks = []
    if (!record || typeof record !== 'object') return chunks
    if (record.type === 'stream_event') this.pushStreamEvent(record.event, chunks)
    else if (record.type === 'assistant') this.pushAssistant(record, chunks)
    else if (record.type === 'result') this.pushResult(record)
    else if (record.type === 'system' && record.subtype === 'permission_denied') {
      this.permissionDenied = record
    }
    return chunks
  }
}
