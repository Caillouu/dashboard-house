import type { Client } from '@libsql/client'
import { createHash } from 'node:crypto'
import type { NewQuest } from '../shared/protocol.ts'
import { ensureConnectorTables } from './connector-schema.ts'
import { projectDone, projectMetadata } from './store.ts'

export type QuestView = {
  reference: string
  title: string
  status: 'todo' | 'doing' | 'done' | 'deleted'
  dueDate: string | null
  completedAt: string | null
}

function view(reference: string, title: string, data: unknown): QuestView {
  const deleted = { reference, title, status: 'deleted' as const, dueDate: null, completedAt: null }
  if (typeof data !== 'string') return deleted
  const row = JSON.parse(data)
  const metadata = projectMetadata(row) ?? {}
  // The connector acts for p1: a quest that p2 made private keeps only its reference and status.
  const hidden = metadata.visibility === 'private' && metadata.createdBy !== 'p1'
  return {
    reference,
    title: hidden ? title : String(row[2]),
    status: projectDone(row, metadata) ? 'done' : metadata.status === 'doing' ? 'doing' : 'todo',
    dueDate: !hidden && typeof metadata.dueDate === 'string' ? metadata.dueDate : null,
    completedAt: typeof metadata.completedAt === 'string' ? metadata.completedAt : null,
  }
}

/** Quests created by the older charlieRecommendations action carry their key in the metadata only. */
async function findLegacy(db: Client, reference: string) {
  const { rows } = await db.execute(
    "SELECT id, data FROM records WHERE collection = 'projects' AND id LIKE 'charlie-quest-%' AND data IS NOT NULL ORDER BY id",
  )
  const matches = rows.filter(row => projectMetadata(JSON.parse(String(row.data)))?.recommendationKey === reference)
    .map(row => ({ id: String(row.id), quest: view(reference, 'Quête privée', row.data) }))
  return matches.find(match => match.quest.status !== 'done') ?? matches[0]
}

export async function findQuest(db: Client, reference: string): Promise<QuestView | null> {
  await ensureConnectorTables(db)
  const { rows } = await db.execute({
    sql: `SELECT q.title, r.data FROM quest_references q
      LEFT JOIN records r ON r.collection = 'projects' AND r.id = q.quest_id WHERE q.reference = ?`,
    args: [reference],
  })
  if (rows[0]) return view(reference, String(rows[0].title), rows[0].data)
  return (await findLegacy(db, reference))?.quest ?? null
}

export async function createQuest(db: Client, input: NewQuest): Promise<{ created: boolean; quest: QuestView }> {
  const existing = await findQuest(db, input.reference)
  const legacy = existing && await findLegacy(db, input.reference)
  const now = Date.now()
  const claim = 'INSERT INTO quest_references (reference, quest_id, title, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(reference) DO NOTHING'
  if (existing) {
    // Keep a trace of an older quest too, in case it is deleted later.
    if (legacy) await db.execute({ sql: claim, args: [input.reference, legacy.id, legacy.quest.title, now] })
    return { created: false, quest: existing }
  }
  const id = 'mcp-quest-' + createHash('sha256').update(input.reference).digest('hex').slice(0, 32)
  const charlie = input.reference.startsWith('charlie:')
  const metadata = {
    source: 'claude-connector',
    externalRef: input.reference,
    createdAt: now,
    createdBy: 'p1',
    visibility: 'household',
    status: 'todo',
    prio: 'med',
    cat: charlie ? 'charlie' : 'afaire',
    ...(input.dueDate ? { dueDate: input.dueDate } : {}),
    notes: [input.description, input.sourceUrl].filter(Boolean).join('\n\n'),
  }
  const row = [id, charlie ? '🩺' : '', input.title, '', '', JSON.stringify(metadata)]
  // One transaction: the reference and its quest exist together or not at all.
  const [claimed] = await db.batch([
    { sql: claim, args: [input.reference, id, input.title, now] },
    {
      sql: "INSERT INTO records (collection, id, data, revision) VALUES ('projects', ?, ?, 1) ON CONFLICT(collection, id) DO NOTHING",
      args: [id, JSON.stringify(row)],
    },
  ], 'write')
  return { created: claimed.rowsAffected === 1, quest: (await findQuest(db, input.reference))! }
}
