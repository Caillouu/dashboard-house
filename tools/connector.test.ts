import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { createClient } from '@libsql/client'
import { dashboard } from '../server/handler.ts'
import { mcp } from '../server/mcp.ts'
import { oauth } from '../server/oauth.ts'
import { migrate } from './migrate.ts'

const origin = 'https://house.test'
const callback = 'https://claude.ai/api/mcp/auth_callback'
const reference = 'charlie:vaccin:exemple'
const quest = {
  reference, title: 'Prendre RDV pour un exemple', description: 'Vérifier le carnet de santé.',
  dueDate: '2027-02-03', sourceUrl: 'https://sante.gouv.fr/exemple',
}

async function setup(t: TestContext) {
  const db = createClient({ url: 'file::memory:' })
  t.after(() => db.close())
  await migrate(db)
  const env: NodeJS.ProcessEnv = {
    MEMBER_1_CODE: randomUUID(), MEMBER_2_CODE: randomUUID(), SESSION_SECRET: randomUUID(),
    CHARLIE_SKILL_SECRET: randomUUID(),
  }
  const auth = (path: string, init?: RequestInit) => oauth(new Request(origin + path, init), () => db, env)
  const form = (path: string, body: Record<string, string>, headers = {}) =>
    auth(path, { method: 'POST', body: new URLSearchParams(body), headers })

  async function code(entered = env.MEMBER_1_CODE!, extra: Record<string, string> = {}) {
    const verifier = randomBytes(32).toString('base64url')
    const response = await form('/api/oauth/authorize', {
      response_type: 'code', client_id: 'claude', redirect_uri: callback, state: 'state-1',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
      resource: origin + '/api/mcp', code: entered, ...extra,
    }, { Origin: origin })
    const location = response.headers.get('location')
    return { response, verifier, code: location ? new URL(location).searchParams.get('code') : null, location }
  }
  const exchange = (code: string, verifier: string, extra = {}) => form('/api/oauth/token', {
    grant_type: 'authorization_code', client_id: 'claude', code, code_verifier: verifier, redirect_uri: callback, ...extra,
  })
  const refresh = (refresh_token: string) => form('/api/oauth/token', { grant_type: 'refresh_token', client_id: 'claude', refresh_token })
  async function connect() {
    const grant = await code()
    const response = await exchange(grant.code!, grant.verifier)
    assert.equal(response.status, 200)
    return await response.json() as { access_token: string; refresh_token: string }
  }
  const rpc = (method: string, params: object, token?: string, headers = {}) => mcp(new Request(origin + '/api/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25',
      ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  }), () => db, env)
  async function message(response: Response) {
    assert.equal(response.status, 200)
    const text = await response.text()
    return JSON.parse(text.match(/^data: (\{.*)$/m)?.[1] ?? text)
  }
  async function tool(name: string, args: object, token: string) {
    return (await message(await rpc('tools/call', { name, arguments: args }, token))).result
  }
  async function app(body: object, cookie = '') {
    return dashboard(new Request(origin + '/api/dashboard', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie }, body: JSON.stringify(body),
    }), () => db, env)
  }
  async function signIn(member: 'p1' | 'p2') {
    return (await app({ a: 'login', member, code: member === 'p1' ? env.MEMBER_1_CODE : env.MEMBER_2_CODE })).headers.get('set-cookie')!
  }
  const stored = async () => (await db.execute("SELECT id, data, revision FROM records WHERE collection = 'projects'")).rows
  return { db, env, auth, form, code, exchange, refresh, connect, rpc, message, tool, app, signIn, stored }
}

test('the connector refuses every call without a valid connection', async t => {
  const { rpc, auth, connect, env, stored, db } = await setup(t)
  for (const [method, params] of [
    ['initialize', {}], ['tools/list', {}], ['tools/call', { name: 'create_quest', arguments: quest }],
  ] as const) {
    for (const token of [undefined, 'x'.repeat(43), env.MEMBER_1_CODE, env.CHARLIE_SKILL_SECRET]) {
      const response = await rpc(method, params, token)
      assert.equal(response.status, 401)
      assert.match(response.headers.get('www-authenticate')!, /resource_metadata="https:\/\/house\.test\/\.well-known\/oauth-protected-resource\/api\/mcp"/)
    }
  }
  assert.equal((await stored()).length, 0)
  const tokens = await connect()
  assert.equal((await rpc('tools/list', {}, tokens.refresh_token)).status, 401)
  assert.equal((await rpc('tools/list', {}, tokens.access_token, { Origin: 'https://other.test' })).status, 403)
  await db.execute("UPDATE oauth_credentials SET resource = 'https://preview.test/api/mcp'")
  assert.equal((await rpc('tools/list', {}, tokens.access_token)).status, 401)
  await db.execute(`UPDATE oauth_credentials SET resource = '${origin}/api/mcp', expires_at = 1`)
  assert.equal((await rpc('tools/list', {}, tokens.access_token)).status, 401)

  const resource = await (await auth('/.well-known/oauth-protected-resource/api/mcp')).json()
  assert.equal(resource.resource, origin + '/api/mcp')
  assert.deepEqual(resource.authorization_servers, [origin])
  // The rewritten form of the same address, as Vercel may present it.
  const metadata = await (await auth('/api/oauth?action=oauth-authorization-server')).json()
  assert.equal(metadata.issuer, origin)
  assert.deepEqual(metadata.code_challenge_methods_supported, ['S256'])
})

