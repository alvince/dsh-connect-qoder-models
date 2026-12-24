/**
 * Minimal MCP stdio server launched by qoderclicn. It exposes the current
 * DeepSeek Harness request's tools through a loopback broker and holds any
 * tool invocation open for the adapter to translate into a DSH tool call.
 */

import { createInterface } from 'node:readline'

const endpoint = process.env.DSH_QODER_MCP_URL
const token = process.env.DSH_QODER_MCP_TOKEN

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function sendResult(id, result) {
  send({ jsonrpc: '2.0', id, result })
}

function sendError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } })
}

function bridgeUrl(path) {
  if (typeof endpoint !== 'string' || endpoint.length === 0) throw new Error('missing broker URL')
  return `${endpoint}${path}`
}

async function listTools() {
  const response = await fetch(bridgeUrl('/tools'), {
    headers: { authorization: `Bearer ${token}` },
  })
  if (!response.ok) throw new Error(`broker tools request failed with ${response.status}`)
  return await response.json()
}

async function callTool(params) {
  const response = await fetch(bridgeUrl('/call'), {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      name: params?.name,
      arguments: params?.arguments ?? {},
    }),
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(`broker tool call failed with ${response.status}${detail ? `: ${detail}` : ''}`)
  }
  return await response.json()
}

async function handleRequest(message) {
  const { id, method } = message
  if (method === 'initialize') {
    const requestedVersion = message.params?.protocolVersion
    sendResult(id, {
      protocolVersion: typeof requestedVersion === 'string' ? requestedVersion : '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'dsh-tools', version: '0.1.0' },
    })
    return
  }
  if (method === 'ping') {
    sendResult(id, {})
    return
  }
  if (method === 'tools/list') {
    try {
      const catalog = await listTools()
      const tools = Array.isArray(catalog.tools)
        ? catalog.tools.map(tool => ({
          name: tool.name,
          description: typeof tool.description === 'string' ? tool.description : '',
          inputSchema: tool.parameters ?? { type: 'object', properties: {} },
        }))
        : []
      sendResult(id, { tools })
    } catch (error) {
      sendError(id, -32000, error instanceof Error ? error.message : 'tools/list failed')
    }
    return
  }
  if (method === 'tools/call') {
    // Deliberately leave the request unanswered. The adapter closes the broker
    // and terminates qoderclicn as soon as this call has been recorded.
    callTool(message.params).then(() => {
      sendError(id, -32000, 'tool call was deferred to DeepSeek Harness')
    }).catch(() => {
      // The process normally exits before the held request settles.
    })
    return
  }
  if (id !== undefined) sendError(id, -32601, `method not found: ${String(method)}`)
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
input.on('line', (line) => {
  if (!line.trim()) return
  let message
  try {
    message = JSON.parse(line)
  } catch {
    sendError(null, -32700, 'parse error')
    return
  }
  if (message.method === 'notifications/initialized' || message.method === 'notifications/cancelled') return
  if (message.id === undefined && message.method !== undefined) return
  handleRequest(message).catch((error) => {
    if (message.id !== undefined) {
      sendError(message.id, -32603, error instanceof Error ? error.message : 'internal error')
    }
  })
})
input.on('close', () => process.exit(0))
