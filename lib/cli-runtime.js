/**
 * Direct Qoder gateway client. It reuses the installed qoderclicn binary's
 * embedded auth/signing WASM and the CLI's saved login store, but performs
 * model discovery and inference itself without starting the CLI agent loop.
 */

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { buildChildEnv, resolveExecutable, DEFAULT_COMMAND } from './cli.js'
import { cleanDiagnostic, errorMessage, qoderError } from './errors.js'
import { parseVersion, resolveProfile, supportedVersionLabel } from './profiles/index.js'

const execFileAsync = promisify(execFile)
const VERSION_TIMEOUT_MS = 15_000
const REFRESH_TIMEOUT_MS = 30_000
const TOKEN_EXPIRY_SKEW_SECONDS = 60
const LOADED_GLUE = new Map()

function execOptions(env, timeout) {
  return { env, timeout, maxBuffer: 1024 * 1024, windowsHide: true, encoding: 'utf8' }
}

async function loadGlueModule(glueSource, wasmBytes) {
  const digest = createHash('sha256')
    .update(glueSource)
    .update(wasmBytes)
    .digest('hex')
  if (LOADED_GLUE.has(digest)) return await LOADED_GLUE.get(digest)
  const pending = (async () => {
    const encoded = Buffer.from(glueSource, 'utf8').toString('base64')
    const glue = await import(`data:text/javascript;base64,${encoded}`)
    glue.initSync({ module: new WebAssembly.Module(wasmBytes) })
    return glue
  })()
  LOADED_GLUE.set(digest, pending)
  try {
    return await pending
  } catch (error) {
    LOADED_GLUE.delete(digest)
    throw error
  }
}

function headersToObject(headers) {
  const out = {}
  if (headers === null || typeof headers !== 'object' || typeof headers.forEach !== 'function') {
    throw new Error('WASM request preparation returned invalid headers')
  }
  headers.forEach((value, name) => {
    out[name] = value
  })
  return out
}

function credentialDigest(credentials) {
  return createHash('sha256').update(JSON.stringify(credentials)).digest('hex')
}

function hasLoginExpiredDetails(payload) {
  if (payload === null || typeof payload !== 'object') return false
  const details = payload.error !== null && typeof payload.error === 'object' ? payload.error : payload
  const code = details.code
  if (code === 105 || code === '105') return true
  return typeof details.message === 'string' && /login\s+expired/i.test(details.message)
}

/**
 * Detect a gateway authentication rejection, including Qoder's HTTP 403
 * code 105 Login Expired response.
 * @param {number} status - HTTP response status.
 * @param {string} bodyText - Error response body.
 * @returns {boolean} Whether the request should refresh credentials and retry.
 */
export function isQoderAuthRejection(status, bodyText) {
  if (status === 401) return true
  if (status !== 403 || typeof bodyText !== 'string' || bodyText.length === 0) return false
  try {
    return hasLoginExpiredDetails(JSON.parse(bodyText))
  } catch {
    return /login\s+expired/i.test(bodyText)
  }
}

/**
 * Owns one qoderclicn installation: version-profile selection, embedded WASM
 * loading, credential decryption, request signing, and direct gateway access.
 */
export class QoderCliRuntime {
  /**
   * @param {object} [options] - Command, environment, logger, and optional fetch implementation.
   */
  constructor({
    command,
    env = buildChildEnv(),
    logger,
    fetchImpl = fetch,
    versionTimeoutMs = VERSION_TIMEOUT_MS,
    refreshTimeoutMs = REFRESH_TIMEOUT_MS,
  } = {}) {
    this.env = env
    this.command = resolveExecutable(command ?? DEFAULT_COMMAND, env)
    this.logger = logger
    this.fetchImpl = fetchImpl
    this.versionTimeoutMs = versionTimeoutMs
    this.refreshTimeoutMs = refreshTimeoutMs
    this.loaded = undefined
    this.glue = undefined
    this.profile = undefined
    this.version = undefined
    this.context = undefined
    this.machineId = undefined
    this.credentialDigest = undefined
  }

  async load() {
    if (this.loaded !== undefined) return await this.loaded
    this.loaded = this.loadInstallation()
    try {
      return await this.loaded
    } catch (error) {
      this.loaded = undefined
      throw error
    }
  }

