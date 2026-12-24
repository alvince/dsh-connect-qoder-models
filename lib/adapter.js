/**
 * Qoder model-provider adapter for DeepSeek Harness. Each Harness model call
 * runs an isolated qoderclicn child in a temporary directory, streams its
 * text/reasoning, and translates MCP tool invocations back into DSH tool calls.
 */

import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { buildChildEnv, buildQoderArgs, listQoderModels, resolveExecutable, DEFAULT_COMMAND } from './cli.js'
import { cleanDiagnostic, errorMessage, qoderError } from './errors.js'
import { buildQoderPrompt } from './prompt.js'
import { startToolBroker } from './tool-bridge.js'
import { finishReasonFor, QoderStreamTranslator } from './translator.js'

export const PROVIDER_ID = 'qoder'
export const PROVIDER_NAME = 'Qoder'

const BRIDGE_PATH = fileURLToPath(new URL('./mcp-bridge.js', import.meta.url))
const MCP_SERVER_NAME = 'dsh'
const DEFAULT_MODEL_CACHE_TTL_MS = 60_000
const DEFAULT_DISCOVERY_TIMEOUT_MS = 15_000
const DEFAULT_TOOL_CALL_DEBOUNCE_MS = 120
const MAX_DIAGNOSTIC_CHARS = 64 * 1024
const CHILD_TERMINATE_GRACE_MS = 800
const CHILD_KILL_GRACE_MS = 500

class AsyncEventQueue {
  constructor() {
    this.items = []
    this.waiters = []
  }

  push(item) {
    const waiter = this.waiters.shift()
    if (waiter !== undefined) waiter({ value: item, done: false })
    else this.items.push(item)
  }

  next() {
    if (this.items.length > 0) {
      return Promise.resolve({ value: this.items.shift(), done: false })
    }
    return new Promise((resolve) => {
      this.waiters.push(resolve)
    })
  }
}

function childExited(child) {
  return child.exitCode !== null || child.signalCode !== null
}

function waitForChildExit(child, timeoutMs) {
  if (childExited(child)) return Promise.resolve(true)
  return new Promise((resolve) => {
    let settled = false
    const finish = (exited) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.off('exit', onExit)
      child.off('close', onExit)
      resolve(exited)
    }
    const onExit = () => finish(true)
    const timer = setTimeout(() => finish(childExited(child)), timeoutMs)
    child.once('exit', onExit)
    child.once('close', onExit)
  })
}

async function terminateChild(child) {
  if (child === undefined || childExited(child)) return
  try {
    child.stdin?.end()
  } catch {
    // The child may already have closed its input.
  }
  try {
    child.kill('SIGTERM')
  } catch {
    return
  }
  if (await waitForChildExit(child, CHILD_TERMINATE_GRACE_MS)) return
  try {
    child.kill('SIGKILL')
  } catch {
    return
  }
  await waitForChildExit(child, CHILD_KILL_GRACE_MS)
}

function appendLimited(current, addition, limit) {
  if (current.length >= limit) return current
  return `${current}${String(addition).slice(0, limit - current.length)}`
}

function mcpConfigFor(broker) {
  const env = {
    DSH_QODER_MCP_URL: broker.url,
    DSH_QODER_MCP_TOKEN: broker.token,
  }
  if (process.versions.electron !== undefined) env.ELECTRON_RUN_AS_NODE = '1'
  return {
    mcpServers: {
      [MCP_SERVER_NAME]: {
        command: process.execPath,
        args: [BRIDGE_PATH],
        env,
      },
    },
  }
}

function normalizeToolCallArguments(args) {
  try {
    const serialized = JSON.stringify(args ?? {})
    return typeof serialized === 'string' ? serialized : '{}'
  } catch {
    return '{}'
  }
}

