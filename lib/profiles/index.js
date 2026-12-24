/**
 * Registry of qoderclicn version profiles. Each profile owns the knowledge
 * needed to reuse one CLI generation, so a future CLI release can add a new
 * profile without touching the adapter or HTTP layers.
 */

import * as v1_2 from './v1_2.js'

const PROFILES = Object.freeze([v1_2])

/**
 * Parse the first semantic version tuple found in text.
 * @param {string} text - Version output or version-like text.
 * @returns {{major: number, minor: number, patch: number, raw: string} | undefined} Parsed version.
 */
export function parseVersion(text) {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(String(text ?? ''))
  if (match === null) return undefined
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    raw: match[0],
  }
}

function compareTuples(left, right) {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index]
  }
  return 0
}

function tupleOf(text) {
  const parsed = parseVersion(text)
  if (parsed === undefined) throw new Error(`Invalid profile version boundary: ${text}`)
  return [parsed.major, parsed.minor, parsed.patch]
}

/**
 * Pick the profile matching a CLI version, or undefined when unsupported.
 * @param {string} versionText - Output from `qoderclicn --version`.
 * @returns {object | undefined} Matching profile module namespace.
 */
export function resolveProfile(versionText) {
  const parsed = parseVersion(versionText)
  if (parsed === undefined) return undefined
  const current = [parsed.major, parsed.minor, parsed.patch]
  return PROFILES.find((profile) => {
    const min = tupleOf(profile.versionRange.min)
    const max = tupleOf(profile.versionRange.maxExclusive)
    return compareTuples(current, min) >= 0 && compareTuples(current, max) < 0
  })
}

/**
 * Human-readable list of supported CLI generations for error messages.
 * @returns {string} Supported ranges.
 */
export function supportedVersionLabel() {
  return PROFILES.map(profile => profile.versionRange.label).join(', ')
}