  async loadInstallation() {
    let stdout
    try {
      const result = await execFileAsync(this.command, ['--version'], execOptions(this.env, this.versionTimeoutMs))
      stdout = result.stdout
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'EACCES') {
        throw qoderError(
          `Could not run qoderclicn (${this.command}): ${errorMessage(error)}. Install qoderclicn and run "qoderclicn login".`,
          'QODER_CLI_UNAVAILABLE',
          { cause: error },
        )
      }
      const detail = cleanDiagnostic(typeof error?.stderr === 'string' ? error.stderr : errorMessage(error))
      throw qoderError(
        `Could not determine the qoderclicn version${detail.length > 0 ? `: ${detail}` : ''}`,
        'QODER_CLI_UNAVAILABLE',
        { cause: error },
      )
    }

    const parsed = parseVersion(stdout)
    if (parsed === undefined) {
      throw qoderError(`qoderclicn returned an unrecognized version: ${cleanDiagnostic(stdout)}`, 'QODER_CLI_VERSION_UNKNOWN')
    }
    const profile = resolveProfile(parsed.raw)
    if (profile === undefined) {
      throw qoderError(
        `qoderclicn ${parsed.raw} is not supported. Supported CLI versions: ${supportedVersionLabel()}.`,
        'UNSUPPORTED_CLI_VERSION',
      )
    }

    let binaryPath
    try {
      binaryPath = realpathSync(this.command)
    } catch {
      binaryPath = this.command
    }
    let binaryText
    try {
      binaryText = readFileSync(binaryPath).toString('latin1')
    } catch (error) {
      throw qoderError(`Could not read the installed qoderclicn binary at ${binaryPath}: ${errorMessage(error)}`, 'QODER_CLI_UNAVAILABLE', { cause: error })
    }

    const glueSource = profile.extractGlueSource(binaryText)
    const wasmBytes = profile.extractWasmBytes(binaryText)
    if (glueSource === undefined || wasmBytes === undefined) {
      throw qoderError(
        `qoderclicn ${parsed.raw} matches the supported version range but its embedded auth module layout is unrecognized. The plugin's CLI profile needs an update.`,
        'QODER_CLI_PROFILE_MISMATCH',
      )
    }

    let glue
    try {
      glue = await loadGlueModule(glueSource, wasmBytes)
    } catch (error) {
      throw qoderError(`Could not load the embedded qoderclicn auth module: ${errorMessage(error)}`, 'QODER_CLI_PROFILE_MISMATCH', { cause: error })
    }
    for (const name of profile.requiredGlueExports) {
      if (typeof glue[name] !== 'function' && typeof glue[name] !== 'object') {
        throw qoderError(
          `qoderclicn ${parsed.raw} embedded auth module is missing ${name}; the plugin's CLI profile needs an update.`,
          'QODER_CLI_PROFILE_MISMATCH',
        )
      }
    }

