/**
 * Maps the Qoder gateway model catalog into DeepSeek Harness model metadata:
 * stable model ids, display names, vision capability, and per-model reasoning
 * effort levels derived from each model's thinking_config.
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

function normalizeModel(raw) {
  const efforts = effortsFor(raw)
  return {
    key: raw.key,
    name: typeof raw.display_name === 'string' && raw.display_name.length > 0 ? raw.display_name : raw.key,
    vision: raw.is_vl === true,
    isReasoning: raw.is_reasoning === true,
    maxInputTokens: positiveInteger(raw.max_input_tokens),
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

/**
 * Build one DSH model-list entry for a normalized Qoder model.
 * @param {string} provider - Registered provider id.
 * @param {object} model - Normalized model metadata.
 * @returns {object} DSH LlmModelInfo value.
 */
export function toLlmModelInfo(provider, model) {
  return {
    provider,
    id: model.key,
    name: model.name,
    inputModalities: inputModalitiesFor(model),
  }
}

/**
 * Build one exact-route DSH model descriptor.
 * @param {string} provider - Registered provider id.
 * @param {string} requestedId - Model id DSH asked to resolve.
 * @param {object} model - Normalized model metadata.
 * @param {number} contextWindow - Context capacity for this route.
 * @returns {object} DSH LlmResolvedModelInfo value.
 */
export function toResolvedModelInfo(provider, requestedId, model, contextWindow) {
  return {
    provider,
    id: requestedId,
    name: model.name,
    inputModalities: inputModalitiesFor(model),
    context: { contextWindow },
    ...(model.efforts.length > 0 ? { reasoning: { efforts: model.efforts } } : {}),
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
