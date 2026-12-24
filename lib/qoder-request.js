/**
 * Converts DeepSeek Harness generate options into Qoder's remote-chat request
 * body. Images are inlined as data URLs through the DSH attachment service;
 * tools use the OpenAI function-calling vocabulary the gateway accepts.
 */

import { randomUUID } from 'node:crypto'

const DEFAULT_MAX_TOKENS = 8192
const UNSUPPORTED_IMAGE_TEXT = '[Image omitted: the current model does not support image input. Ask the user to switch to a vision-capable model if the image content is needed.]'

function imageIdentity(ref) {
  if (ref?.name === undefined || ref?.name === null) return String(ref?.attachmentId ?? 'unknown')
  return `${JSON.stringify(ref.name)} (${ref.attachmentId})`
}

function omittedImageText(ref) {
  return `[image omitted to fit request image limits; ${imageIdentity(ref)}. No local normalized image path is available; ask the user to attach it again if needed.]`
}

function textOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter(block => block && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
}

function rawArguments(args) {
  if (typeof args === 'string') return args
  try {
    return JSON.stringify(args ?? {})
  } catch {
    return '{}'
  }
}

function splitSystem(options) {
  const parts = []
  if (typeof options.system === 'string' && options.system.length > 0) parts.push(options.system)
  const messages = Array.isArray(options.messages) ? options.messages : []
  let index = 0
  while (index < messages.length && messages[index]?.role === 'system') {
    const text = textOf(messages[index].content)
    if (text.length > 0) parts.push(text)
    index += 1
  }
  return { system: parts.join('\n\n'), rest: messages.slice(index) }
}

async function contentParts(content, context) {
  if (typeof content === 'string') return [{ type: 'text', text: content }]
  if (!Array.isArray(content)) return []
  const parts = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string') {
      parts.push({ type: 'text', text: block.text })
    } else if (block.type === 'image') {
      if (block.offloaded === true) {
        parts.push({ type: 'text', text: omittedImageText(block.attachment) })
      } else if (!context.vision) {
        parts.push({ type: 'text', text: UNSUPPORTED_IMAGE_TEXT })
      } else {
        const image = await context.resolveImage(block.attachment)
        parts.push({
          type: 'image_url',
          image_url: { url: `data:${image.mediaType};base64,${image.data}` },
        })
      }
    } else if (block.type === 'file') {
      const name = block.attachment?.name
      parts.push({ type: 'text', text: typeof name === 'string' && name.length > 0 ? `[file: ${name}]` : '[file]' })
    }
  }
  return parts
}

function formatParts(parts) {
  if (parts.length === 0) return { content: '' }
  if (parts.every(part => part.type === 'text')) {
    return { content: parts.map(part => part.text).join('\n') }
  }
  return { content: parts, contents: parts }
}

async function convertMessage(message, context) {
  if (message === null || typeof message !== 'object') return undefined
  if (message.role === 'system' || message.role === 'developer') {
    return { role: 'system', content: textOf(message.content) }
  }
  if (message.role === 'user') {
    const parts = await contentParts(message.content, context)
    context.lastUserText = parts.filter(part => part.type === 'text').map(part => part.text).join('\n')
    return { role: 'user', ...formatParts(parts) }
  }
  if (message.role === 'tool') {
    const parts = await contentParts(message.content, context)
    return {
      role: 'tool',
      ...formatParts(parts),
      tool_call_id: message.toolCallId ?? '',
      ...(message.isError === true ? { is_error: true } : {}),
    }
  }
  if (message.role === 'assistant') {
    const content = Array.isArray(message.content) ? message.content : []
    let text = ''
    let reasoning = ''
    const toolCalls = []
    for (const block of content) {
      if (!block || typeof block !== 'object') continue
      if (block.type === 'text' && typeof block.text === 'string') {
        text += block.text
      } else if ((block.type === 'reasoning' || block.type === 'thinking') && typeof (block.text ?? block.thinking) === 'string') {
        reasoning += block.text ?? block.thinking
      } else if (block.type === 'tool-call' && typeof block.name === 'string') {
        toolCalls.push({
          id: typeof block.id === 'string' && block.id.length > 0 ? block.id : `call_${randomUUID()}`,
          type: 'function',
          function: { name: block.name, arguments: rawArguments(block.arguments) },
        })
      }
    }
    return {
      role: 'assistant',
      content: text,
      ...(reasoning.length > 0 ? { reasoning_content: reasoning } : {}),
      ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
    }
  }
  return undefined
}

function convertTools(tools) {
  if (!Array.isArray(tools)) return []
  const mapped = []
  for (const tool of tools) {
    if (!tool || typeof tool !== 'object') continue
    if (tool.deferLoading === true) continue
    if (typeof tool.name !== 'string' || tool.name.length === 0) continue
    mapped.push({
      type: 'function',
      function: {
        name: tool.name,
        description: typeof tool.description === 'string' ? tool.description : '',
        parameters: tool.parameters !== null && typeof tool.parameters === 'object'
          ? tool.parameters
          : { type: 'object', properties: {} },
      },
    })
  }
  return mapped
}

function buildParameters(options, contextWindow) {
  const parameters = {
    max_tokens: Number.isSafeInteger(options.maxTokens) && options.maxTokens > 0
      ? options.maxTokens
      : DEFAULT_MAX_TOKENS,
    context_length: contextWindow,
  }
  if (typeof options.reasoningEffort === 'string') {
    parameters.reasoning_effort = options.reasoningEffort
    parameters.enable_thinking = options.reasoningEffort !== 'none'
  }
  return parameters
}

/**
 * Build one signed-ready Qoder remote-chat request body from DSH options.
 * @param {object} options - DSH GenerateOptions value.
 * @param {{model: object, contextWindow: number, resolveImage: (ref: object) => Promise<{mediaType: string, data: string}>}} details - Resolved route and image reader.
 * @returns {Promise<object>} Remote-chat JSON body.
 */
export async function buildRemoteChatRequest(options, { model, contextWindow, resolveImage }) {
  const split = splitSystem(options)
  const context = { vision: model.vision === true, resolveImage, lastUserText: '' }
  const messages = []
  for (const message of split.rest) {
    const converted = await convertMessage(message, context)
    if (converted !== undefined) messages.push(converted)
  }
  const requestId = randomUUID()
  const sessionId = typeof options.sessionId === 'string' && options.sessionId.length > 0 ? options.sessionId : requestId
  const thinkingEnabled = options.reasoningEffort !== 'none' && model.isReasoning === true
  return {
    request_id: requestId,
    chat_record_id: requestId,
    request_set_id: requestId,
    session_id: sessionId,
    stream: true,
    chat_task: 'FREE_INPUT',
    is_reply: true,
    is_retry: false,
    source: 1,
    version: '3',
    agent_id: 'agent_common',
    aliyun_user_type: '',
    chat_context: {
      text: context.lastUserText,
      features: [],
      extra: {
        context: [],
        modelConfig: { key: model.key, is_reasoning: thinkingEnabled },
        originalContent: context.lastUserText,
      },
      chatPrompt: '',
      imageUrls: null,
    },
    task_id: 'common',
    system: split.system,
    messages,
    tools: convertTools(options.tools),
    parameters: buildParameters(options, contextWindow),
    model_config: {
      key: model.key,
      display_name: model.name,
      model: '',
      is_vl: model.vision === true,
      is_reasoning: model.isReasoning === true,
      max_input_tokens: model.maxInputTokens ?? contextWindow,
      source: 'system',
      format: 'openai',
      api_key: '',
      url: '',
    },
  }
}