    this.profile = profile
    this.version = parsed.raw
    this.glue = glue
    return this
  }

  /** @returns {string} qoderclicn config home (defaults to ~/.qoder-cn). */
  configHome() {
    const override = this.env[this.profile.configDirEnv]
    if (typeof override === 'string' && override.length > 0 && isAbsolute(override)) return override
    const home = typeof this.env.HOME === 'string' && this.env.HOME.length > 0 ? this.env.HOME : homedir()
    return join(home, this.profile.configDirName)
  }

  authFiles() {
    const authDir = join(this.configHome(), '.auth')
    return {
      user: join(authDir, 'user'),
      machineId: join(authDir, 'machine_id'),
    }
  }

  readCredentials() {
    const files = this.authFiles()
    if (!existsSync(files.user) || !existsSync(files.machineId)) {
      throw qoderError(
        `No qoderclicn login was found in ${this.configHome()}. Run "qoderclicn login" first.`,
        'QODER_AUTH_MISSING',
      )
    }
    let cipherText, machineId
    try {
      cipherText = readFileSync(files.user, 'utf8').trim()
      machineId = readFileSync(files.machineId, 'utf8').trim()
    } catch (error) {
      throw qoderError(`Could not read qoderclicn credentials: ${errorMessage(error)}`, 'QODER_AUTH_FAILED', { cause: error })
    }
    if (cipherText.length === 0 || machineId.length < 16) {
      throw qoderError('qoderclicn credentials are incomplete. Run "qoderclicn login" again.', 'QODER_AUTH_FAILED')
    }
    let credentials
    try {
      credentials = JSON.parse(this.glue.credential_storage_decrypt(cipherText, machineId.slice(0, 16)))
    } catch (error) {
      throw qoderError(`Could not decrypt qoderclicn credentials: ${errorMessage(error)}`, 'QODER_AUTH_FAILED', { cause: error })
    }
    if (typeof credentials?.access_token !== 'string' || credentials.access_token.length === 0) {
      throw qoderError('qoderclicn credentials contain no access token. Run "qoderclicn login" again.', 'QODER_AUTH_FAILED')
    }
    this.machineId = machineId
    return credentials
  }

  isExpiring(credentials) {
    const expiry = Number(credentials.expire_time)
    if (!Number.isFinite(expiry) || expiry <= 0) return false
    return expiry <= Math.floor(Date.now() / 1000) + TOKEN_EXPIRY_SKEW_SECONDS
  }

  buildContext(credentials) {
    const runtimeFields = JSON.parse(this.glue.generate_runtime_auth_fields(JSON.stringify({
      uid: credentials.uid,
      security_oauth_token: credentials.security_oauth_token,
      organization_id: credentials.organization_id,
      organization_tags: credentials.organization_tags,
      data_policy_agreed: credentials.data_policy_agreed,
    })))
    const userInfoJson = JSON.stringify({
      uid: credentials.uid,
      encrypt_user_info: runtimeFields.encrypt_user_info,
      key: runtimeFields.key,
      organization_id: credentials.organization_id,
      organization_tags: credentials.organization_tags,
      data_policy_agreed: credentials.data_policy_agreed,
    })
    this.closeContext()
    this.context = new this.glue.QoderContext(this.machineId, this.version, userInfoJson, '{}')
    this.credentialDigest = credentialDigest(credentials)
  }

  /**
   * Delegate credential renewal to qoderclicn's restore validation: the CLI
   * refreshes browser sessions through their refresh token and exchanges
   * personal access tokens through its own login flow, then persists both.
   */
  async runCliRefresh() {
    try {
      await execFileAsync(this.command, ['status', '--output', 'json'], execOptions(this.env, this.refreshTimeoutMs))
    } catch (error) {
      const detail = cleanDiagnostic(typeof error?.stderr === 'string' ? error.stderr : errorMessage(error))
      throw qoderError(
        `qoderclicn token refresh failed. Run "qoderclicn login" again.${detail.length > 0 ? ` ${detail}` : ''}`,
        'QODER_AUTH_REFRESH_FAILED',
        { cause: error },
      )
    }
  }

  async ensureContext() {
    await this.load()
    let credentials = this.readCredentials()
    if (this.context !== undefined && this.credentialDigest === credentialDigest(credentials)) return this
    this.closeContext()
    if (this.isExpiring(credentials)) {
      await this.runCliRefresh()
      credentials = this.readCredentials()
    }
    const expiry = Number(credentials.expire_time)
    if (Number.isFinite(expiry) && expiry > 0 && expiry <= Math.floor(Date.now() / 1000)) {
      throw qoderError('The saved qoderclicn access token has expired. Run "qoderclicn login" again.', 'QODER_AUTH_EXPIRED')
    }
    this.buildContext(credentials)
    return this
  }

  closeContext() {
    if (this.context === undefined) return
    try {
      this.context.free?.()
    } catch {
      // Ignore a context that the WASM module already released.
    }
    this.context = undefined
  }

  /** Release the native WASM context owned by this runtime. */
  close() {
    this.closeContext()
  }

  /** Refresh credentials through the CLI's own login store, then rebuild signing state. */
  async reauthenticate() {
    this.closeContext()
    await this.runCliRefresh()
    return await this.ensureContext()
  }

  collectSigned(result, includeBody) {
    try {
      const headers = headersToObject(result.headers)
      const body = result.body
      if (includeBody && body === undefined) {
        throw new Error('WASM inference request preparation returned an empty body')
      }
      return {
        url: result.url,
        headers,
        ...(body === undefined ? {} : { body }),
      }
    } finally {
      result.free?.()
    }
  }

  prepareModelListRequest() {
    const result = this.context.prepareRequest(
      this.profile.endpoint.gatewayBaseUrl,
      this.profile.endpoint.modelListPath,
      'GET',
      'auth',
      undefined,
      JSON.stringify({ Accept: 'application/json' }),
    )
    return this.collectSigned(result, false)
  }

  prepareInferenceRequest(body, { modelKey, modelSource }) {
    const result = this.context.prepareInferRequest(
      this.profile.endpoint.gatewayBaseUrl,
      JSON.stringify(body),
      modelKey,
      modelSource,
    )
    return this.collectSigned(result, true)
  }

  abortError(signal, error) {
    return qoderError('Qoder request aborted', 'ABORTED', { cause: error ?? signal?.reason })
  }

  async request(url, init, signal, code) {
    try {
      return await this.fetchImpl(url, { ...init, signal })
    } catch (error) {
      if (signal?.aborted === true || error?.name === 'AbortError') throw this.abortError(signal, error)
      throw qoderError(`Could not reach the Qoder gateway: ${errorMessage(error)}`, code, { cause: error })
    }
  }

  /**
   * Fetch the signed-in user's Qoder model catalog directly.
   * @param {{signal?: AbortSignal}} [options] - Cancellation.
   * @returns {Promise<object>} Raw catalog JSON keyed by model group.
   */
  async fetchModels({ signal } = {}) {
    await this.ensureContext()
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (signal?.aborted) throw this.abortError(signal)
      const request = this.prepareModelListRequest()
      const response = await this.request(request.url, { method: 'GET', headers: request.headers }, signal, 'QODER_NETWORK_ERROR')
      if (response.ok) return await response.json()
      const text = await response.text().catch(() => '')
      const detail = cleanDiagnostic(text)
      if (isQoderAuthRejection(response.status, text)) {
        if (attempt === 0) {
          await this.reauthenticate()
          continue
        }
        throw qoderError(
          `Qoder model list was rejected after refreshing the CLI login: HTTP ${response.status}${detail.length > 0 ? `: ${detail.slice(0, 300)}` : ''}`,
          'QODER_AUTH_REJECTED',
        )
      }
      throw qoderError(
        `Qoder model list failed with HTTP ${response.status}${detail.length > 0 ? `: ${detail.slice(0, 300)}` : ''}`,
        'QODER_MODEL_LIST_FAILED',
      )
    }
    throw qoderError('Qoder model list was rejected after refreshing the CLI login.', 'QODER_AUTH_REJECTED')
  }

  /**
   * Stream one direct inference call. The returned Response body is an SSE stream.
   * @param {object} body - Remote-chat request body before WASM signing.
   * @param {{modelKey: string, modelSource: string, signal?: AbortSignal}} options - Route and cancellation.
   * @returns {Promise<Response>} Successful streaming response.
   */
  async fetchChat(body, { modelKey, modelSource, signal }) {
    await this.ensureContext()
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (signal?.aborted) throw this.abortError(signal)
      const request = this.prepareInferenceRequest(body, { modelKey, modelSource })
      const response = await this.request(request.url, { method: 'POST', headers: request.headers, body: request.body }, signal, 'QODER_NETWORK_ERROR')
      if (response.ok) return response
      const text = await response.text().catch(() => '')
      const detail = cleanDiagnostic(text)
      if (isQoderAuthRejection(response.status, text)) {
        if (attempt === 0) {
          await this.reauthenticate()
          continue
        }
        throw qoderError(
          `Qoder inference was rejected after refreshing the CLI login: HTTP ${response.status}${detail.length > 0 ? `: ${detail.slice(0, 500)}` : ''}`,
          'QODER_AUTH_REJECTED',
        )
      }
      throw qoderError(
        `Qoder inference failed with HTTP ${response.status}${detail.length > 0 ? `: ${detail.slice(0, 500)}` : ''}`,
        'QODER_INFERENCE_FAILED',
      )
    }
    throw qoderError('Qoder inference was rejected after refreshing the CLI login.', 'QODER_AUTH_REJECTED')
  }
}

/**
 * Create a direct Qoder runtime for the configured CLI command.
 * @param {object} [options] - Runtime options.
 * @returns {QoderCliRuntime} Runtime instance.
 */
export function createQoderRuntime(options = {}) {
  return new QoderCliRuntime(options)
}
