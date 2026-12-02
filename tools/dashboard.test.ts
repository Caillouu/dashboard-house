import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createClient } from '@libsql/client'
import { dashboard } from '../server/handler.ts'
import { migrate } from './migrate.ts'
import { mascotPhrase, randomMascot } from '../src/mascot.ts'
import { isDisplayableRecord } from '../src/records.ts'
import { debtReminder, monthlyMessage } from '../server/notifications.ts'

test('debt reminders wait 15 days and target only the current debtor', () => {
  const createdAt = Date.parse('2026-11-01T10:00:00Z')
  const debts = [
    { data: JSON.stringify(['a', 'Courses', 60, 'p1', JSON.stringify({ createdAt })]) },
    { data: JSON.stringify(['b', 'Restaurant', 20, 'p2', JSON.stringify({ createdAt: createdAt + 86400_000 })]) },
  ]
  assert.equal(debtReminder(debts, new Date('2026-11-15T09:59:59Z')), null)
  assert.deepEqual(debtReminder(debts, new Date('2026-11-16T10:00:00Z')), { member: 'p2', amount: 20 })
  assert.deepEqual(debtReminder([
    ...debts,
    { data: JSON.stringify(['c', 'Train', 100, 'p2', JSON.stringify({ createdAt: createdAt + 2 * 86400_000 })]) },
  ], new Date('2026-11-20T10:00:00Z')), { member: 'p1', amount: 30 })
})

test('monthly messages report the winner percentage, ties, and empty months', () => {
  const people = { p1: 'Pierre', p2: 'Justine' }
  assert.deepEqual(monthlyMessage({ p1: 6, p2: 4 }, people, '2026-10'), {
    title: 'Bilan de octobre 2026',
    body: 'Pierre en tête : 6 actions sur 10 (60 %), quêtes et routines confondues.',
  })
  assert.match(monthlyMessage({ p1: 3, p2: 3 }, people, '2026-10').body, /Égalité/)
  assert.match(monthlyMessage({ p1: 0, p2: 0 }, people, '2026-10').body, /Aucune/)
})

test('every static routine group has a matching dashboard container', () => {
  const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8')
  const shell = readFileSync(new URL('../src/DashboardShell.tsx', import.meta.url), 'utf8')
  const groups = app.match(/var GROUPS=\[([^\]]+)\]/)?.[1].match(/'[^']+'/g)?.map(value => value.slice(1, -1)) ?? []
  assert.ok(groups.length > 0)
  for (const group of groups) assert.match(shell, new RegExp('id=["{]?["\']l-' + group + '["\']'))
})

test('mascots alternate and keep their matching phrase', () => {
  const first = randomMascot()
  const second = randomMascot(first.name)
  assert.notEqual(second.name, first.name)
  assert.match(mascotPhrase(first, 'sunny'), new RegExp(first.name))
  assert.match(mascotPhrase(second, 'unknown'), new RegExp(second.name))
})

test('a custom routine marker remains displayable after a server reload', () => {
  assert.equal(isDisplayableRecord('routines', {
    id: 'bike', group: 'Vélo', title: '', grp: 1,
  }), true)
  assert.equal(isDisplayableRecord('routines', {
    id: 'broken', group: '', title: '', grp: 1,
  }), false)
  assert.equal(isDisplayableRecord('projects', {
    id: 'empty-project', title: '',
  }), false)
})

