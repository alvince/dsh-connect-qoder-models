/**
 * Qoder model-provider adapter for DeepSeek Harness. Model discovery and
 * streaming generation go directly to the Qoder gateway using credentials and
 * request signing reused from the installed qoderclicn runtime. No CLI agent
 * process is started for a model call.
 */

import { buildChildEnv } from './cli.js'
import { createQoderRuntime } from './cli-runtime.js'
import { errorMessage, qoderError } from './errors.js'
import {
  DEFAULT_EFFORT,
  findModel,
  normalizeCatalog,
  resolveDefaultEffort,
  supportsEffort,
  toLlmModelInfo,
  toResolvedModelInfo,
} from './qoder-catalog.js'
import { buildRemoteChatRequest } from './qoder-request.js'
import { translateRemoteChatStream } from './qoder-stream.js'

export const PROVIDER_ID = 'qoder'
export const PROVIDER_NAME = 'Qoder'
export const DEFAULT_CONTEXT_WINDOW = 200_000

const DEFAULT_MODEL_CACHE_TTL_MS = 60_000

function unsupportedOption(name) {
  return qoderError(`Qoder adapter does not support the ${name} option`, 'UNSUPPORTED_OPTION')
}

function assertContextWindow(value, name) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`dsh-connect-qodercli: ${name} must be a positive integer`)
  }
  return value
}

function buildContextWindowMap(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(
      'dsh-connect-qodercli: modelContextWindows must be an object mapping model ids to positive integers',
    )
  }
  const map = new Map()
  for (const [model, value] of Object.entries(raw)) {
    if (model.trim().length === 0) {
      throw new Error('dsh-connect-qodercli: modelContextWindows keys must be non-empty model ids')
    }
    map.set(model, assertContextWindow(value, `modelContextWindows.${model}`))
  }
  return map
}

/**
 * DeepSeek Harness LLM adapter for Qoder models.
 */
export class QoderAdapter {
  /**
   * @param {object} [options] - Command, environment, logger, caching, context window, attachment resolver, default effort, or an injected runtime.
   */
  constructor({
    command,
    env = buildChildEnv(),
    logger,
    modelCacheTtlMs = DEFAULT_MODEL_CACHE_TTL_MS,
    contextWindow = DEFAULT_CONTEXT_WINDOW,
    modelContextWindows = {},
    resolveAttachments = () => undefined,
    getDefaultEffort = () => DEFAULT_EFFORT,
    runtime,
  } = {}) {
    this.logger = logger
    this.modelCacheTtlMs = modelCacheTtlMs
    this.contextWindow = assertContextWindow(contextWindow, 'contextWindow')
    this.modelContextWindows = buildContextWindowMap(modelContextWindows)
    this.resolveAttachments = resolveAttachments
    this.getDefaultEffort = getDefaultEffort
    this.runtime = runtime ?? createQoderRuntime({ command, env, logger })
    this.catalog = undefined
    this.inflightCatalog = undefined
    this.activeControllers = new Set()
  }

