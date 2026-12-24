/**
 * Version profile for qoderclicn 1.2.x compiled binaries. It locates the
 * embedded auth/signing WASM and its wasm-bindgen glue by structural markers
 * inside the installed executable and names the gateway endpoints that
 * generation uses.
 */

export const versionRange = Object.freeze({
  min: '1.2.0',
  maxExclusive: '1.3.0',
  label: '1.2.x (tested with 1.2.4)',
})

export const endpoint = Object.freeze({
  gatewayBaseUrl: 'https://gateway.qoder.com.cn',
  modelListPath: '/algo/api/v2/model/list',
  modelSource: 'system',
})

export const configDirName = '.qoder-cn'
export const configDirEnv = 'QODER_CONFIG_DIR'

export const requiredExports = Object.freeze([
  'credential_storage_decrypt',
  'credential_storage_encrypt',
  'generate_runtime_auth_fields',
  'qodercontext_new',
  'qodercontext_prepareRequest',
  'qodercontext_prepareInferRequest',
  'decrypt_server_response',
])

export const requiredGlueExports = Object.freeze([
  'QoderContext',
  'credential_storage_decrypt',
  'generate_runtime_auth_fields',
  'initSync',
])

const GLUE_CALL_MARKER = 'n.qodercontext_prepareInferRequest('
const WASM_BASE64_PATTERN = /AGFzbQ[A-Za-z0-9+/]{1000,}={0,2}/g

/**
 * Find the wasm-bindgen JS glue module line that wraps the auth/signing WASM.
 * @param {string} binaryText - Binary contents decoded as latin1.
 * @returns {string | undefined} UTF-8 JS module source, when present.
 */
export function extractGlueSource(binaryText) {
  let index = 0
  while ((index = binaryText.indexOf(GLUE_CALL_MARKER, index)) !== -1) {
    const lineStart = binaryText.lastIndexOf('\n', index) + 1
    const lineEnd = binaryText.indexOf('\n', index)
    const end = lineEnd === -1 ? binaryText.length : lineEnd
    const line = binaryText.slice(lineStart, end)
    index += GLUE_CALL_MARKER.length
    if (line.length < 2000 || line.length > 200000) continue
    if (!line.includes('credential_storage_decrypt')) continue
    if (!line.includes('qodercontext_prepareInferRequest')) continue
    if (!line.includes('export{')) continue
    return Buffer.from(line, 'latin1').toString('utf8')
  }
  return undefined
}

function compileCandidate(bytes) {
  try {
    const module = new WebAssembly.Module(bytes)
    const names = new Set(WebAssembly.Module.exports(module).map(entry => entry.name))
    if (!requiredExports.every(name => names.has(name))) return undefined
    return module
  } catch {
    return undefined
  }
}

/**
 * Extract the embedded auth/signing WASM module from the CLI binary.
 * Candidates are identified by the generated export table instead of offsets.
 * @param {string} binaryText - Binary contents decoded as latin1.
 * @returns {Buffer | undefined} Validated WASM bytes, when present.
 */
export function extractWasmBytes(binaryText) {
  for (const match of binaryText.matchAll(WASM_BASE64_PATTERN)) {
    const bytes = Buffer.from(match[0], 'base64')
    if (bytes.length < 100000) continue
    if (compileCandidate(bytes) !== undefined) return bytes
  }
  return undefined
}
