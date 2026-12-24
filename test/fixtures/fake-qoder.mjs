#!/usr/bin/env node
/**
 * Deterministic qoderclicn stand-in for the adapter test suite. It supports
 * model listing, partial stream events, successful and error results, an
 * in-flight MCP tool call, and an indefinitely hanging request.
 */

import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)

function write(record) {
  process.stdout.write(`${JSON.stringify(record)}\n`)
}

function optionValue(name) {
  const index = args.indexOf(name)
  return index === -1 ? undefined : args[index + 1]
}

function zeroUsage() {
  return {
    input_tokens: 0,
    output_tokens: 0,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
  }
}

function delay(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds))
}

if (args.includes('--list-models')) {
  process.stdout.write('MODEL\nFake-One\nFake-Two\nFake-One\n')
  process.exit(0)
}

const prompt = readFileSync(0, 'utf8')

async function emitNormalResponse() {
  write({ type: 'system', subtype: 'init' })
  write({
    type: 'stream_event',
    event: {
      type: 'message_start',
      message: { role: 'assistant', content: [], usage: zeroUsage() },
    },
  })
  write({
    type: 'stream_event',
    event: {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'thinking', thinking: '' },
    },
  })
  write({
    type: 'stream_event',
    event: {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'thinking_delta', thinking: 'Checking the request.' },
    },
  })
  write({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } })
  write({
    type: 'stream_event',
    event: {
      type: 'content_block_start',
      index: 1,
      content_block: { type: 'text', text: '' },
    },
  })
  write({
    type: 'stream_event',
    event: {
      type: 'content_block_delta',
      index: 1,
      delta: { type: 'text_delta', text: 'Hello' },
    },
  })
  write({
    type: 'stream_event',
    event: {
      type: 'content_block_delta',
      index: 1,
      delta: { type: 'text_delta', text: ' from fake' },
    },
  })
  write({ type: 'stream_event', event: { type: 'content_block_stop', index: 1 } })
  write({
    type: 'stream_event',
    event: {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn' },
      usage: zeroUsage(),
    },
  })
  write({ type: 'stream_event', event: { type: 'message_stop' } })
  write({
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'Checking the request.' },
        { type: 'text', text: 'Hello from fake' },
      ],
      usage: zeroUsage(),
    },
  })
  write({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'Hello from fake',
    stop_reason: 'end_turn',
    usage: zeroUsage(),
    modelUsage: {
      fake: {
        inputTokens: 3,
        outputTokens: 5,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
      },
    },
  })
  await delay(10)
  process.exit(0)
}

async function emitErrorResponse() {
  write({
    type: 'result',
    subtype: 'error_during_execution',
    is_error: true,
    result: 'fake failure',
  })
  await delay(10)
  process.exit(0)
}

async function emitToolCall() {
  const mcpConfigPath = optionValue('--mcp-config')
  const config = JSON.parse(readFileSync(mcpConfigPath, 'utf8'))
  const server = config.mcpServers.dsh
  const bridge = spawn(server.command, server.args, {
    env: { ...process.env, ...server.env },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const responses = new Map()
  let nextId = 1
  const lines = createInterface({ input: bridge.stdout })
  lines.on('line', (line) => {
    if (!line.trim()) return
    const message = JSON.parse(line)
    const waiter = responses.get(message.id)
    if (waiter === undefined) return
    responses.delete(message.id)
    waiter(message)
  })
  function bridgeRequest(method, params) {
    const id = nextId
    nextId += 1
    const response = new Promise(resolve => responses.set(id, resolve))
    bridge.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    return response
  }

  await bridgeRequest('initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'fake-qoder', version: '0.1.0' },
  })
  bridge.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
  const listed = await bridgeRequest('tools/list', {})
  const toolName = listed.result.tools[0].name

  write({
    type: 'stream_event',
    event: {
      type: 'message_start',
      message: { role: 'assistant', content: [], usage: zeroUsage() },
    },
  })
  write({
    type: 'stream_event',
    event: {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' },
    },
  })
  write({
    type: 'stream_event',
    event: {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: 'Calling the harness tool.' },
    },
  })
  write({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } })
  write({
    type: 'stream_event',
    event: {
      type: 'message_delta',
      delta: { stop_reason: 'tool_use' },
      usage: zeroUsage(),
    },
  })
  write({ type: 'stream_event', event: { type: 'message_stop' } })

  bridgeRequest('tools/call', {
    name: toolName,
    arguments: { text: 'from-fake' },
  })
  setInterval(() => {}, 1000)
}

if (prompt.includes('TRIGGER_ERROR')) {
  await emitErrorResponse()
} else if (prompt.includes('TRIGGER_HANG')) {
  setInterval(() => {}, 1000)
} else if (prompt.includes('USE_TOOL') && optionValue('--mcp-config')) {
  await emitToolCall()
} else {
  await emitNormalResponse()
}
