/**
 * The plugin configuration schema exposed through the Harness settings service.
 */

import { DEFAULT_EFFORT, EFFORT_LEVELS } from './qoder-catalog.js'
import { loadHarnessPackage } from './harness-deps.js'

const schemastery = await loadHarnessPackage('@deepseek-ai/schemastery')

/**
 * `defaultEffort` is volatile so the Host reads its live value on every use
 * and a settings-page change takes effect without reloading the plugin.
 */
export const Config = schemastery === undefined
  ? undefined
  : schemastery.object({
    defaultEffort: schemastery.union(EFFORT_LEVELS).default(DEFAULT_EFFORT).volatile()
      .description('Default reasoning effort for Qoder models that support the selected level.'),
  })

/**
 * Read the live configured default effort from a Config value.
 * @param {unknown} value - Volatile value or a plain string in unit callers.
 * @returns {string | undefined} The configured level, when readable.
 */
export function readDefaultEffort(value) {
  if (typeof value === 'string') return value
  if (value !== null && typeof value === 'object' && typeof value.get === 'function') return value.get()
  return undefined
}
