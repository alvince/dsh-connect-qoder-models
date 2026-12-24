/**
 * qoderclicn executable discovery. Only Node.js built-ins are used so the
 * bundle needs no install-time dependencies.
 */

import { accessSync, constants, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join, resolve } from 'node:path'

const DEFAULT_COMMAND = 'qoderclicn'
const GUI_BIN_DIRS = ['/opt/homebrew/bin', '/usr/local/bin']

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

export { DEFAULT_COMMAND }
