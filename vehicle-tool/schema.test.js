// SPDX-License-Identifier: GPL-3.0-only
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { testDirectory } from '../test/temp.js'
import { resolve } from 'node:path'

test('the vehicle tool advertises bounded integer temperatures without a linked Mac', async (t) => {
  const client = new Client({ name: 'schema-test', version: '1.0.0' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve('vehicle-tool/index.js')],
    env: { DIVE_AGENT_DIR: resolve(testDirectory(t)) },
  })
  t.after(() => client.close())
  await client.connect(transport)
  const { tools } = await client.listTools()
  const { inputSchema } = tools.find((tool) => tool.name === 'tesla_dive_temperature')
  const { type, minimum, maximum } = inputSchema.properties.degrees
  assert.equal(type, 'integer')
  assert.equal(minimum, 18)
  assert.equal(maximum, 26)
  assert.ok(inputSchema.required.includes('degrees'))
})