test('sessions, household state, repeated requests, and stale offline edits', async () => {
  const db = createClient({ url: 'file::memory:' })
  try {
    await migrate(db)
    await migrate(db)
    const env = {
      MEMBER_1_CODE: randomUUID(),
      MEMBER_2_CODE: randomUUID(),
      SESSION_SECRET: randomUUID(),
    }
    async function call(body: object, cookie?: string, origin = 'https://house.test') {
      const headers = new Headers({ 'Content-Type': 'application/json', Origin: origin })
      if (cookie) headers.set('Cookie', cookie)
      return dashboard(new Request('https://house.test/api/dashboard', {
        method: 'POST', headers, body: JSON.stringify(body),
      }), () => db, env)
    }

    assert.equal((await call({ a: 'load' })).status, 401)
    assert.equal((await call({ a: 'load' }, undefined, 'https://other.test')).status, 403)
    assert.equal((await call({ a: 'login', member: 'p1', code: env.MEMBER_2_CODE })).status, 401)

    const login1 = await call({ a: 'login', member: 'p1', code: env.MEMBER_1_CODE })
    const cookie1 = login1.headers.get('set-cookie')!
    assert.match(cookie1, /HttpOnly; SameSite=Strict; Max-Age=\d+; Secure/)
    assert.equal(login1.headers.get('cache-control'), 'private, no-store')
    const empty = await (await call({ a: 'load' }, cookie1)).json()
    assert.deepEqual(empty.sheets.courses, [])
    assert.deepEqual(empty.sheets.debts, [])

    const first = {
      a: 'put', t: 'courses', id: 'item', revision: 0, operationId: randomUUID(),
      row: ['item', '🥛', 'Lait', '1', '', '', '{}'],
    }
    assert.deepEqual(await (await call(first, cookie1)).json(), { ok: true, revision: 1 })

    const login2 = await call({ a: 'login', member: 'p2', code: env.MEMBER_2_CODE })
    const cookie2 = login2.headers.get('set-cookie')!
    const shared = await (await call({ a: 'load' }, cookie2)).json()
    assert.equal(shared.member, 'p2')
    assert.deepEqual(shared.sheets.courses, [first.row])
    assert.equal(shared.revisions['courses:item'], 1)

    const debt = {
      a: 'put', t: 'debts', id: 'groceries', revision: 0, operationId: randomUUID(),
      row: ['groceries', 'Courses du dimanche', 42.5, 'p1', '{}'],
    }
    assert.deepEqual(await (await call(debt, cookie1)).json(), { ok: true, revision: 1 })
    const sharedDebt = await (await call({ a: 'load' }, cookie2)).json()
    assert.deepEqual(sharedDebt.sheets.debts, [debt.row])

    const privateQuest = {
      a: 'put', t: 'projects', id: 'secret', revision: 0, operationId: randomUUID(),
      row: ['secret', '👻', 'Surprise', '', '', JSON.stringify({ visibility: 'private', createdBy: 'p2' })],
    }
    assert.deepEqual(await (await call(privateQuest, cookie1)).json(), { ok: true, revision: 1 })
    const p1Quests = await (await call({ a: 'load' }, cookie1)).json()
    assert.equal(p1Quests.sheets.projects.length, 1)
    assert.deepEqual(JSON.parse(p1Quests.sheets.projects[0][5]), {
      visibility: 'private', createdBy: 'p1',
    })
    const completedPrivateQuest = {
      ...privateQuest, revision: 1, operationId: randomUUID(),
      row: ['secret', '👻', 'Surprise', '', '', JSON.stringify({ visibility: 'private', status: 'done' })],
    }
    assert.deepEqual(await (await call(completedPrivateQuest, cookie1)).json(), { ok: true, revision: 2 })
    assert.deepEqual((await (await call({ a: 'load' }, cookie1)).json()).questScores, { p1: 0, p2: 0 })
    const p2Quests = await (await call({ a: 'load' }, cookie2)).json()
    assert.deepEqual(p2Quests.sheets.projects, [])
    assert.equal(p2Quests.revisions['projects:secret'], undefined)
    assert.equal((await call({ ...privateQuest, revision: 1, operationId: randomUUID() }, cookie2)).status, 403)

    const sharedQuest = {
      a: 'put', t: 'projects', id: 'shared', revision: 0, operationId: randomUUID(),
      row: ['shared', '✨', 'Quête commune', '', '', '{}'],
    }
    assert.deepEqual(await (await call(sharedQuest, cookie1)).json(), { ok: true, revision: 1 })
    const stolenVisibility = {
      ...sharedQuest, revision: 1, operationId: randomUUID(),
      row: ['shared', '✨', 'Quête commune', '', '', JSON.stringify({ visibility: 'private' })],
    }
    assert.equal((await call(stolenVisibility, cookie2)).status, 403)
    const completedQuest = {
      ...sharedQuest, revision: 1, operationId: randomUUID(),
      row: ['shared', '✨', 'Quête commune', '', '', JSON.stringify({ status: 'done' })],
    }
    assert.deepEqual(await (await call(completedQuest, cookie2)).json(), { ok: true, revision: 2 })
    assert.deepEqual(await (await call(completedQuest, cookie2)).json(), { ok: true, revision: 2 })
    const scored = await (await call({ a: 'load' }, cookie1)).json()
    assert.deepEqual(scored.questScores, { p1: 0, p2: 1 })
    const sharedMetadata = JSON.parse(scored.sheets.projects.find((row: string[]) => row[0] === 'shared')[5])
    assert.deepEqual({ ...sharedMetadata, completedAt: undefined }, {
      status: 'done', createdBy: 'p1', visibility: 'household', completedBy: 'p2', completedAt: undefined,
    })
    assert.match(sharedMetadata.completedAt, /^\d{4}-\d{2}-\d{2}T/)
    const projectCompletions = await db.execute("SELECT data FROM records WHERE collection = 'project_completions'")
    assert.equal(projectCompletions.rows.length, 1)
    assert.equal(JSON.parse(String(projectCompletions.rows[0].data)).member, 'p2')

    const routine = {
      a: 'put', t: 'routines', id: 'dishes', revision: 0, operationId: randomUUID(),
      row: ['dishes', 'Maison', '🍽️', 'Vaisselle', '', '1', 'jours', '{}'],
    }
    assert.deepEqual(await (await call(routine, cookie1)).json(), { ok: true, revision: 1 })
    const doneByPierre = {
      ...routine, revision: 1, operationId: randomUUID(),
      row: ['dishes', 'Maison', '🍽️', 'Vaisselle', '2026-11-22', '1', 'jours', JSON.stringify({ hasPrev: true, prevDone: null })],
    }
    assert.deepEqual(await (await call(doneByPierre, cookie1)).json(), { ok: true, revision: 2 })
    assert.deepEqual(await (await call(doneByPierre, cookie1)).json(), { ok: true, revision: 2 })
    assert.deepEqual((await (await call({ a: 'load' }, cookie2)).json()).routineScores, { p1: 1, p2: 0 })
    const doneByJustine = {
      ...routine, revision: 2, operationId: randomUUID(),
      row: ['dishes', 'Maison', '🍽️', 'Vaisselle', '2026-11-23', '1', 'jours', JSON.stringify({ hasPrev: true, prevDone: '2026-11-22' })],
    }
    assert.deepEqual(await (await call(doneByJustine, cookie2)).json(), { ok: true, revision: 3 })
    assert.deepEqual((await (await call({ a: 'load' }, cookie1)).json()).routineScores, { p1: 1, p2: 1 })
    const undoJustine = {
      ...routine, revision: 3, operationId: randomUUID(),
      row: ['dishes', 'Maison', '🍽️', 'Vaisselle', '2026-11-22', '1', 'jours', '{}'],
    }
    assert.deepEqual(await (await call(undoJustine, cookie2)).json(), { ok: true, revision: 4 })
    assert.deepEqual((await (await call({ a: 'load' }, cookie1)).json()).routineScores, { p1: 1, p2: 0 })

    const newer = {
      ...first, revision: 1, operationId: randomUUID(),
      row: ['item', '🥛', 'Lait', '2', '', 'oui', '{}'],
    }
    assert.deepEqual(await (await call(newer, cookie2)).json(), { ok: true, revision: 2 })
    assert.deepEqual(await (await call(first, cookie1)).json(), { ok: true, revision: 1 })
    const stale = await call({ ...first, operationId: randomUUID() }, cookie1)
    assert.equal(stale.status, 409)
    assert.equal((await stale.json()).error, 'conflict')
    assert.deepEqual((await (await call({ a: 'load' }, cookie1)).json()).sheets.courses, [newer.row])

    const deletion = { a: 'del', t: 'courses', id: 'item', revision: 2, operationId: randomUUID() }
    assert.deepEqual(await (await call(deletion, cookie2)).json(), { ok: true, revision: 3 })
    const deleted = await (await call({ a: 'load' }, cookie1)).json()
    assert.deepEqual(deleted.sheets.courses, [])
    assert.equal(deleted.revisions['courses:item'], 3)
    assert.equal((await call({ ...first, operationId: randomUUID(), row: ['invalid'] }, cookie1)).status, 400)
    assert.deepEqual(await (await call({ a: 'agenda' }, cookie1)).json(), { ok: true, events: [], calendars: [] })
    assert.deepEqual(await (await call({ a: 'agendaSearch', from: '2027-01-12', to: '2027-01-14' }, cookie1)).json(), { ok: true, events: [], calendars: [] })
    assert.equal((await call({ a: 'agendaSearch', from: '2027-01-14', to: '2027-01-12' }, cookie1)).status, 400)
    assert.equal((await call({ a: 'agendaCreate', calendarId: 'calendar-1', title: 'Dentiste', start: '2027-01-14T11:00', end: '2027-01-14T10:00' }, cookie1)).status, 400)
    assert.equal((await call({ a: 'agendaCreate', calendarId: 'calendar-1', title: '', start: '2027-01-14T10:00', end: '2027-01-14T11:00' }, cookie1)).status, 400)
    assert.equal((await call({ a: 'agendaCreate', calendarId: 'calendar-1', title: 'Vacances', start: '2027-01-15', end: '2027-01-14', allDay: true }, cookie1)).status, 400)
    assert.equal((await call({ a: 'agendaCreate', calendarId: 'calendar-1', title: 'Vacances', start: '2027-01-14T10:00', end: '2027-01-14T11:00', allDay: true }, cookie1)).status, 400)
    assert.equal((await call({ a: 'agendaRename', sources: [], title: 'Nouveau nom' }, cookie1)).status, 400)
    assert.equal((await call({ a: 'agendaRename', sources: [{ calendarId: 'calendar-1', eventId: 'event-1' }], title: '' }, cookie1)).status, 400)
    assert.match((await call({ a: 'logout' }, cookie1)).headers.get('set-cookie')!, /Max-Age=0/)
  } finally {
    db.close()
  }
})

