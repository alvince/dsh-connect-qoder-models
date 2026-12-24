/**
 * qoderclicn discovery, model listing, and argument construction. Only Node.js
 * built-ins are used so the bundle needs no install-time dependencies.
 */

import { execFile } from 'node:child_process'
import { accessSync, constants, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { cleanDiagnostic, errorMessage, qoderError } from './errors.js'

const execFileAsync = promisify(execFile)

const DEFAULT_COMMAND = 'qoderclicn'
const GUI_BIN_DIRS = ['/opt/homebrew/bin', '/usr/local/bin']
const ANSI_PATTERN = /\u001B\[[0-?]*[ -/]*[@-~]/g

function enrichPath(baseEnv = process.env) {
  const parts = (baseEnv.PATH ?? '').split(delimiter).filter(part => part.length > 0)
  const additions = [join(homedir(), '.local', 'bin'), ...GUI_BIN_DIRS]
  for (const dir of additions) if (!parts.includes(dir)) parts.push(dir)
  return parts.join(delimiter)
}

/**
 * Build a child environment whose PATH also covers common GUI-launch bins.
 * @param {NodeJS.ProcessEnv} [baseEnv] - Environment to extend.
 * @returns {NodeJS.ProcessEnv} New environment value.
 */
export function buildChildEnv(baseEnv = process.env) {
  return { ...baseEnv, PATH: enrichPath(baseEnv) }
}

function isExecutableFile(filePath) {
  try {
    accessSync(filePath, constants.X_OK)
    return statSync(filePath).isFile()
  } catch {
    return false
  }
}

function installedVersionCandidates() {
  const binDir = join(homedir(), '.qoder-cn', 'bin', 'qoderclicn')
  try {
    const names = readdirSync(binDir)
      .filter(name => name.startsWith('qoderclicn-') && !name.endsWith('.txt'))
      .sort((left, right) => right.localeCompare(left, undefined, { numeric: true }))
    return names.map(name => join(binDir, name))
  } catch {
    return []
  }
}

/**
 * Resolve a configured command to an absolute executable when possible.
 * @param {string} command - Command name or path from the plugin row.
 * @param {NodeJS.ProcessEnv} env - Child environment with the PATH to search.
 * @returns {string} Absolute path when found, otherwise the original command.
 */
export function resolveExecutable(command, env = buildChildEnv()) {
  if (typeof command !== 'string' || command.length === 0) return DEFAULT_COMMAND
  if (command.startsWith('~/')) return join(homedir(), command.slice(2))
  if (isAbsolute(command) || command.includes('/') || command.includes('\\')) {
    return isAbsolute(command) ? command : resolve(command)
  }

  const candidates = []
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (dir.length > 0) candidates.push(join(dir, command))
  }
  if (command === DEFAULT_COMMAND) {
    candidates.push(join(homedir(), '.local', 'bin', 'qoderclicn'))
    candidates.push(...installedVersionCandidates())
    for (const dir of GUI_BIN_DIRS) candidates.push(join(dir, 'qoderclicn'))
  }
  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) return candidate
  }
  return command
}

/**
 * Parse the single-column model table printed by qoderclicn --list-models.
 * @param {string} stdout - Command output.
 * @returns {string[]} Unique model names in discovery order.
 */
export function parseModelList(stdout) {
  const seen = new Set()
  const models = []
  for (const rawLine of String(stdout).replace(ANSI_PATTERN, '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.length === 0) continue
    if (line.toUpperCase() === 'MODEL') continue
    if (/^[-=]+$/.test(line)) continue
    if (/^error:/i.test(line)) continue
    if (seen.has(line)) continue
    seen.add(line)
    models.push(line)
  }
  return models
}

/**
 * List the signed-in user's models through qoderclicn.
 * @param {object} options - Command, environment, timeout, and cancellation.
 * @returns {Promise<string[]>} Discovered model names.
 */
export async function listQoderModels({ command, env, timeoutMs = 15_000, signal }) {
  let stdout
  try {
    const result = await execFileAsync(command, ['--list-models'], {
      env,
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
      encoding: 'utf8',
      ...(signal === undefined ? {} : { signal }),
    })
    stdout = result.stdout
  } catch (error) {
    if (signal?.aborted) {
      throw qoderError('qoderclicn model discovery was aborted', 'ABORTED', { cause: error })
    }
    if (error?.code === 'ETIMEDOUT' || error?.killed === true) {
      throw qoderError(`qoderclicn --list-models timed out after ${timeoutMs}ms`, 'QODER_TIMEOUT', { cause: error })
    }
    const stderr = typeof error?.stderr === 'string' ? error.stderr : ''
    if (error?.code === 'ENOENT' || error?.code === 'EACCES') {
      throw qoderError(
        `Could not run qoderclicn: ${errorMessage(error)}. Install qoderclicn and run "qoderclicn login".`,
        'QODER_UNAVAILABLE',
        { cause: error },
      )
    }
    const detail = cleanDiagnostic(stderr || errorMessage(error))
    throw qoderError(
      `qoderclicn --list-models failed. Check that qoderclicn is logged in.${detail ? ` ${detail}` : ''}`,
      'QODER_UNAVAILABLE',
      { cause: error },
    )
  }

  const models = parseModelList(stdout)
  if (models.length === 0) {
    throw qoderError(
      'qoderclicn returned no models. Run "qoderclicn --list-models" after logging in.',
      'QODER_NO_MODELS',
    )
  }
  return models
}

/**
 * Build the isolated, non-interactive qoderclicn command line.
 * @param {object} options - Model, temp file paths, and optional token limit.
 * @returns {string[]} Arguments for the child process.
 */
export function buildQoderArgs({ model, systemPromptPath, mcpConfigPath, maxTokens }) {
  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--include-partial-messages',
    '--setting-sources', 'local',
    '--no-session-persistence',
    '--strict-mcp-config',
    '--tools', '',
    '--model', model,
  ]
  if (typeof systemPromptPath === 'string' && systemPromptPath.length > 0) {
    args.push('--append-system-prompt-file', systemPromptPath)
  }
  if (typeof mcpConfigPath === 'string' && mcpConfigPath.length > 0) {
    args.push('--mcp-config', mcpConfigPath, '--dangerously-skip-permissions')
  }
  if (maxTokens !== undefined) args.push('--max-output-tokens', String(maxTokens))
  return args
}

export { DEFAULT_COMMAND }
