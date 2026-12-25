/**
 * Maps the Qoder gateway model catalog into DeepSeek Harness model metadata:
 * stable model ids, display names, credit rates, context capacities, vision
 * capability, and per-model reasoning effort levels derived from each
 * model's thinking_config.
 */

const KNOWN_EFFORT_ORDER = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max'])

const EFFORT_DEFINITIONS = Object.freeze({
  none: Object.freeze({ name: 'None', description: 'Disable model reasoning.' }),
  low: Object.freeze({ name: 'Low', description: 'Prefer for routine or latency-sensitive tasks.' }),
  medium: Object.freeze({ name: 'Medium', description: 'Balance reasoning depth and latency.' }),
  high: Object.freeze({ name: 'High', description: 'Use for harder tasks that benefit from more reasoning.' }),
  xhigh: Object.freeze({ name: 'Extra High', description: 'Reserve for the hardest quality-first tasks.' }),
  max: Object.freeze({ name: 'Max', description: 'Use the deepest reasoning the model offers.' }),
})

export const EFFORT_LEVELS = Object.freeze(['none', ...KNOWN_EFFORT_ORDER])
export const DEFAULT_EFFORT = 'high'

function effortInfo(id) {
  const known = EFFORT_DEFINITIONS[id]
  if (known !== undefined) return { id, name: known.name, description: known.description }
  return { id, name: `${id.charAt(0).toUpperCase()}${id.slice(1)}` }
}

function effortsFor(rawModel) {
  const config = rawModel.thinking_config
  if (config === null || typeof config !== 'object') return []
  const enabled = config.enabled !== null
    && typeof config.enabled === 'object'
    && config.enabled.efforts !== null
    && typeof config.enabled.efforts === 'object'
    ? config.enabled.efforts
    : {}
  const ids = []
  if (config.disabled !== undefined) ids.push('none')
  for (const id of KNOWN_EFFORT_ORDER) {
    if (Object.prototype.hasOwnProperty.call(enabled, id)) ids.push(id)
  }
  for (const id of Object.keys(enabled)) {
    if (!KNOWN_EFFORT_ORDER.includes(id) && id !== 'none') ids.push(id)
  }
  return ids.map(effortInfo)
}

function positiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : undefined
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function defaultContextWindow(raw) {
  const config = raw.context_config
  if (config === null || typeof config !== 'object') return undefined
  for (const option of Object.values(config)) {
    if (option === null || typeof option !== 'object' || option.is_default !== true) continue
    return positiveInteger(option.token_count)
  }
  return undefined
}

function defaultEffortFor(raw) {
  const config = raw.thinking_config
  if (config === null || typeof config !== 'object') return undefined
  const enabled = config.enabled
  if (enabled === null || typeof enabled !== 'object' || enabled.is_default !== true) return undefined
  const efforts = enabled.efforts
  if (efforts === null || typeof efforts !== 'object') return undefined
  for (const [id, option] of Object.entries(efforts)) {
    if (option !== null && typeof option === 'object' && option.is_default === true) return id
  }
  return undefined
}

function normalizeModel(raw) {
  const efforts = effortsFor(raw)
  return {
    key: raw.key,
    name: typeof raw.display_name === 'string' && raw.display_name.length > 0 ? raw.display_name : raw.key,
    vision: raw.is_vl === true,
    isReasoning: raw.is_reasoning === true,
    maxInputTokens: positiveInteger(raw.max_input_tokens),
    contextWindow: defaultContextWindow(raw),
    priceFactor: finiteNumber(raw.price_factor),
    originalPriceFactor: finiteNumber(raw.original_price_factor),
    isNew: raw.is_new === true,
    defaultEffort: defaultEffortFor(raw),
    promotion: raw.promotion ?? undefined,
    efforts,
  }
}

/**
 * Normalize the gateway model catalog payload into ordered chat models.
 * @param {unknown} raw - Parsed `/algo/api/v2/model/list` response.
 * @returns {object[]} Normalized model metadata in catalog order.
 */
export function normalizeCatalog(raw) {
  const entries = raw !== null && typeof raw === 'object' && Array.isArray(raw.chat) ? raw.chat : []
  const seen = new Set()
  const models = []
  for (const entry of entries) {
    if (entry === null || typeof entry !== 'object') continue
    if (typeof entry.key !== 'string' || entry.key.length === 0) continue
    if (entry.enable === false) continue
    if (entry.source !== undefined && entry.source !== 'system') continue
    if (seen.has(entry.key)) continue
    seen.add(entry.key)
    models.push(normalizeModel(entry))
  }
  return models
}

function inputModalitiesFor(model) {
  return model.vision ? ['text', 'image'] : ['text']
}

function creditRateLabel(priceFactor) {
  return `${priceFactor.toFixed(2)}x`
}

function contextWindowLabel(contextWindow) {
  if (contextWindow >= 1_000_000 && contextWindow % 1_000_000 === 0) return `${contextWindow / 1_000_000}M`
  if (contextWindow >= 1_000 && contextWindow % 1_000 === 0) return `${contextWindow / 1_000}K`
  return String(contextWindow)
}