function toolCallChunks(translator, call) {
  const id = `qoder_${randomUUID()}`
  const index = translator.allocateIndex()
  const argumentsJson = normalizeToolCallArguments(call.arguments)
  return [
    { type: 'block-start', index, blockType: 'tool-call' },
    { type: 'tool-call-delta', index, id, name: call.name, argumentsDelta: argumentsJson },
    {
      type: 'block-end',
      index,
      block: { type: 'tool-call', id, name: call.name, arguments: argumentsJson },
    },
  ]
}

function unsupportedOption(name) {
  return qoderError(`Qoder CLI adapter does not support the ${name} option`, 'UNSUPPORTED_OPTION')
}

function processFailure(exitEvent, stderrText, unparsedOutput) {
  const parts = []
  if (exitEvent && exitEvent.code !== null && exitEvent.code !== undefined) {
    parts.push(`exit code ${exitEvent.code}`)
  }
  if (exitEvent?.signal) parts.push(`signal ${exitEvent.signal}`)
  const diagnostic = cleanDiagnostic(stderrText || unparsedOutput)
  const suffix = parts.length > 0 ? ` (${parts.join(', ')})` : ''
  const detail = diagnostic.length > 0 ? `: ${diagnostic}` : ''
  return qoderError(
    `qoderclicn ended without a result event${suffix}${detail}. Check that "qoderclicn login" is valid.`,
    'QODER_EXITED',
  )
}

/**
 * DeepSeek Harness LLM adapter backed by the local qoderclicn executable.
 */
export class QoderAdapter {
  constructor({
    command,
    env = buildChildEnv(),
    logger,
    modelCacheTtlMs = DEFAULT_MODEL_CACHE_TTL_MS,
    discoveryTimeoutMs = DEFAULT_DISCOVERY_TIMEOUT_MS,
    toolCallDebounceMs = DEFAULT_TOOL_CALL_DEBOUNCE_MS,
  } = {}) {
    this.env = env
    this.command = resolveExecutable(command ?? DEFAULT_COMMAND, env)
    this.logger = logger
    this.modelCacheTtlMs = modelCacheTtlMs
    this.discoveryTimeoutMs = discoveryTimeoutMs
    this.toolCallDebounceMs = toolCallDebounceMs
    this.modelCache = undefined
    this.inflightModels = undefined
    this.activeControllers = new Set()
  }

  /**
   * Cancel all in-flight model calls owned by this adapter.
   */
  dispose() {
    for (const controller of this.activeControllers) {
      try {
        controller.abort('Qoder adapter disposed')
      } catch {
        // Ignore an already aborted controller.
      }
    }
    this.activeControllers.clear()
  }

  providerInfo(provider) {
    return { id: provider, name: PROVIDER_NAME }
  }

  providerRetryPolicy(_provider) {
    return undefined
  }

  imageRequestPricing(_provider, _model) {
    return undefined
  }

  imageRequestTarget(_provider, _model, image) {
    return {
      width: image.width,
      height: image.height,
      maxImageBytes: image.bytes,
      imageTargetBytes: image.bytes,
    }
  }

  async listModels(provider) {
    if (provider !== PROVIDER_ID) {
      throw qoderError(`Qoder adapter does not own provider "${String(provider)}"`, 'NO_ADAPTER')
    }
    const now = Date.now()
    if (this.modelCache !== undefined && now - this.modelCache.at < this.modelCacheTtlMs) {
      return this.modelCache.models
    }
    if (this.inflightModels !== undefined) return await this.inflightModels

    const pending = listQoderModels({
      command: this.command,
      env: this.env,
      timeoutMs: this.discoveryTimeoutMs,
    }).then((names) => {
      const models = names.map(name => ({
        provider: PROVIDER_ID,
        id: name,
        name,
        inputModalities: ['text'],
      }))
      this.modelCache = { at: Date.now(), models }
      return models
    }).catch((error) => {
      if (this.modelCache !== undefined) {
        this.logger?.warn?.('dsh-connect-qodercli: model discovery failed; retaining the cached catalog')
        return this.modelCache.models
      }
      throw error
    }).finally(() => {
      this.inflightModels = undefined
    })
    this.inflightModels = pending
    return await pending
  }