test('the connector exposes exactly two tools', async t => {
  const { rpc, connect, message } = await setup(t)
  const { access_token } = await connect()
  const start = await message(await rpc('initialize', {
    protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' },
  }, access_token))
  assert.equal(start.result.serverInfo.name, 'dashboard-house')
  const { result } = await message(await rpc('tools/list', {}, access_token))
  assert.deepEqual(result.tools.map((item: { name: string }) => item.name).sort(), ['create_quest', 'find_quest'])
})

test('a quest is created once, and a second call returns it unchanged', async t => {
  const { connect, tool, app, signIn, stored } = await setup(t)
  const { access_token } = await connect()
  assert.deepEqual((await tool('find_quest', { reference }, access_token)).structuredContent, { quest: null })

  const first = (await tool('create_quest', quest, access_token)).structuredContent
  assert.deepEqual(first, {
    created: true, quest: { reference, title: quest.title, status: 'todo', dueDate: '2027-02-03', completedAt: null },
  })
  const before = await stored()
  const second = (await tool('create_quest', { reference, title: 'Autre titre', dueDate: '2028-01-01' }, access_token)).structuredContent
  assert.deepEqual(second, { ...first, created: false })
  assert.deepEqual(await stored(), before)

  const { sheets } = await (await app({ a: 'load' }, await signIn('p2'))).json()
  assert.equal(sheets.projects.length, 1)
  const [, , title, , , raw] = sheets.projects[0]
  const metadata = JSON.parse(raw)
  assert.equal(title, quest.title)
  assert.equal(metadata.notes, quest.description + '\n\n' + quest.sourceUrl)
  assert.deepEqual([metadata.dueDate, metadata.cat, metadata.status, metadata.visibility], ['2027-02-03', 'charlie', 'todo', 'household'])

  const calls = await Promise.all(Array.from({ length: 5 }, () => tool('create_quest', { reference: 'test:parallele', title: 'TEST' }, access_token)))
  assert.equal(calls.filter(call => call.structuredContent.created).length, 1)
  assert.equal((await stored()).length, 2)
})

test('invalid quests are refused', async t => {
  const { connect, tool, stored } = await setup(t)
  const { access_token } = await connect()
  for (const change of [
    { reference: 'Charlie:Vaccin' }, { reference: '' }, { title: ' ' }, { title: 'x'.repeat(101) },
    { dueDate: '03/02/2027' }, { dueDate: '2027-02-30' }, { sourceUrl: 'javascript:alert(1)' }, { sourceUrl: 'http://sante.gouv.fr' },
  ]) assert.equal((await tool('create_quest', { ...quest, ...change }, access_token)).isError, true, JSON.stringify(change))
  assert.equal((await stored()).length, 0)
})

test('completed and deleted quests keep their reference', async t => {
  const { connect, tool, app, signIn, stored } = await setup(t)
  const { access_token } = await connect()
  await tool('create_quest', quest, access_token)
  const cookie = await signIn('p1')
  const [row] = (await (await app({ a: 'load' }, cookie)).json()).sheets.projects
  const done = [...row.slice(0, 5), JSON.stringify({ ...JSON.parse(row[5]), status: 'done' })]
  assert.equal((await app({ a: 'put', t: 'projects', id: row[0], row: done, revision: 1, operationId: randomUUID() }, cookie)).status, 200)

  const found = (await tool('find_quest', { reference }, access_token)).structuredContent.quest
  assert.equal(found.status, 'done')
  assert.match(found.completedAt, /^\d{4}-/)
  const completed = await stored()
  assert.deepEqual((await tool('create_quest', quest, access_token)).structuredContent, { created: false, quest: found })
  assert.deepEqual(await stored(), completed)

  assert.equal((await app({ a: 'del', t: 'projects', id: row[0], revision: 2, operationId: randomUUID() }, cookie)).status, 200)
  const trace = { reference, title: quest.title, status: 'deleted', dueDate: null, completedAt: null }
  assert.deepEqual((await tool('find_quest', { reference }, access_token)).structuredContent, { quest: trace })
  assert.deepEqual((await tool('create_quest', quest, access_token)).structuredContent, { created: false, quest: trace })
  assert.deepEqual((await (await app({ a: 'load' }, cookie)).json()).sheets.projects, [])
})