function modelListName(model) {
  if (model.priceFactor === undefined) return model.name
  return `${model.name} · ${creditRateLabel(model.priceFactor)}`
}

function modelDescription(model, preferredDefault) {
  const parts = []
  if (model.priceFactor !== undefined) parts.push(creditRateLabel(model.priceFactor))
  if (model.originalPriceFactor !== undefined
    && model.priceFactor !== undefined
    && model.originalPriceFactor > model.priceFactor) {
    parts.push(`original ${creditRateLabel(model.originalPriceFactor)}`)
  }
  if (model.contextWindow !== undefined) parts.push(`${contextWindowLabel(model.contextWindow)} context`)
  if (model.efforts.length > 0) {
    const effectiveDefault = resolveDefaultEffort(model, preferredDefault)
    const defaultEffort = model.efforts.find(effort => effort.id === effectiveDefault)
    if (defaultEffort !== undefined) parts.push(`default effort ${defaultEffort.name}`)
    parts.push(`efforts ${model.efforts.map(effort => effort.name).join('/')}`)
  }
  if (model.vision) parts.push('vision input')
  if (model.isNew) parts.push('new')
  return parts.length > 0 ? parts.join(' · ') : undefined
}

function promotionBadgeText(promotion) {
  const text = promotion?.badge
  if (typeof text === 'string' && text.length > 0) return text
  if (text !== null && typeof text === 'object' && typeof text.en === 'string' && text.en.length > 0) return text
  return undefined
}

function modelBadge(model) {
  if (model.promotion !== null && typeof model.promotion === 'object' && model.promotion.active === true) {
    const text = promotionBadgeText(model.promotion)
    if (text !== undefined) return { text, tone: 'success' }
  }
  if (model.isNew) return { text: 'New', tone: 'info' }
  return undefined
}

/**
 * Build one DSH model-list entry for a normalized Qoder model.
 * @param {string} provider - Registered provider id.
 * @param {object} model - Normalized model metadata.
 * @param {string} preferredDefault - Configured default effort for supported models.
 * @returns {object} DSH LlmModelInfo value.
 */
export function toLlmModelInfo(provider, model, preferredDefault = DEFAULT_EFFORT) {
  const description = modelDescription(model, preferredDefault)
  const badge = modelBadge(model)
  return {
    provider,
    id: model.key,
    name: modelListName(model),
    ...(description === undefined ? {} : { description }),
    inputModalities: inputModalitiesFor(model),
    ...(badge === undefined ? {} : { badge }),
  }
}

/**
 * Build one exact-route DSH model descriptor.
 * @param {string} provider - Registered provider id.
 * @param {string} requestedId - Model id DSH asked to resolve.
 * @param {object} model - Normalized model metadata.
 * @param {number} contextWindow - Context capacity for this route.
 * @param {string} preferredDefault - Configured default effort for supported models.
 * @returns {object} DSH LlmResolvedModelInfo value.
 */
export function toResolvedModelInfo(provider, requestedId, model, contextWindow, preferredDefault = DEFAULT_EFFORT) {
  const description = modelDescription(model, preferredDefault)
  const defaultEffort = resolveDefaultEffort(model, preferredDefault)
  const badge = modelBadge(model)
  return {
    provider,
    id: requestedId,
    name: modelListName(model),
    ...(description === undefined ? {} : { description }),
    inputModalities: inputModalitiesFor(model),
    ...(badge === undefined ? {} : { badge }),
    context: { contextWindow },
    ...(model.efforts.length > 0
      ? { reasoning: { efforts: model.efforts, ...(defaultEffort === undefined ? {} : { defaultEffort }) } }
      : {}),
  }
}

/**
 * Find a model by internal key, then by exact or case-insensitive display name.
 * @param {object[]} models - Normalized model metadata list.
 * @param {string} modelId - Model key or display name.
 * @returns {object | undefined} Matching model metadata.
 */
export function findModel(models, modelId) {
  if (typeof modelId !== 'string' || modelId.length === 0) return undefined
  const byKey = models.find(model => model.key === modelId)
  if (byKey !== undefined) return byKey
  const byName = models.find(model => model.name === modelId)
  if (byName !== undefined) return byName
  const lower = modelId.toLowerCase()
  return models.find(model => model.name.toLowerCase() === lower)
}

/**
 * Check whether one model advertises an effort level.
 * @param {object} model - Normalized model metadata.
 * @param {string} effort - Requested effort id.
 * @returns {boolean} True when the model supports the effort.
 */
export function supportsEffort(model, effort) {
  return model.efforts.some(entry => entry.id === effort)
}

/**
 * Pick a model's effective default effort: the configured level when the model
 * supports it, otherwise the model's own catalog default when that is valid.
 * @param {object} model - Normalized model metadata.
 * @param {string} preferredDefault - Configured default effort for supported models.
 * @returns {string | undefined} Default effort id, or undefined without a usable level.
 */
export function resolveDefaultEffort(model, preferredDefault = DEFAULT_EFFORT) {
  if (model.efforts.length === 0) return undefined
  if (supportsEffort(model, preferredDefault)) return preferredDefault
  if (typeof model.defaultEffort === 'string' && supportsEffort(model, model.defaultEffort)) return model.defaultEffort
  return undefined
}
