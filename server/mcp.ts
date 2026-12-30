import type { Client } from '@libsql/client'
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { newQuest, questReference } from '../shared/protocol.ts'
import { authorized, challengeHeader } from './oauth.ts'
import { createQuest, findQuest } from './quests.ts'

const quest = z.object({
  reference: z.string(),
  title: z.string(),
  status: z.enum(['todo', 'doing', 'done', 'deleted']).describe('done : validée dans l’app ; deleted : supprimée dans l’app, seule la référence est conservée'),
  dueDate: z.string().nullable(),
  completedAt: z.string().nullable(),
})

function result<T extends object>(value: T) {
  return { structuredContent: { ...value }, content: [{ type: 'text' as const, text: JSON.stringify(value) }] }
}

async function attempt<T extends object>(run: () => Promise<T>) {
  try { return result(await run()) } catch (error) {
    console.error('MCP tool', error instanceof Error ? error.message : 'Unknown error')
    return { isError: true, content: [{ type: 'text' as const, text: 'Dashboard House : la base de données n’a pas répondu. Aucune création n’est confirmée ; le même appel peut être relancé sans risque de doublon.' }] }
  }
}

function server(db: Client) {
  const mcp = new McpServer({ name: 'dashboard-house', version: '1.0.0' })
  mcp.registerTool('find_quest', {
    title: 'Chercher une quête',
    description: 'Cherche une quête de Dashboard House par sa référence externe exacte, y compris si elle est déjà validée ou supprimée. Renvoie quest = null si la référence n’a jamais servi.',
    inputSchema: z.object({ reference: questReference }),
    outputSchema: z.object({ quest: quest.nullable() }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, ({ reference }) => attempt(async () => ({ quest: await findQuest(db, reference) })))
  mcp.registerTool('create_quest', {
    title: 'Créer une quête',
    description: 'Crée une quête partagée dans Dashboard House. La référence externe est unique : si elle existe déjà, même pour une quête validée ou supprimée, rien n’est créé ni modifié, created vaut false et la quête existante est renvoyée.',
    inputSchema: newQuest,
    outputSchema: z.object({ created: z.boolean(), quest }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, input => attempt(() => createQuest(db, input)))
  return mcp
}

export async function mcp(req: Request, getDb: () => Client, env: NodeJS.ProcessEnv) {
  const reply = (status: number, error: string, headers = {}) =>
    Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store', ...headers } })
  const origin = req.headers.get('origin')
  if (origin && ![new URL(req.url).origin, 'https://claude.ai', 'https://claude.com'].includes(origin)) return reply(403, 'origin')
  try {
    const db = getDb()
    if (!await authorized(req, db, env)) return reply(401, 'invalid_token', { 'WWW-Authenticate': challengeHeader(req) })
    const response = await createMcpHandler(() => server(db), {
      maxRequestBodySize: 20_000,
      onerror: error => console.error('MCP', error.message),
    }).fetch(req)
    response.headers.set('Cache-Control', 'no-store')
    return response
  } catch (error) {
    console.error('MCP', error instanceof Error ? error.message : 'Unknown error')
    return reply(503, 'server')
  }
}
