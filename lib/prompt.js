/**
 * Converts a DeepSeek Harness model request into the system file and prompt
 * delivered to qoderclicn. The transcript is serialized as JSON so tool calls
 * and their results survive each fresh CLI invocation.
 */

const BRIDGE_HEADER = '[DeepSeek Harness model bridge]'

function joinTextBlocks(content, separator = '\n\n') {
  if (!Array.isArray(content)) return ''
  return content
    .filter(block => block && block.type === 'text' && typeof block.text === 'string' && block.text.length > 0)
    .map(block => block.text)
    .join(separator)
}

function contentToText(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    else if (block.type === 'image') {
      const name = block.attachment?.name
      parts.push(name ? `[image: ${name}]` : '[image]')
    } else if (block.type === 'file') {
      const name = block.attachment?.name
      parts.push(name ? `[file: ${name}]` : '[file]')
    }
  }
  return parts.filter(part => part.length > 0).join('\n')
}

/**
 * Combine the request-level system prompt with leading system history.
 * @param {object} options - DSH GenerateOptions value.
 * @returns {{systemPrompt: string, rest: object[]}} System text and remaining history.
 */
export function splitSystemPrompt(options) {
  const parts = []
  if (typeof options.system === 'string' && options.system.length > 0) parts.push(options.system)
  const messages = Array.isArray(options.messages) ? options.messages : []
  let index = 0
  while (index < messages.length && messages[index]?.role === 'system') {
    const text = joinTextBlocks(messages[index].content)
    if (text.length > 0) parts.push(text)
    index += 1
  }
  return {
    systemPrompt: parts.join('\n\n'),
    rest: messages.slice(index),
  }
}

function toolCallArguments(rawArguments) {
  if (typeof rawArguments === 'string') return rawArguments
  try {
    return JSON.stringify(rawArguments ?? {})
  } catch {
    return '{}'
  }
}

/**
 * Convert DSH history messages into a compact assistant/transcript vocabulary.
 * @param {object[]} messages - History messages after the leading system block.
 * @returns {object[]} Normalized messages for the prompt JSON payload.
 */
export function normalizeMessages(messages) {
  const normalized = []
  const toolNames = new Map()

  for (const message of messages) {
    if (!message || typeof message !== 'object') continue
    if (message.role === 'system' || message.role === 'developer') {
      const text = joinTextBlocks(message.content)
      if (text.length > 0) normalized.push({ role: 'system', content: text })
      continue
    }

    if (message.role === 'assistant') {
      const content = Array.isArray(message.content) ? message.content : []
      const text = joinTextBlocks(content)
      const toolCalls = []
      for (const block of content) {
        if (!block || block.type !== 'tool-call') continue
        if (typeof block.id === 'string' && typeof block.name === 'string') {
          toolNames.set(block.id, block.name)
        }
        toolCalls.push({
          id: block.id,
          type: 'function',
          function: {
            name: block.name,
            arguments: toolCallArguments(block.arguments),
          },
        })
      }
      if (text.length === 0 && toolCalls.length === 0) continue
      normalized.push({
        role: 'assistant',
        content: text,
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      })
      continue
    }

    if (message.role === 'tool') {
      const content = contentToText(message.content)
      const name = typeof message.toolCallId === 'string' ? toolNames.get(message.toolCallId) : undefined
      normalized.push({
        role: 'tool',
        tool_call_id: message.toolCallId,
        ...(name === undefined ? {} : { name }),
        content: content.length > 0 ? content : '(no output)',
        ...(message.isError === true ? { is_error: true } : {}),
      })
      continue
    }

    if (message.role === 'user') {
      normalized.push({
        role: 'user',
        content: contentToText(message.content),
      })
    }
  }

  return normalized
}

function buildBridgeNote(hasTools) {
  const base = `${BRIDGE_HEADER}\n` +
    'You are serving as the model backend for one DeepSeek Harness session. ' +
    'Treat the DeepSeek Harness instructions above and the conversation in the user message as authoritative, ' +
    'and produce only the next assistant message. Do not mention this bridge wrapper in the reply.'
  if (!hasTools) return base
  return `${base}\nDeepSeek Harness exposes its tools through the MCP server "dsh". ` +
    'When a tool is needed, use mcp_get and mcp_call with the mcp__dsh__<tool> names. ' +
    'The harness executes each tool call and returns its result in the next request. ' +
    'Do not use Qoder\'s own tools.'
}

/**
 * Build the system prompt and user prompt for one qoderclicn call.
 * @param {object} options - DSH GenerateOptions value.
 * @returns {{systemPrompt: string, promptText: string, messages: object[]}} Prompt inputs.
 */
export function buildQoderPrompt(options) {
  const split = splitSystemPrompt(options)
  const messages = normalizeMessages(split.rest)
  const hasTools = Array.isArray(options.tools)
    && options.tools.some(tool => tool && tool.deferLoading !== true)
  const systemPrompt = [split.systemPrompt, buildBridgeNote(hasTools)]
    .filter(part => part.length > 0)
    .join('\n\n')
  const payload = JSON.stringify({ messages })
  const promptText = [
    'Continue the conversation below as the assistant. The final entries are the most recent context. ' +
      'Produce only the next assistant message; do not repeat or summarize earlier messages.',
    '',
    '<conversation>',
    payload,
    '</conversation>',
    '',
    'Produce the next assistant message now.',
  ].join('\n')
  return { systemPrompt, promptText, messages }
}
