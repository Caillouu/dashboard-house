import { createClient, type Client } from '@libsql/client'
import { createHash } from 'node:crypto'
import type { DashboardRequest, Member, Mutation, Snapshot } from '../shared/protocol.ts'

export function connectDatabase(env: NodeJS.ProcessEnv): Client {
  const url = env.TURSO_DATABASE_URL
  if (!url) throw new Error('TURSO_DATABASE_URL is required')
  if (env.VERCEL && (!url.startsWith('libsql://') && !url.startsWith('https://') || !env.TURSO_AUTH_TOKEN)) {
    throw new Error('A remote Turso database and token are required on Vercel')
  }
  return createClient({ url, authToken: env.TURSO_AUTH_TOKEN })
}

function projectMetadata(value: unknown) {
  if (!Array.isArray(value) || value.length !== 6) return null
  try {
    const metadata = JSON.parse(String(value[5] || '{}'))
    return metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata as Record<string, unknown> : {}
  } catch { return {} }
}

function projectDone(value: unknown, metadata: Record<string, unknown>) {
  if (!Array.isArray(value)) return false
  if (metadata.status === 'done') return true
  const steps = String(value[4] || '').split('\n').map(step => step.trim()).filter(Boolean)
  return steps.length > 0 && steps.every(step => /^(✓|✔|✅|\[x\]|x\s)\s*/i.test(step))
}

export async function snapshot(db: Client, env: NodeJS.ProcessEnv, member: Member): Promise<Snapshot> {
  const { rows } = await db.execute('SELECT collection, id, data, revision FROM records')
  const data: Snapshot = {
    sheets: { projects: [], routines: [], shop: [], courses: [], voyages: [], debts: [] },
    settings: {},
    revisions: {},
    people: { p1: env.PERSON_1?.slice(0, 30) || 'Membre 1', p2: env.PERSON_2?.slice(0, 30) || 'Membre 2' },
    questScores: { p1: 0, p2: 0 },
    routineScores: { p1: 0, p2: 0 },
  }
  for (const row of rows) {
    const collection = String(row.collection)
    const id = String(row.id)
    if (row.data === null) {
      data.revisions[collection + ':' + id] = Number(row.revision)
      continue
    }
    const value = JSON.parse(String(row.data))
    if (collection === 'routine_completions') {
      const completedBy = String(value.member)
      if (completedBy === 'p1' || completedBy === 'p2') data.routineScores[completedBy]++
      continue
    }
    if (collection === 'projects') {
      const metadata = projectMetadata(value)!
      const isPrivate = metadata.visibility === 'private'
      if (!isPrivate && projectDone(value, metadata) && (metadata.completedBy === 'p1' || metadata.completedBy === 'p2')) {
        data.questScores[metadata.completedBy]++
      }
      if (isPrivate && metadata.createdBy !== member) continue
    }
    data.revisions[collection + ':' + id] = Number(row.revision)
    if (collection === 'settings') {
      if (id === 'hiddenEvents') data.settings.hiddenEvents = value
      if (id === 'eventNames') data.settings.eventNames = value
    } else if (Object.hasOwn(data.sheets, collection)) {
      data.sheets[collection as keyof Snapshot['sheets']].push(value)
    }
  }
  return data
}

