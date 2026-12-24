/**
 * DeepSeek Harness bundle entry. Registers the Qoder model provider on the
 * Host LLM service and disposes its adapter with the plugin fiber.
 */

import { QoderAdapter, PROVIDER_ID } from './adapter.js'

export const name = 'dsh-connect-qodercli'
export const inject = ['llm']

/**
 * Mount the Qoder provider for one plugin row.
 * @param {object} ctx - Cordis plugin context.
 * @param {{command?: string, contextWindow?: number, modelContextWindows?: Record<string, number>}} [config] - Optional CLI and capacity overrides.
 */
export function apply(ctx, config = {}) {
  if (config?.command !== undefined
    && (typeof config.command !== 'string' || config.command.trim().length === 0)) {
    throw new Error('dsh-connect-qodercli: command must be a non-empty string')
  }
  const command = typeof config?.command === 'string' ? config.command.trim() : undefined
  const adapter = new QoderAdapter({
    command,
    logger: ctx.logger,
    resolveAttachments: () => ctx.get('attachments'),
    ...(config?.contextWindow === undefined ? {} : { contextWindow: config.contextWindow }),
    ...(config?.modelContextWindows === undefined ? {} : { modelContextWindows: config.modelContextWindows }),
  })
  const registration = ctx.llm.registerAdapter([PROVIDER_ID], adapter)
  ctx.effect(() => () => {
    adapter.dispose()
    registration()
  })
}