test('quests from the older Charlie action are recognised by their key', async t => {
  const { db, env, connect, tool, app, signIn, stored } = await setup(t)
  const { access_token } = await connect()
  const older = await dashboard(new Request(origin + '/api/dashboard', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.CHARLIE_SKILL_SECRET },
    body: JSON.stringify({ a: 'charlieRecommendations', appointments: [{ key: reference, title: 'Ancienne quête', dueDate: '2026-12-02' }] }),
  }), () => db, env)
  assert.equal(older.status, 200)
  const existing = (await tool('create_quest', quest, access_token)).structuredContent
  assert.deepEqual([existing.created, existing.quest.title], [false, 'Ancienne quête'])
  const [record] = await stored()
  await app({ a: 'del', t: 'projects', id: record.id, revision: 1, operationId: randomUUID() }, await signIn('p1'))
  assert.equal((await tool('create_quest', quest, access_token)).structuredContent.quest.status, 'deleted')
  assert.equal((await stored()).length, 1)
})

test('OAuth accepts only Claude, the first member, and single-use credentials', async t => {
  const { auth, form, code, exchange, refresh, connect, rpc, env, db } = await setup(t)
  const register = (redirect: string) => auth('/api/oauth/register', { method: 'POST', body: JSON.stringify({ redirect_uris: [redirect] }) })
  assert.equal((await register(callback)).status, 201)
  assert.equal((await register('https://evil.test/callback')).status, 400)

  const wrongRedirect = await code(env.MEMBER_1_CODE, { redirect_uri: 'https://evil.test/callback' })
  assert.equal(wrongRedirect.response.status, 400)
  assert.equal(wrongRedirect.location, null)
  assert.equal((await code(env.MEMBER_2_CODE)).response.status, 401)
  assert.equal((await code('wrong')).code, null)
  assert.match((await code(env.MEMBER_1_CODE, { code_challenge_method: 'plain' })).location!, /error=invalid_request/)
  assert.match((await code(env.MEMBER_1_CODE, { resource: 'https://other.test/api/mcp' })).location!, /error=invalid_target/)
  assert.equal((await form('/api/oauth/authorize', {}, { Origin: 'https://evil.test' })).status, 403)
  const page = await (await auth('/api/oauth/authorize?' + new URLSearchParams({
    client_id: 'claude', redirect_uri: callback, response_type: 'code', code_challenge: 'a'.repeat(43),
    code_challenge_method: 'S256', state: '"><script>',
  }))).text()
  assert.ok(!page.includes('<script>'))

  const grant = await code()
  assert.match(grant.location!, /^https:\/\/claude\.ai\/api\/mcp\/auth_callback\?.*state=state-1/)
  assert.equal((await exchange(grant.code!, 'wrong-verifier')).status, 400)
  assert.equal((await exchange(grant.code!, grant.verifier, { redirect_uri: 'https://claude.com/api/mcp/auth_callback' })).status, 400)
  const first = await (await exchange(grant.code!, grant.verifier)).json()
  assert.equal((await rpc('tools/list', {}, first.access_token)).status, 200)
  assert.equal((await exchange(grant.code!, grant.verifier)).status, 400)
  assert.equal((await rpc('tools/list', {}, first.access_token)).status, 401, 'a replayed code revokes its connection')

  const tokens = await connect()
  const rotated = await (await refresh(tokens.refresh_token)).json()
  assert.notEqual(rotated.refresh_token, tokens.refresh_token)
  assert.equal((await refresh(tokens.refresh_token)).status, 200, 'an immediate retry is tolerated')
  await db.execute('UPDATE oauth_credentials SET used_at = used_at - 61 WHERE used_at IS NOT NULL')
  const reused = await refresh(tokens.refresh_token)
  assert.deepEqual([reused.status, (await reused.json()).error], [400, 'invalid_grant'])
  assert.equal((await rpc('tools/list', {}, rotated.access_token)).status, 401)

  const last = await connect()
  const { rows } = await db.execute('SELECT * FROM oauth_credentials')
  assert.ok(!JSON.stringify(rows).includes(last.access_token) && !JSON.stringify(rows).includes(last.refresh_token))
  env.MEMBER_1_CODE = randomUUID()
  assert.equal((await rpc('tools/list', {}, last.access_token)).status, 401, 'a new personal code revokes the connector')
  assert.equal((await refresh(last.refresh_token)).status, 400)
})

test('repeated wrong codes lock the connection page', async t => {
  const { code } = await setup(t)
  for (let i = 0; i < 10; i++) assert.equal((await code('wrong')).response.status, 401)
  assert.equal((await code()).response.status, 429)
})
