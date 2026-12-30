import type { Client } from '@libsql/client'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { login, memberSignature } from './auth.ts'
import { ensureConnectorTables } from './connector-schema.ts'

/*
 * Minimal OAuth 2.1 server for one public client (Claude) and one person (p1).
 * Tokens are random, stored only as keyed hashes, and tied to one MCP address.
 * The key includes the personal code: changing MEMBER_1_CODE or SESSION_SECRET revokes everything.
 */
const member = 'p1'
const clientId = 'claude'
const scope = 'quests'
const redirects = ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback']
const lifetime = { code: 300, access: 3600, refresh: 180 * 86400 }
const retryWindow = 60
const now = () => Math.floor(Date.now() / 1000)
const mcpUrl = (req: Request) => new URL(req.url).origin + '/api/mcp'
const hash = (value: string, env: NodeJS.ProcessEnv) => memberSignature(member, 'oauth:' + value, env)

function json(value: object, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } })
}
const fail = (error: string, status = 400) => json({ error }, status)

function insert(kind: keyof typeof lifetime, value: string, family: string, resource: string, env: NodeJS.ProcessEnv,
  redirect: string | null = null, challenge: string | null = null) {
  return {
    sql: `INSERT INTO oauth_credentials (hash, kind, family, resource, redirect_uri, challenge, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
    args: [hash(value, env), kind, family, resource, redirect, challenge, now() + lifetime[kind]],
  }
}

export function challengeHeader(req: Request) {
  return `Bearer resource_metadata="${new URL(req.url).origin}/.well-known/oauth-protected-resource/api/mcp", scope="${scope}"`
}

export async function authorized(req: Request, db: Client, env: NodeJS.ProcessEnv) {
  const token = req.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/i)?.[1]
  if (!token) return false
  await ensureConnectorTables(db)
  const { rows } = await db.execute({
    sql: "SELECT 1 FROM oauth_credentials WHERE hash = ? AND kind = 'access' AND resource = ? AND expires_at > ?",
    args: [hash(token, env), mcpUrl(req), now()],
  })
  return rows.length === 1
}

const names = ['response_type', 'client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'resource', 'state', 'scope'] as const
const escape = (value: string) => value.replace(/[&<>"']/g, char => '&#' + char.charCodeAt(0) + ';')

function page(body: string, status = 200) {
  return new Response(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connexion de Claude</title><style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f3ec;color:#26221c;font:17px/1.5 system-ui,sans-serif}
main{box-sizing:border-box;width:min(100%,27rem);padding:1.5rem}h1{font-size:1.5rem;line-height:1.25;margin:0 0 1rem}
label{display:block;font-weight:600;margin:1.5rem 0 .4rem}input,button{box-sizing:border-box;width:100%;font:inherit;padding:.75rem;border-radius:.6rem}
input{border:1px solid #8b8375;background:#fff}button{margin-top:1rem;border:0;background:#26221c;color:#fff;font-weight:600;cursor:pointer}
:focus-visible{outline:3px solid #3b72c4;outline-offset:2px}.error{color:#a02318;font-weight:600}
</style></head><body><main>${body}</main></body></html>`, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      // Browsers apply form-action to the redirect that follows the form, so Claude's origins are listed.
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://claude.ai https://claude.com; base-uri 'none'; frame-ancestors 'none'",
      // no-referrer would turn the form's Origin header into "null".
      'Referrer-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  })
}

async function authorize(req: Request, getDb: () => Client, env: NodeJS.ProcessEnv) {
  const post = req.method === 'POST'
  if (!post && req.method !== 'GET') return fail('invalid_request', 405)
  if (post && req.headers.get('origin') !== new URL(req.url).origin) return page('<h1>Demande refusée</h1><p>Relance la connexion depuis Claude.</p>', 403)
  const params = post ? new URLSearchParams(await req.text()) : new URL(req.url).searchParams
  const value = Object.fromEntries(names.map(name => [name, params.get(name) ?? ''])) as Record<typeof names[number], string>
  if (value.client_id !== clientId || !redirects.includes(value.redirect_uri)) {
    return page('<h1>Demande refusée</h1><p>Cette demande ne vient pas de Claude. Aucun accès n’a été donné.</p>', 400)
  }
  const back = (result: Record<string, string>) => {
    const url = new URL(value.redirect_uri)
    for (const [name, entry] of Object.entries(result)) url.searchParams.set(name, entry)
    if (value.state) url.searchParams.set('state', value.state)
    return new Response(null, { status: 303, headers: { Location: url.href, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } })
  }
  if (value.response_type !== 'code') return back({ error: 'unsupported_response_type' })
  if (value.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(value.code_challenge)) return back({ error: 'invalid_request' })
  if (value.resource && value.resource !== mcpUrl(req)) return back({ error: 'invalid_target' })

  let message = ''
  let status = 200
  if (post) {
    const db = getDb()
    const result = await login(req, db, member, (params.get('code') ?? '').trim(), env)
    if (!result.error) {
      await ensureConnectorTables(db)
      const code = randomBytes(32).toString('base64url')
      await db.batch([
        { sql: 'DELETE FROM oauth_credentials WHERE expires_at < ?', args: [now()] },
        insert('code', code, randomUUID(), mcpUrl(req), env, value.redirect_uri, value.code_challenge),
      ], 'write')
      return back({ code })
    }
    status = result.error === 'locked' ? 429 : 401
    message = result.error === 'locked' ? 'Trop d’essais. Réessaie dans dix minutes.' : 'Ce code n’est pas le bon.'
  }
  const fields = names.map(name => `<input type="hidden" name="${name}" value="${escape(value[name])}">`).join('')
  return page(`<h1>Autoriser Claude à créer des quêtes ?</h1>
<p>Claude pourra chercher une quête par sa référence et en créer de nouvelles dans Dashboard House. Il ne pourra ni les valider, ni les modifier, ni les supprimer.</p>
<p>Après validation, tu reviens sur <strong>${escape(new URL(value.redirect_uri).hostname)}</strong>.</p>
${message ? `<p class="error" role="alert">${message}</p>` : ''}
<form method="post" action="/api/oauth/authorize">${fields}
<label for="code">Code personnel de ${escape(env.PERSON_1?.slice(0, 30) || 'Membre 1')}</label>
<input id="code" name="code" type="password" autocomplete="current-password" maxlength="200" required autofocus>
<button>Autoriser</button></form>`, status)
}

async function token(req: Request, db: Client, env: NodeJS.ProcessEnv) {
  if (req.method !== 'POST') return fail('invalid_request', 405)
  if (!req.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')) return fail('invalid_request')
  const params = new URLSearchParams(await req.text())
  const get = (name: string) => params.get(name) ?? ''
  if (get('client_id') !== clientId) return fail('invalid_client', 401)
  const kind = get('grant_type') === 'authorization_code' ? 'code' : get('grant_type') === 'refresh_token' ? 'refresh' : null
  if (!kind) return fail('unsupported_grant_type')
  await ensureConnectorTables(db)
  const key = hash(get(kind === 'code' ? 'code' : 'refresh_token'), env)
  const { rows } = await db.execute({
    sql: 'SELECT * FROM oauth_credentials WHERE hash = ? AND kind = ? AND expires_at > ?', args: [key, kind, now()],
  })
  const grant = rows[0]
  if (!grant || grant.resource !== mcpUrl(req)) return fail('invalid_grant')
  if (get('resource') && get('resource') !== grant.resource) return fail('invalid_target')
  if (kind === 'code' && (get('redirect_uri') !== grant.redirect_uri ||
      createHash('sha256').update(get('code_verifier')).digest('base64url') !== grant.challenge)) return fail('invalid_grant')

  const family = String(grant.family)
  const claimed = await db.execute({
    sql: 'UPDATE oauth_credentials SET used_at = ? WHERE hash = ? AND used_at IS NULL', args: [now(), key],
  })
  if (!claimed.rowsAffected) {
    // A refresh whose response was lost, or two tasks refreshing at once, may retry briefly.
    // Any other reuse means that a credential leaked, so the whole connection is revoked.
    const again = await db.execute({ sql: 'SELECT used_at FROM oauth_credentials WHERE hash = ?', args: [key] })
    if (kind === 'code' || !again.rows[0] || now() - Number(again.rows[0].used_at) > retryWindow) {
      await db.execute({ sql: 'DELETE FROM oauth_credentials WHERE family = ?', args: [family] })
      return fail('invalid_grant')
    }
  }
  const access = randomBytes(32).toString('base64url')
  const refresh = randomBytes(32).toString('base64url')
  await db.batch([
    insert('access', access, family, String(grant.resource), env),
    insert('refresh', refresh, family, String(grant.resource), env),
  ], 'write')
  return json({ access_token: access, token_type: 'Bearer', expires_in: lifetime.access, refresh_token: refresh, scope })
}

/** Claude is the only client, so registration checks its callback and returns a fixed public identifier. */
async function register(req: Request) {
  if (req.method !== 'POST') return fail('invalid_request', 405)
  let body: { redirect_uris?: unknown; client_name?: unknown }
  try { body = JSON.parse(await req.text()) ?? {} } catch { return fail('invalid_client_metadata') }
  const uris = body.redirect_uris
  if (!Array.isArray(uris) || !uris.length || !uris.every(uri => redirects.includes(uri))) return fail('invalid_redirect_uri')
  return json({
    client_id: clientId, client_name: 'Claude', redirect_uris: uris, token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], scope,
  }, 201)
}

export async function oauth(req: Request, getDb: () => Client, env: NodeJS.ProcessEnv) {
  const url = new URL(req.url)
  const origin = url.origin
  // Vercel may expose either the public path or the rewritten one (?action=).
  const action = url.pathname.match(/oauth-protected-resource|oauth-authorization-server/)?.[0] ??
    url.pathname.match(/^\/api\/oauth\/([a-z]+)$/)?.[1] ?? url.searchParams.get('action')
  try {
    if (Number(req.headers.get('content-length')) > 20_000) return fail('invalid_request', 413)
    switch (action) {
      case 'oauth-protected-resource': return json({
        resource: origin + '/api/mcp', authorization_servers: [origin], scopes_supported: [scope],
        bearer_methods_supported: ['header'], resource_name: 'Dashboard House',
      })
      case 'oauth-authorization-server': return json({
        issuer: origin, authorization_endpoint: origin + '/api/oauth/authorize', token_endpoint: origin + '/api/oauth/token',
        registration_endpoint: origin + '/api/oauth/register', response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'], token_endpoint_auth_methods_supported: ['none'],
        code_challenge_methods_supported: ['S256'], scopes_supported: [scope],
      })
      case 'authorize': return await authorize(req, getDb, env)
      case 'token': return await token(req, getDb(), env)
      case 'register': return await register(req)
      default: return fail('not_found', 404)
    }
  } catch (error) {
    console.error('OAuth', error instanceof Error ? error.message : 'Unknown error')
    return fail('server_error', 503)
  }
}