test('Charlie monthly recommendations create shared categorized quests without a visible date', async () => {
  const db = createClient({ url: 'file::memory:' })
  try {
    await migrate(db)
    const env = {
      CHARLIE_SKILL_SECRET: 'charlie-skill-secret-that-is-long-enough',
    }
    const body = {
      a: 'charlieRecommendations',
      appointments: [{
        key: 'vaccin-rappel-2027',
        title: 'Prendre rendez-vous pour le rappel de vaccin',
        dueDate: '2027-04-15',
        category: 'charlie',
        notes: 'Calendrier vaccinal 2026: https://sante.gouv.fr/calendrier',
        miniQuests: ['Vérifier le carnet de santé'],
      }],
    }
    const call = (authorization?: string) => dashboard(new Request('https://house.test/api/dashboard', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(authorization ? { Authorization: authorization } : {}),
      },
      body: JSON.stringify(body),
    }), () => db, env)

    assert.equal((await call()).status, 401)
    assert.equal((await call('Bearer wrong-secret')).status, 401)

    const first = await call('Bearer ' + env.CHARLIE_SKILL_SECRET)
    assert.equal(first.status, 200)
    assert.deepEqual(await first.json(), { ok: true, created: 1, existing: 0 })

    const inserted = await db.execute("SELECT id, data FROM records WHERE collection = 'projects'")
    const legacyRow = JSON.parse(String(inserted.rows[0].data))
    const legacyMetadata = JSON.parse(legacyRow[5])
    legacyRow[2] = `[Charlie] ${legacyRow[2]} (à faire le 15/04/2027)`
    legacyMetadata.cat = 'date'
    legacyMetadata.qfrom = '2027-04-15'
    legacyMetadata.quntil = '2027-04-15'
    legacyRow[5] = JSON.stringify(legacyMetadata)
    await db.execute({
      sql: "UPDATE records SET data = ?, revision = 2 WHERE collection = 'projects' AND id = ?",
      args: [JSON.stringify(legacyRow), String(inserted.rows[0].id)],
    })

    const second = await call('Bearer ' + env.CHARLIE_SKILL_SECRET)
    assert.deepEqual(await second.json(), { ok: true, created: 0, existing: 1 })

    const { rows } = await db.execute("SELECT id, data, revision FROM records WHERE collection = 'projects'")
    assert.equal(rows.length, 1)
    const quest = JSON.parse(String(rows[0].data))
    assert.equal(quest[1], '🩺')
    assert.equal(quest[2], 'Prendre rendez-vous pour le rappel de vaccin')
    assert.equal(quest[3], '')
    assert.equal(quest[4], 'Vérifier le carnet de santé')
    const metadata = JSON.parse(quest[5])
    assert.equal(metadata.source, 'charlie-monthly-skill')
    assert.equal(metadata.recommendationKey, 'vaccin-rappel-2027')
    assert.equal(metadata.dueDate, '2027-04-15')
    assert.equal(metadata.visibility, 'household')
    assert.equal(typeof metadata.createdAt, 'number')
    assert.equal(metadata.status, 'todo')
    assert.equal(metadata.prio, 'med')
    assert.equal(metadata.cat, 'charlie')
    assert.equal(metadata.qfrom, null)
    assert.equal(metadata.quntil, null)
    assert.equal(metadata.notes, 'Calendrier vaccinal 2026: https://sante.gouv.fr/calendrier')
    assert.equal(metadata.main, false)
    assert.equal(rows[0].revision, 3)
  } finally {
    db.close()
  }
})

