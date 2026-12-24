/**
 * Per-request loopback broker between the adapter and its MCP stdio bridge.
 * The bridge fetches tool schemas and reports tool invocations. Tool-call
 * responses are held open until the adapter terminates the qoderclicn child,
 * so the CLI cannot execute a harness tool on its own.
 */

import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'

const MAX_BODY_BYTES = 1024 * 1024

function writeJson(response, status, body) {
  if (response.writableEnded) return
  const payload = JSON.stringify(body)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  })
  response.end(payload)
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let bytes = 0
    request.on('data', (chunk) => {
      bytes += chunk.length
      if (bytes > MAX_BODY_BYTES) {
        reject(new Error('request body is too large'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

function schemaFor(tool) {
  const parameters = tool?.parameters
  if (parameters && typeof parameters === 'object' && !Array.isArray(parameters)) return parameters
  return { type: 'object', properties: {} }
}

/**
 * Start an authenticated loopback tool broker for one model request.
 * @param {object} options - Tool schemas and callback for invocations.
 * @returns {Promise<{url: string, token: string, close: () => Promise<void>}>} Broker handle.
 */
export async function startToolBroker({ tools, onCall }) {
  const exposedTools = tools
    .filter(tool => tool && typeof tool.name === 'string' && tool.name.length > 0 && tool.deferLoading !== true)
  const allowed = new Map(exposedTools.map(tool => [tool.name, tool]))
  const token = randomBytes(24).toString('hex')
  const pendingResponses = new Set()
  let closed = false

  const server = createServer((request, response) => {
    handleRequest(request, response).catch((error) => {
      if (!response.headersSent) writeJson(response, 500, { error: error instanceof Error ? error.message : 'Broker error' })
    })
  })

  async function handleRequest(request, response) {
    if (closed) {
      writeJson(response, 503, { error: 'broker is closed' })
      return
    }
    if (request.headers.authorization !== `Bearer ${token}`) {
      writeJson(response, 401, { error: 'unauthorized' })
      return
    }
    if (request.method === 'GET' && request.url === '/tools') {
      writeJson(response, 200, {
        tools: exposedTools.map(tool => ({
          name: tool.name,
          description: typeof tool.description === 'string' ? tool.description : '',
          parameters: schemaFor(tool),
        })),
      })
      return
    }
    if (request.method === 'POST' && request.url === '/call') {
      let parsed
      try {
        parsed = JSON.parse(await readBody(request))
      } catch {
        writeJson(response, 400, { error: 'invalid JSON body' })
        return
      }
      const name = parsed?.name
      const args = parsed?.arguments ?? {}
      if (typeof name !== 'string' || !allowed.has(name)) {
        writeJson(response, 404, { error: `unknown tool: ${String(name)}` })
        return
      }
      if (args === null || typeof args !== 'object' || Array.isArray(args)) {
        writeJson(response, 400, { error: 'tool arguments must be an object' })
        return
      }
      try {
        onCall({ name, arguments: args })
      } catch (error) {
        writeJson(response, 500, { error: error instanceof Error ? error.message : 'tool callback failed' })
        return
      }
      pendingResponses.add(response)
      request.on('close', () => pendingResponses.delete(response))
      return
    }
    writeJson(response, 404, { error: 'not found' })
  }

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const address = server.address()
  const url = `http://127.0.0.1:${address.port}`

  return {
    url,
    token,
    async close() {
      if (closed) return
      closed = true
      for (const response of pendingResponses) response.destroy()
      pendingResponses.clear()
      await new Promise((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections?.()
      })
    },
  }
}