export async function applyMutation(db: Client, op: Mutation, member: Member) {
  const collection = op.a === 'setting' ? 'settings' : op.t
  const id = op.a === 'setting' ? op.name : op.id
  const existing = await db.execute({ sql: 'SELECT * FROM mutations WHERE id = ?', args: [op.operationId] })
  if (existing.rows[0]) {
    const receipt = existing.rows[0]
    if (receipt.collection !== collection || receipt.record_id !== id || receipt.base_revision !== op.revision) return { ok: false, error: 'operation' }
    return receipt.applied === 1 ? { ok: true, revision: op.revision + 1 } : { ok: false, error: 'conflict' }
  }
  let value = op.a === 'put' ? op.row : op.a === 'setting' ? op.value : null
  let routineCompletion: { routineId: string; completedDate: string } | null = null
  let routineUndo: { routineId: string; completedDate: string } | null = null
  let projectCompletion: { projectId: string; completedDate: string } | null = null
  let projectUndo: { projectId: string } | null = null
  if (op.a === 'put' && op.t === 'routines') {
    const previous = await db.execute({ sql: "SELECT data FROM records WHERE collection = 'routines' AND id = ?", args: [op.id] })
    const previousValue = previous.rows[0]?.data ? JSON.parse(String(previous.rows[0].data)) : null
    const previousDate = Array.isArray(previousValue) ? String(previousValue[4] || '') : ''
    const completedDate = String(op.row[4] || '')
    let previousMetadata: Record<string, unknown> = {}, metadata: Record<string, unknown> = {}
    try { previousMetadata = JSON.parse(String(Array.isArray(previousValue) ? previousValue[7] || '{}' : '{}')) }
    catch { previousMetadata = {} }
    try { metadata = JSON.parse(String(op.row[7] || '{}')) }
    catch { metadata = {} }
    if (completedDate && completedDate !== previousDate && metadata.hasPrev === true) {
      routineCompletion = { routineId: op.id, completedDate }
    } else if (previousDate && completedDate !== previousDate && previousMetadata.hasPrev === true && metadata.hasPrev !== true) {
      routineUndo = { routineId: op.id, completedDate: previousDate }
    }
  }
  if (op.a === 'put' && op.t === 'projects') {
    const previous = await db.execute({ sql: "SELECT data FROM records WHERE collection = 'projects' AND id = ?", args: [op.id] })
    const previousValue = previous.rows[0]?.data ? JSON.parse(String(previous.rows[0].data)) : null
    const previousMetadata = projectMetadata(previousValue) || {}
    if (previousMetadata.visibility === 'private' && previousMetadata.createdBy !== member) return { ok: false, error: 'forbidden' }
    const metadata = projectMetadata(op.row) || {}
    metadata.createdBy = previousMetadata.createdBy === 'p1' || previousMetadata.createdBy === 'p2' ? previousMetadata.createdBy : member
    metadata.visibility = metadata.visibility === 'private' ? 'private' : 'household'
    if (previousValue && metadata.visibility !== (previousMetadata.visibility === 'private' ? 'private' : 'household') && metadata.createdBy !== member) {
      return { ok: false, error: 'forbidden' }
    }
    const wasDone = projectDone(previousValue, previousMetadata)
    const isDone = projectDone(op.row, metadata)
    if (isDone && !wasDone) {
      metadata.completedBy = member
      metadata.completedAt = new Date().toISOString()
      if (metadata.visibility !== 'private') {
        projectCompletion = { projectId: op.id, completedDate: String(metadata.completedAt).slice(0, 10) }
      }
    }
    if (!isDone) {
      delete metadata.completedBy
      delete metadata.completedAt
      if (wasDone && previousMetadata.visibility !== 'private') projectUndo = { projectId: op.id }
    }
    value = [...op.row.slice(0, 5), JSON.stringify(metadata)]
  }
  if (op.a === 'del' && op.t === 'projects') {
    const previous = await db.execute({ sql: "SELECT data FROM records WHERE collection = 'projects' AND id = ?", args: [op.id] })
    const previousValue = previous.rows[0]?.data ? JSON.parse(String(previous.rows[0].data)) : null
    const previousMetadata = projectMetadata(previousValue) || {}
    if (previousMetadata.visibility === 'private' && previousMetadata.createdBy !== member) return { ok: false, error: 'forbidden' }
  }
  const data = value === null ? null : JSON.stringify(value)
  const statements = [
    {
      sql: 'INSERT INTO mutations (id, collection, record_id, data, base_revision) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING',
      args: [op.operationId, collection, id, data, op.revision],
    },
  ]
  if (routineCompletion) statements.push({
    sql: `INSERT INTO records (collection, id, data, revision)
      SELECT 'routine_completions', ?, ?, 1
      WHERE EXISTS (SELECT 1 FROM mutations WHERE id = ? AND applied = 1)`,
    args: [op.operationId, JSON.stringify({ ...routineCompletion, member }), op.operationId],
  })
  if (routineUndo) statements.push({
    sql: `DELETE FROM records WHERE collection = 'routine_completions' AND id = (
      SELECT id FROM records WHERE collection = 'routine_completions'
      AND json_extract(data, '$.routineId') = ? AND json_extract(data, '$.completedDate') = ?
      ORDER BY rowid DESC LIMIT 1
    ) AND EXISTS (SELECT 1 FROM mutations WHERE id = ? AND applied = 1)`,
    args: [routineUndo.routineId, routineUndo.completedDate, op.operationId],
  })
  if (projectCompletion) statements.push({
    sql: `INSERT INTO records (collection, id, data, revision)
      SELECT 'project_completions', ?, ?, 1
      WHERE EXISTS (SELECT 1 FROM mutations WHERE id = ? AND applied = 1)`,
    args: [op.operationId, JSON.stringify({ ...projectCompletion, member }), op.operationId],
  })
  if (projectUndo) statements.push({
    sql: `DELETE FROM records WHERE collection = 'project_completions' AND id = (
      SELECT id FROM records WHERE collection = 'project_completions'
      AND json_extract(data, '$.projectId') = ? ORDER BY rowid DESC LIMIT 1
    ) AND EXISTS (SELECT 1 FROM mutations WHERE id = ? AND applied = 1)`,
    args: [projectUndo.projectId, op.operationId],
  })
  statements.push({ sql: 'SELECT * FROM mutations WHERE id = ?', args: [op.operationId] })
  const results = await db.batch(statements, 'write')
  const result = results.at(-1)!
  const receipt = result.rows[0]
  if (receipt.collection !== collection || receipt.record_id !== id || receipt.data !== data || receipt.base_revision !== op.revision) {
    return { ok: false, error: 'operation' }
  }
  return receipt.applied === 1 ? { ok: true, revision: op.revision + 1 } : { ok: false, error: 'conflict' }
}

