// SPDX-License-Identifier: GPL-3.0-only
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { linkStore } from '../store.js'
const issuer = 'https://dive.stateroom.build'
const dir =
  process.env.DIVE_AGENT_DIR ||
  join(homedir(), 'Library', 'Application Support', 'Tesla Dive', '.dive')
const server = new McpServer({ name: 'tesla-dive', version: '1.0.0' })
function reply(text, isError = false) {
  return { content: [{ type: 'text', text }], isError }
}
async function request(action, degrees) {
  try {
    const link = linkStore(dir, issuer).get()
    if (!link) return reply('Link this Mac to Tesla Dive Cloud first.', true)
    const response = await fetch(issuer + '/agent/vehicle', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(55000),
      headers: {
        Authorization: 'Bearer ' + link,
        'Content-Type': 'application/json',
        'X-Dive': 'agent',
      },
      body: JSON.stringify({ action, degrees }),
    })
    if (!response.ok)
      return reply(
        'Request failed or was declined. Check the active Tesla Dive session and car selection.',
        true
      )
    return reply(JSON.stringify(await response.json()))
  } catch {
    return reply('Could not confirm the result. Check Tesla Dive before retrying.', true)
  }
}
server.registerTool(
  'tesla_dive_battery',
  {
    description: 'Read battery percentage for the car selected by the active Tesla Dive browser.',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  },
  () => request('battery')
)
server.registerTool(
  'tesla_dive_temperature',
  {
    description:
      'Ask the active Tesla Dive browser to confirm a cabin temperature change for its selected vehicle.',
    inputSchema: { degrees: z.number().int().min(18).max(26) },
  },
  ({ degrees }) => request('temperature', degrees)
)
await server.connect(new StdioServerTransport())
