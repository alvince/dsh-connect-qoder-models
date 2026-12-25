/**
 * Resolve packages owned by the Harness installation rather than this plugin.
 * A workspace-linked bundle resolves modules from its real path, so the
 * profile's copy of a Harness package is not on its module lookup path.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

function dshHome(env = process.env) {
  return env.DSH_HOME?.trim() || join(homedir(), '.dsh')
}

function children(parent) {
  try {
    return readdirSync(parent, { withFileTypes: true })
      .filter(entry => entry.isDirectory() || entry.isSymbolicLink())
      .map(entry => join(parent, entry.name))
  } catch {
    return []
  }
}

function harnessRoots(env = process.env) {
  const home = dshHome(env)
  const roots = []
  const profileDir = env.DSH_PROFILE_DIR?.trim()
  if (profileDir) roots.push(profileDir)
  const profile = env.DSH_PROFILE?.trim()
  if (profile) roots.push(join(home, 'profiles', profile))
  roots.push(...children(join(home, 'profiles')))
  roots.push(
    join(home, 'dsh-runtimes', 'dsh-primary-runtime'),
    ...children(join(home, 'dsh-runtimes')),
  )
  return [...new Set(roots)]
}

async function loadFrom(root, name) {
  try {
    const require = createRequire(join(root, 'noop.cjs'))
    const manifest = require.resolve(`${name}/package.json`)
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'))
    const entry = pkg.exports?.['.']?.import ?? pkg.module ?? pkg.main
    if (typeof entry !== 'string') return undefined
    const file = join(dirname(manifest), entry)
    if (!existsSync(file)) return undefined
    return await import(pathToFileURL(file).href)
  } catch {
    return undefined
  }
}

const cache = new Map()

/**
 * Load a package from the Harness installation, or `undefined`.
 * @param {string} name - Package name, e.g. `@deepseek-ai/schemastery`.
 * @returns {Promise<unknown>} The module's default export when it has one, else the namespace.
 */
export async function loadHarnessPackage(name) {
  if (cache.has(name)) return cache.get(name)
  let found
  for (const root of harnessRoots()) {
    const module = await loadFrom(root, name)
    if (module === undefined) continue
    const value = module.default ?? module
    if (value !== undefined && value !== null) {
      found = value
      break
    }
  }
  cache.set(name, found)
  return found
}
