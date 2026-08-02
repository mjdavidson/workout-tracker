import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { anonApp, authedApp } from './helpers'

// Hono's app.request() defaults to http://localhost when given a bare path.
const LOCAL = 'http://localhost'
const PRM_PATH = '/.well-known/oauth-protected-resource'

const prmFor = (origin: string) => ({
  resource: `${origin}/mcp`,
  authorization_servers: [`https://${env.AUTHKIT_DOMAIN}`],
  bearer_methods_supported: ['header'],
  scopes_supported: [],
})

const wwwAuthFor = (origin: string) =>
  `Bearer error="invalid_token", error_description="Authorization needed", `
  + `resource_metadata="${origin}${PRM_PATH}/mcp"`

describe('protected-resource metadata (RFC 9728)', () => {
  it('serves the PRM document at /.well-known/oauth-protected-resource', async () => {
    const res = await anonApp().request(PRM_PATH, {}, env)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(prmFor(LOCAL))
  })

  it('serves the same PRM document at the /mcp-suffixed path', async () => {
    const res = await anonApp().request(`${PRM_PATH}/mcp`, {}, env)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(prmFor(LOCAL))
  })

  it('names the AuthKit domain as the authorization server', async () => {
    const res = await anonApp().request(PRM_PATH, {}, env)
    const body = await res.json() as { authorization_servers: string[]; resource: string }
    expect(env.AUTHKIT_DOMAIN).toBeTruthy()
    expect(body.authorization_servers).toEqual([`https://${env.AUTHKIT_DOMAIN}`])
    expect(body.resource.endsWith('/mcp')).toBe(true)
  })

  it('derives resource + issuer origin from the request URL', async () => {
    const res = await anonApp().request(`https://tracker.example.com${PRM_PATH}/mcp`, {}, env)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(prmFor('https://tracker.example.com'))
  })

  it('is reachable without a session cookie', async () => {
    const res = await anonApp().request(PRM_PATH, {}, env)
    expect(res.status).not.toBe(401)
  })
})

describe('/mcp bearer gate', () => {
  it('401s POST /mcp with no Authorization header', async () => {
    const res = await anonApp().request('/mcp', { method: 'POST' }, env)
    expect(res.status).not.toBe(200)
    expect(res.status).toBe(401)
    expect(res.headers.get('WWW-Authenticate')).toBe(wwwAuthFor(LOCAL))
    expect(await res.json()).toEqual({ error: 'unauthorized' })
  })

  it('401s a garbage bearer token', async () => {
    const res = await anonApp().request('/mcp', {
      method: 'POST',
      headers: { Authorization: 'Bearer not-a-real-token' },
    }, env)
    expect(res.status).toBe(401)
    expect(res.headers.get('WWW-Authenticate')).toBe(wwwAuthFor(LOCAL))
    expect(await res.json()).toEqual({ error: 'unauthorized' })
  })

  it('401s GET /mcp too (the gate covers every method)', async () => {
    const res = await anonApp().request('/mcp', {}, env)
    expect(res.status).toBe(401)
    expect(res.headers.get('WWW-Authenticate')).toBe(wwwAuthFor(LOCAL))
  })

  it('points WWW-Authenticate at the requesting origin', async () => {
    const res = await anonApp().request('https://tracker.example.com/mcp', { method: 'POST' }, env)
    expect(res.status).toBe(401)
    expect(res.headers.get('WWW-Authenticate')).toBe(wwwAuthFor('https://tracker.example.com'))
  })

  it('does not accept the session cookie in place of a bearer token', async () => {
    // authedApp() has a passing session verifier; /mcp must still demand a bearer.
    const res = await authedApp().request('/mcp', { method: 'POST' }, env)
    expect(res.status).toBe(401)
  })

  it('lets a valid bearer through to the MCP handler', async () => {
    const res = await anonApp().request('/mcp', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer test-token',
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    }, env)
    expect(res.status).toBe(200)
    expect(res.headers.get('WWW-Authenticate')).toBeNull()
  })
})