  async resolveModel(provider, model, signal) {
    if (signal?.aborted) throw qoderError('Qoder model resolution was aborted', 'ABORTED')
    if (provider !== PROVIDER_ID) {
      throw qoderError(`Qoder adapter does not own provider "${String(provider)}"`, 'NO_ADAPTER')
    }
    if (typeof model !== 'string' || model.trim().length === 0) {
      throw qoderError('Qoder model id must be a non-empty string', 'INVALID_REQUEST')
    }
    return {
      provider,
      id: model,
      name: model,
      inputModalities: ['text'],
    }
  }

  async prepareCall(provider, model, signal) {
    return {
      model: await this.resolveModel(provider, model, signal),
      stream: options => this.stream(options),
    }
  }

  stream(options) {
    return this.run(options)
  }

  async * run(options) {
    if (options === null || typeof options !== 'object') {
      throw qoderError('Invalid Qoder model request', 'INVALID_REQUEST')
    }
    if (options.provider !== PROVIDER_ID) {
      throw qoderError(`Qoder adapter does not own provider "${String(options.provider)}"`, 'NO_ADAPTER')
    }
    if (typeof options.model !== 'string' || options.model.trim().length === 0) {
      throw qoderError('Qoder model id must be a non-empty string', 'INVALID_REQUEST')
    }
    if (options.temperature !== undefined) throw unsupportedOption('temperature')
    if (options.stop !== undefined) throw unsupportedOption('stop')
    if (options.reasoningEffort !== undefined) throw unsupportedOption('reasoningEffort')
    if (options.maxTokens !== undefined
      && (!Number.isSafeInteger(options.maxTokens) || options.maxTokens <= 0)) {
      throw qoderError('Qoder maxTokens must be a positive integer', 'INVALID_REQUEST')
    }

    const externalSignal = options.signal
    const requestController = new AbortController()
    const forwardAbort = () => requestController.abort(externalSignal?.reason)
    if (externalSignal?.aborted) requestController.abort(externalSignal.reason)
    else externalSignal?.addEventListener('abort', forwardAbort, { once: true })
    this.activeControllers.add(requestController)

    const queue = new AsyncEventQueue()
    let tempDir
    let child
    let broker
    let reader
    let abortListener
    let toolTimer
    let runtimeCleaned = false
    let stderrText = ''
    let unparsedOutput = ''

    const cleanupRuntime = async () => {
      if (runtimeCleaned) return
      runtimeCleaned = true
      if (toolTimer !== undefined) {
        clearTimeout(toolTimer)
        toolTimer = undefined
      }
      reader?.close()
      await terminateChild(child)
      await broker?.close()
      child = undefined
      broker = undefined
    }

    try {
      if (requestController.signal.aborted) {
        throw qoderError('Qoder request aborted', 'ABORTED')
      }
      const { systemPrompt, promptText } = buildQoderPrompt(options)
      tempDir = mkdtempSync(join(tmpdir(), 'dsh-qodercli-'))
      const systemPromptPath = join(tempDir, 'system-prompt.txt')
      writeFileSync(systemPromptPath, systemPrompt, { encoding: 'utf8', mode: 0o600 })

      const tools = Array.isArray(options.tools) ? options.tools : []
      const hasActiveTools = tools.some(tool =>
        tool && typeof tool.name === 'string' && tool.name.length > 0 && tool.deferLoading !== true)
      let mcpConfigPath
      if (hasActiveTools) {
        broker = await startToolBroker({
          tools,
          onCall: (call) => {
            queue.push({ type: 'tool-call', call })
          },
        })
        mcpConfigPath = join(tempDir, 'mcp.json')
        writeFileSync(mcpConfigPath, JSON.stringify(mcpConfigFor(broker)), {
          encoding: 'utf8',
          mode: 0o600,
        })
      }

      const args = buildQoderArgs({
        model: options.model,
        systemPromptPath,
        mcpConfigPath,
        maxTokens: options.maxTokens,
      })
      child = spawn(this.command, args, {
        cwd: tempDir,
        env: this.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })

      abortListener = () => queue.push({ type: 'abort' })
      if (requestController.signal.aborted) queue.push({ type: 'abort' })
      else requestController.signal.addEventListener('abort', abortListener, { once: true })

      child.on('error', (error) => queue.push({ type: 'spawn-error', error }))
      child.on('close', (code, signal) => queue.push({ type: 'exit', code, signal }))
      child.stderr?.on('data', (chunk) => {
        stderrText = appendLimited(stderrText, chunk.toString('utf8'), MAX_DIAGNOSTIC_CHARS)
      })
      reader = createInterface({ input: child.stdout, crlfDelay: Infinity })
      reader.on('line', (line) => {
        const trimmed = line.trim()
        if (trimmed.length === 0) return
        try {
          const parsed = JSON.parse(trimmed)
          if (parsed !== null && typeof parsed === 'object') {
            queue.push({ type: 'event', value: parsed })
          }
        } catch {
          unparsedOutput = appendLimited(unparsedOutput, `${line}\n`, MAX_DIAGNOSTIC_CHARS)
        }
      })
      child.stdin?.on('error', () => {
        // The child may have exited before reading the prompt.
      })
      child.stdin?.end(promptText, 'utf8')

      const translator = new QoderStreamTranslator()
      let toolMode = false
      let toolCalls = []
      let resultRecord
      let exitEvent

      while (true) {
        const item = await queue.next()
        if (item.done) break
        const event = item.value

        if (event.type === 'abort') {
          throw qoderError('Qoder request aborted', 'ABORTED')
        }
        if (event.type === 'spawn-error') {
          throw qoderError(
            `Could not start qoderclicn (${this.command}): ${errorMessage(event.error)}. ` +
              'Install qoderclicn and run "qoderclicn login".',
            'QODER_SPAWN_FAILED',
            { cause: event.error },
          )
        }
        if (event.type === 'event') {
          const chunks = translator.push(event.value)
          if (toolMode) continue
          for (const chunk of chunks) yield chunk
          if (translator.error !== undefined) throw translator.error
          if (translator.result !== undefined) {
            resultRecord = translator.result
            break
          }
          continue
        }
        if (event.type === 'tool-call') {
          if (!toolMode) {
            const closingChunks = []
            translator.closeOpenBlocks(closingChunks)
            for (const chunk of closingChunks) yield chunk
            toolMode = true
          }
          toolCalls.push(event.call)
          if (toolTimer !== undefined) clearTimeout(toolTimer)
          toolTimer = setTimeout(() => queue.push({ type: 'tool-deadline' }), this.toolCallDebounceMs)
          continue
        }
        if (event.type === 'tool-deadline') break
        if (event.type === 'exit') {
          exitEvent = event
          break
        }
      }

      if (toolMode) {
        await cleanupRuntime()
        if (requestController.signal.aborted) {
          throw qoderError('Qoder request aborted', 'ABORTED')
        }
        for (const call of toolCalls) {
          for (const chunk of toolCallChunks(translator, call)) yield chunk
        }
        if (translator.usage !== undefined) yield { type: 'usage', usage: translator.usage }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }

      if (resultRecord !== undefined) {
        if (requestController.signal.aborted) {
          throw qoderError('Qoder request aborted', 'ABORTED')
        }
        if (translator.usage !== undefined) yield { type: 'usage', usage: translator.usage }
        yield { type: 'finish', reason: finishReasonFor(resultRecord.stop_reason) }
        return
      }

      throw processFailure(exitEvent, stderrText, unparsedOutput)
    } finally {
      if (abortListener !== undefined) {
        requestController.signal.removeEventListener('abort', abortListener)
      }
      await cleanupRuntime()
      this.activeControllers.delete(requestController)
      externalSignal?.removeEventListener('abort', forwardAbort)
      if (tempDir !== undefined) rmSync(tempDir, { recursive: true, force: true })
    }
  }
}