  /**
   * Cancel all in-flight model calls owned by this adapter and release the native runtime.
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
    this.runtime.close?.()
  }

  providerInfo(provider) {
    return { id: provider, name: PROVIDER_NAME }
  }

  contextWindowFor(model) {
    if (typeof model === 'string') {
      return this.modelContextWindows.get(model) ?? this.contextWindow
    }
    return this.modelContextWindows.get(model.key)
      ?? this.modelContextWindows.get(model.name)
      ?? this.contextWindow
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

  async loadCatalog(signal) {
    const now = Date.now()
    if (this.catalog !== undefined && now - this.catalog.at < this.modelCacheTtlMs) {
      return this.catalog.models
    }
    if (this.inflightCatalog !== undefined) return await this.inflightCatalog

    const pending = this.runtime.fetchModels({ signal })
      .then(raw => normalizeCatalog(raw))
      .then((models) => {
        this.catalog = { at: Date.now(), models }
        return models
      })
      .catch((error) => {
        if (this.catalog !== undefined) {
          this.logger?.warn?.('dsh-connect-qodercli: model discovery failed; retaining the cached catalog')
          return this.catalog.models
        }
        throw error
      })
      .finally(() => {
        this.inflightCatalog = undefined
      })
    this.inflightCatalog = pending
    return await pending
  }

  async listModels(provider) {
    if (provider !== PROVIDER_ID) {
      throw qoderError(`Qoder adapter does not own provider "${String(provider)}"`, 'NO_ADAPTER')
    }
    const models = await this.loadCatalog(undefined)
    const preferredDefault = this.preferredDefaultEffort()
    return models.map(model => toLlmModelInfo(PROVIDER_ID, model, preferredDefault))
  }

  preferredDefaultEffort() {
    const value = this.getDefaultEffort?.()
    return typeof value === 'string' ? value : DEFAULT_EFFORT
  }

  async resolveModel(provider, model, signal) {
    if (signal?.aborted) throw qoderError('Qoder model resolution was aborted', 'ABORTED')
    if (provider !== PROVIDER_ID) {
      throw qoderError(`Qoder adapter does not own provider "${String(provider)}"`, 'NO_ADAPTER')
    }
    if (typeof model !== 'string' || model.trim().length === 0) {
      throw qoderError('Qoder model id must be a non-empty string', 'INVALID_REQUEST')
    }
    const models = await this.loadCatalog(signal)
    const meta = findModel(models, model)
    if (meta === undefined) {
      throw qoderError(
        `Qoder model "${model}" is not available for this account. Refresh models or run "qoderclicn --list-models" to check availability.`,
        'MODEL_NOT_FOUND',
      )
    }
    return toResolvedModelInfo(PROVIDER_ID, model, meta, this.contextWindowFor(meta), this.preferredDefaultEffort())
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

  async readImage(ref, provider, model, signal) {
    const attachments = this.resolveAttachments()
    if (attachments === null || attachments === undefined || typeof attachments.readImageRequest !== 'function') {
      throw qoderError('Qoder image input requires the DeepSeek Harness attachment service', 'ATTACHMENT_UNAVAILABLE')
    }
    if (signal?.aborted) throw qoderError('Qoder request aborted', 'ABORTED')
    let read
    try {
      read = await attachments.readImageRequest(ref, this.imageRequestTarget(provider, model, ref), signal)
    } catch (error) {
      if (signal?.aborted) throw qoderError('Qoder request aborted', 'ABORTED', { cause: error })
      throw qoderError(
        `Could not read image attachment "${ref?.name ?? ref?.attachmentId ?? 'unknown'}": ${errorMessage(error)}`,
        'ATTACHMENT_READ_FAILED',
        { cause: error },
      )
    }
    if (signal?.aborted) throw qoderError('Qoder request aborted', 'ABORTED')
    if (!(read?.data instanceof Uint8Array)) {
      throw qoderError(
        `Image attachment "${ref?.name ?? ref?.attachmentId ?? 'unknown'}" did not return image bytes`,
        'ATTACHMENT_READ_FAILED',
      )
    }
    const mediaType = typeof read.mediaType === 'string' ? read.mediaType : ref?.mediaType
    if (typeof mediaType !== 'string' || mediaType.length === 0) {
      throw qoderError(
        `Image attachment "${ref?.name ?? ref?.attachmentId ?? 'unknown'}" has no media type`,
        'ATTACHMENT_READ_FAILED',
      )
    }
    return { mediaType, data: Buffer.from(read.data).toString('base64') }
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
    if (options.maxTokens !== undefined && (!Number.isSafeInteger(options.maxTokens) || options.maxTokens <= 0)) {
      throw qoderError('Qoder maxTokens must be a positive integer', 'INVALID_REQUEST')
    }

    const externalSignal = options.signal
    const requestController = new AbortController()
    const forwardAbort = () => requestController.abort(externalSignal?.reason)
    if (externalSignal?.aborted) requestController.abort(externalSignal.reason)
    else externalSignal?.addEventListener('abort', forwardAbort, { once: true })
    this.activeControllers.add(requestController)

    try {
      if (requestController.signal.aborted) throw qoderError('Qoder request aborted', 'ABORTED')
      const models = await this.loadCatalog(requestController.signal)
      const model = findModel(models, options.model)
      if (model === undefined) {
        throw qoderError(`Qoder model "${options.model}" is not available for this account.`, 'MODEL_NOT_FOUND')
      }
      const reasoningEffort = options.reasoningEffort === undefined
        ? resolveDefaultEffort(model, this.preferredDefaultEffort())
        : options.reasoningEffort
      if (reasoningEffort !== undefined
        && (typeof reasoningEffort !== 'string' || !supportsEffort(model, reasoningEffort))) {
        throw qoderError(
          `Qoder model "${model.name}" does not support reasoning effort "${String(reasoningEffort)}"`,
          'UNSUPPORTED_REASONING_EFFORT',
        )
      }
      const contextWindow = this.contextWindowFor(model)
      const requestOptions = reasoningEffort === options.reasoningEffort
        ? options
        : { ...options, reasoningEffort }
      const body = await buildRemoteChatRequest(requestOptions, {
        model,
        contextWindow,
        resolveImage: ref => this.readImage(ref, PROVIDER_ID, model.key, requestController.signal),
      })
      if (requestController.signal.aborted) throw qoderError('Qoder request aborted', 'ABORTED')
      const response = await this.runtime.fetchChat(body, {
        modelKey: model.key,
        modelSource: 'system',
        signal: requestController.signal,
      })
      if (response.body === null || response.body === undefined) {
        throw qoderError('Qoder returned no streaming response body', 'QODER_INVALID_STREAM')
      }
      try {
        for await (const chunk of translateRemoteChatStream(response.body)) yield chunk
      } catch (error) {
        if (requestController.signal.aborted || error?.name === 'AbortError') {
          throw qoderError('Qoder request aborted', 'ABORTED', { cause: error })
        }
        if (error?.failure !== undefined) throw error
        throw qoderError(`Qoder stream failed: ${errorMessage(error)}`, 'QODER_STREAM_FAILED', { cause: error })
      }
    } finally {
      externalSignal?.removeEventListener('abort', forwardAbort)
      this.activeControllers.delete(requestController)
    }
  }
}