test('rent receipt skill keeps one Justine routine and advances its generation status', async () => {
  const db = createClient({ url: 'file::memory:' })
  try {
    await migrate(db)
    const env = { CHARLIE_SKILL_SECRET: 'shared-skill-secret-that-is-long-enough' }
    const call = (status: 'not-generated' | 'generated', authorization?: string) => dashboard(new Request('https://house.test/api/dashboard', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(authorization ? { Authorization: authorization } : {}),
      },
      body: JSON.stringify({ a: 'rentReceiptStatus', month: '2026-12', status }),
    }), () => db, env)

    assert.equal((await call('not-generated')).status, 401)
    const pending = await call('not-generated', 'Bearer ' + env.CHARLIE_SKILL_SECRET)
    assert.deepEqual(await pending.json(), { ok: true, updated: true, status: 'not-generated', month: '2026-12' })

    let { rows } = await db.execute("SELECT data, revision FROM records WHERE collection = 'routines' AND id = 'rent-receipt'")
    let routine = JSON.parse(String(rows[0].data))
    assert.equal(routine[1], 'Justine')
    assert.equal(routine[3], 'Quittance de loyer (non généré)')
    assert.equal(routine[4], '')
    assert.deepEqual(JSON.parse(routine[7]), {
      source: 'rent-receipt-monthly-skill',
      month: '2026-12',
      dueDate: '2026-12-01',
      snoozeUntil: '2026-12-01',
      forceColor: 'o',
      customText: 'À envoyer le 01/12/2026',
    })

    await call('generated', 'Bearer ' + env.CHARLIE_SKILL_SECRET)
    ;({ rows } = await db.execute("SELECT data, revision FROM records WHERE collection = 'routines' AND id = 'rent-receipt'"))
    routine = JSON.parse(String(rows[0].data))
    assert.equal(rows.length, 1)
    assert.equal(rows[0].revision, 2)
    assert.equal(routine[3], 'Quittance de loyer (généré)')
    assert.equal(routine[4], '2026-12-01')
    assert.deepEqual(JSON.parse(routine[7]), {
      source: 'rent-receipt-monthly-skill',
      month: '2026-12',
      dueDate: '2026-12-01',
    })
  } finally {
    db.close()
  }
})
