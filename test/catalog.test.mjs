import assert from 'node:assert/strict'
import test from 'node:test'
import {
  EFFORT_LEVELS,
  findModel,
  normalizeCatalog,
  resolveDefaultEffort,
  supportsEffort,
  toLlmModelInfo,
  toResolvedModelInfo,
} from '../lib/qoder-catalog.js'

function sampleCatalog() {
  return {
    chat: [
      {
        key: 'auto', display_name: 'Auto', enable: true, is_vl: true, is_reasoning: true,
        max_input_tokens: 200000, source: 'system',
        price_factor: 0.3, is_new: false,
        context_config: { '200K': { token_count: 200000, is_default: true } },
      },
      {
        key: 'dfmodel', display_name: 'DeepSeek-Flash', enable: true, is_vl: true, is_reasoning: false,
        max_input_tokens: 180000, source: 'system',
        price_factor: 0.1, original_price_factor: 0.3, is_new: true,
        context_config: { '200K': { token_count: 200000, is_default: true } },
        thinking_config: {
          disabled: {},
          enabled: { is_default: true, efforts: { high: { is_default: true }, max: {}, low: {} } },
        },
      },
      {
        key: 'gmodel', display_name: 'GLM-5.4', enable: true, is_vl: false, is_reasoning: true,
        source: 'system',
        price_factor: 0.8, is_new: true,
        context_config: { '200K': { token_count: 200000, is_default: true } },
        thinking_config: { enabled: { is_default: true, efforts: { high: { is_default: true }, low: {}, max: {} } } },
      },
      { key: 'off', display_name: 'Off', enable: false, is_vl: true, is_reasoning: true, source: 'system' },
      { key: 'custom', display_name: 'Custom', enable: true, source: 'custom' },
      { key: 'dup', display_name: 'Dupe', enable: true, is_vl: false, source: 'system' },
      { key: 'dup', display_name: 'Dupe Again', enable: true, is_vl: true, source: 'system' },
      null,
      { key: '' },
    ],
  }
}

test('normalizeCatalog keeps enabled system chat models and maps capabilities', () => {
  const models = normalizeCatalog(sampleCatalog())
  assert.deepEqual(models.map(model => model.key), ['auto', 'dfmodel', 'gmodel', 'dup'])
  const [auto, dfmodel, gmodel, dup] = models
  assert.equal(auto.name, 'Auto')
  assert.equal(auto.vision, true)
  assert.equal(auto.isReasoning, true)
  assert.equal(auto.maxInputTokens, 200000)
  assert.equal(auto.contextWindow, 200000)
  assert.equal(auto.priceFactor, 0.3)
  assert.equal(auto.isNew, false)
  assert.equal(auto.defaultEffort, undefined)
  assert.deepEqual(auto.efforts, [])
  assert.deepEqual(dfmodel.efforts.map(effort => effort.id), ['none', 'low', 'high', 'max'])
  assert.equal(dfmodel.efforts[0].name, 'None')
  assert.equal(dfmodel.efforts[2].name, 'High')
  assert.equal(dfmodel.isReasoning, false)
  assert.equal(dfmodel.maxInputTokens, 180000)
  assert.equal(dfmodel.priceFactor, 0.1)
  assert.equal(dfmodel.originalPriceFactor, 0.3)
  assert.equal(dfmodel.isNew, true)
  assert.equal(dfmodel.defaultEffort, 'high')
  assert.deepEqual(gmodel.efforts.map(effort => effort.id), ['low', 'high', 'max'])
  assert.equal(gmodel.vision, false)
  assert.equal(dup.name, 'Dupe')
})