type CharlieRecommendations = Extract<DashboardRequest, { a: 'charlieRecommendations' }>

export async function addCharlieRecommendations(db: Client, appointments: CharlieRecommendations['appointments']) {
  const statements = await Promise.all(appointments.map(async appointment => {
    const id = 'charlie-quest-' + createHash('sha256')
      .update(appointment.key).update('\0').update(appointment.dueDate)
      .digest('hex').slice(0, 24)
    const existing = await db.execute({
      sql: "SELECT data, revision FROM records WHERE collection = 'projects' AND id = ?",
      args: [id],
    })
    const current = existing.rows[0]
    const metadata = {
      source: 'charlie-monthly-skill',
      recommendationKey: appointment.key,
      dueDate: appointment.dueDate,
      visibility: 'household',
      createdAt: Date.now(),
      status: 'todo',
      prio: 'med',
      cat: appointment.category,
      qfrom: appointment.dueDate,
      quntil: appointment.dueDate,
      notes: appointment.notes,
      main: false,
    }
    const title = `[Charlie] ${appointment.title}`
    if (current) {
      let oldRow: unknown[]
      let oldMetadata: Record<string, unknown>
      try {
        oldRow = JSON.parse(String(current.data))
        oldMetadata = JSON.parse(String(oldRow[5] || '{}'))
      } catch {
        return { isNew: false, statement: { sql: 'SELECT 1 WHERE 0' } }
      }
      if (!Array.isArray(oldRow) || oldMetadata.source !== 'charlie-monthly-skill') {
        return { isNew: false, statement: { sql: 'SELECT 1 WHERE 0' } }
      }
      const oldTitle = String(oldRow[2] || '')
      const canRefreshTitle = oldTitle === title || /^\[Charlie\].* \(à faire le \d{2}\/\d{2}\/\d{4}\)$/.test(oldTitle)
      const mergedMetadata = {
        ...oldMetadata,
        source: 'charlie-monthly-skill',
        recommendationKey: appointment.key,
        dueDate: appointment.dueDate,
        visibility: oldMetadata.visibility ?? 'household',
        createdAt: oldMetadata.createdAt ?? metadata.createdAt,
        status: oldMetadata.status ?? 'todo',
        prio: oldMetadata.prio ?? 'med',
        cat: oldMetadata.cat ?? appointment.category,
        qfrom: oldMetadata.qfrom ?? appointment.dueDate,
        quntil: oldMetadata.quntil ?? appointment.dueDate,
        notes: oldMetadata.notes || appointment.notes,
        main: oldMetadata.main ?? false,
      }
      const row = [...oldRow]
      if (canRefreshTitle) row[2] = title
      if (!row[4]) row[4] = appointment.miniQuests.join('\n')
      row[5] = JSON.stringify(mergedMetadata)
      return {
        isNew: false,
        statement: {
          sql: `UPDATE records SET data = ?, revision = revision + 1
            WHERE collection = 'projects' AND id = ? AND revision = ?
              AND json_extract(json_extract(data, '$[5]'), '$.source') = 'charlie-monthly-skill'`,
          args: [JSON.stringify(row), id, Number(current.revision)],
        },
      }
    }
    const row = [id, '🩺', title, '', appointment.miniQuests.join('\n'), JSON.stringify(metadata)]
    return {
      isNew: true,
      statement: {
        sql: `INSERT INTO records (collection, id, data, revision)
          VALUES ('projects', ?, ?, 1) ON CONFLICT(collection, id) DO NOTHING`,
        args: [id, JSON.stringify(row)],
      },
    }
  }))
  const results = await db.batch(statements.map(item => item.statement), 'write')
  const created = results.reduce((total, result, index) => total + (statements[index].isNew ? result.rowsAffected : 0), 0)
  return { created, existing: appointments.length - created }
}

type RentReceiptStatus = Extract<DashboardRequest, { a: 'rentReceiptStatus' }>

export async function setRentReceiptStatus(db: Client, month: RentReceiptStatus['month'], status: RentReceiptStatus['status']) {
  const dueDate = month + '-01'
  const generated = status === 'generated'
  const metadata = {
    source: 'rent-receipt-monthly-skill',
    month,
    dueDate,
    ...(generated ? {} : {
      snoozeUntil: dueDate,
      forceColor: 'o',
      customText: `À envoyer le 01/${month.slice(5)}/${month.slice(0, 4)}`,
    }),
  }
  const row = [
    'rent-receipt',
    'Justine',
    '🧾',
    `Quittance de loyer (${generated ? 'généré' : 'non généré'})`,
    generated ? dueDate : '',
    '',
    'jours',
    JSON.stringify(metadata),
  ]
  const result = await db.execute({
    sql: `INSERT INTO records (collection, id, data, revision)
      VALUES ('routines', 'rent-receipt', ?, 1)
      ON CONFLICT(collection, id) DO UPDATE SET data = excluded.data, revision = records.revision + 1`,
    args: [JSON.stringify(row)],
  })
  return { updated: result.rowsAffected === 1, status, month }
}