test('toLlmModelInfo advertises modalities, rate, details, and new badge', () => {
  const [auto, , gmodel] = normalizeCatalog(sampleCatalog())
  assert.deepEqual(toLlmModelInfo('qoder', auto), {
    provider: 'qoder',
    id: 'auto',
    name: 'Auto · 0.30x',
    description: '0.30x · 200K context · vision input',
    inputModalities: ['text', 'image'],
  })
  assert.deepEqual(toLlmModelInfo('qoder', gmodel).inputModalities, ['text'])
  const dfmodel = toLlmModelInfo('qoder', normalizeCatalog(sampleCatalog())[1])
  assert.equal(dfmodel.name, 'DeepSeek-Flash · 0.10x')
  assert.equal(
    dfmodel.description,
    '0.10x · original 0.30x · 200K context · default effort High'
      + ' · efforts None/Low/High/Max · vision input · new',
  )
  assert.deepEqual(dfmodel.badge, { text: 'New', tone: 'info' })
})

test('toLlmModelInfo uses an active promotion badge ahead of the new badge', () => {
  const [model] = normalizeCatalog({
    chat: [{
      key: 'promo', display_name: 'Promo', enable: true, source: 'system',
      price_factor: 0.5,
      promotion: { active: true, badge: { en: 'Off-Peak 60% off' }, description: { en: 'Off-Peak hours' } },
    }],
  })
  assert.deepEqual(toLlmModelInfo('qoder', model).badge, {
    text: { en: 'Off-Peak 60% off' }, tone: 'success',
  })
  assert.match(toLlmModelInfo('qoder', model).description, /0\.50x/)
})

test('toResolvedModelInfo adds context and reasoning efforts', () => {
  const [auto, dfmodel] = normalizeCatalog(sampleCatalog())
  const autoInfo = toResolvedModelInfo('qoder', 'auto', auto, 200000)
  assert.deepEqual(autoInfo, {
    provider: 'qoder',
    id: 'auto',
    name: 'Auto · 0.30x',
    description: '0.30x · 200K context · vision input',
    inputModalities: ['text', 'image'],
    context: { contextWindow: 200000 },
  })
  assert.equal('reasoning' in autoInfo, false)
  const resolved = toResolvedModelInfo('qoder', 'DeepSeek-Flash', dfmodel, 400000)
  assert.equal(resolved.id, 'DeepSeek-Flash')
  assert.equal(resolved.name, 'DeepSeek-Flash · 0.10x')
  assert.deepEqual(resolved.context, { contextWindow: 400000 })
  assert.deepEqual(resolved.reasoning.efforts.map(effort => effort.id), ['none', 'low', 'high', 'max'])
  assert.equal(resolved.reasoning.defaultEffort, 'high')
  assert.equal(resolved.reasoning.efforts[2].name, 'High')
  assert.equal(typeof resolved.reasoning.efforts[2].description, 'string')
})

test('toResolvedModelInfo applies a configured default effort and falls back when unsupported', () => {
  const [, dfmodel] = normalizeCatalog(sampleCatalog())
  assert.equal(toResolvedModelInfo('qoder', 'dfmodel', dfmodel, 200000, 'low').reasoning.defaultEffort, 'low')
  assert.equal(toResolvedModelInfo('qoder', 'dfmodel', dfmodel, 200000, 'medium').reasoning.defaultEffort, 'high')
  assert.equal(resolveDefaultEffort(dfmodel, 'medium'), 'high')
  assert.deepEqual(EFFORT_LEVELS, ['none', 'low', 'medium', 'high', 'xhigh', 'max'])
})

test('findModel matches keys, display names, and case-insensitive names', () => {
  const models = normalizeCatalog(sampleCatalog())
  assert.equal(findModel(models, 'dfmodel')?.name, 'DeepSeek-Flash')
  assert.equal(findModel(models, 'DeepSeek-Flash')?.key, 'dfmodel')
  assert.equal(findModel(models, 'deepseek-flash')?.key, 'dfmodel')
  assert.equal(findModel(models, 'missing'), undefined)
  assert.equal(findModel(models, ''), undefined)
})

test('supportsEffort reflects the catalog thinking configuration', () => {
  const models = normalizeCatalog(sampleCatalog())
  const dfmodel = findModel(models, 'dfmodel')
  assert.equal(supportsEffort(dfmodel, 'high'), true)
  assert.equal(supportsEffort(dfmodel, 'none'), true)
  assert.equal(supportsEffort(dfmodel, 'xhigh'), false)
})
