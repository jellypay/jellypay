import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const KEY = 'https://mainnet.example-rpc.com/?api-key=SECRET-123', SPARE = 'https://spare.example.com/SECRET-456'
let handler, calls, ip = 0
const reply = (body, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
async function call(body, { method = 'POST', origin = 'https://jellypay.test', visitor = `10.0.0.${++ip}` } = {}) {
  const out = { headers: {}, status: 0, body: '' }
  const res = { setHeader: (k, v) => { out.headers[k.toLowerCase()] = v }, status: (s) => { out.status = s; return res }, send: (b) => { out.body = b }, json: (b) => { out.body = JSON.stringify(b) } }
  await handler({ method, headers: { host: 'jellypay.test', origin, 'x-real-ip': visitor }, body }, res)
  return out
}
const ask = (method, params = []) => ({ jsonrpc: '2.0', id: 'abc', method, params })

beforeEach(async () => {
  vi.resetModules(); calls = []
  vi.stubEnv('SOLANA_RPC_URL', KEY); vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('fetch', vi.fn(async (url, init) => { calls.push([url, JSON.parse(init.body)]); return reply({ jsonrpc: '2.0', id: 'abc', result: 7 }) }))
  handler = (await import('../api/rpc.js')).default
})
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('private connection', () => {
  it('passes an allowed call through and returns the answer', async () => {
    const r = await call(ask('getLatestBlockhash'))
    expect(r.status).toBe(200); expect(JSON.parse(r.body).result).toBe(7); expect(calls[0][0]).toBe(KEY); expect(r.headers['cache-control']).toBe('no-store')
  })
  it('says so when no key is set', async () => {
    vi.stubEnv('SOLANA_RPC_URL', '')
    const r = await call(ask('getLatestBlockhash'))
    expect(r.status).toBe(503); expect(r.headers['retry-after']).toBe('600'); expect(calls).toHaveLength(0)
  })
  it.each([
    ['a method JellyPay never uses', ask('getProgramAccounts', ['x'])], ['a batch', [ask('getSlot')]], ['nothing', undefined], ['text', 'hello'],
    ['a long history', ask('getSignaturesForAddress', ['x', { limit: 1000 }])], ['a history with no limit', ask('getSignaturesForAddress', ['x'])],
    ['many accounts', ask('getMultipleAccounts', [Array(6).fill('x')])], ['a huge request', ask('sendTransaction', ['x'.repeat(7000)])], ['odd params', ask('getTransaction', { a: 1 })],
  ])('refuses %s', async (_n, body) => { expect((await call(body)).status).toBe(400); expect(calls).toHaveLength(0) })
  it.each(['https://evil.test', undefined, 'null', 'https://jellypay.test.evil.com'])('refuses pages from %s', async (origin) => {
    expect((await call(ask('getLatestBlockhash'), { origin: origin ?? '' })).status).toBe(403); expect(calls).toHaveLength(0)
  })
  it('drops extra fields before forwarding', async () => {
    await call({ ...ask('getBlockHeight'), extra: 'x' })
    expect(Object.keys(calls[0][1]).sort()).toEqual(['id', 'jsonrpc', 'method', 'params'])
  })
  it('tries the spare when the first is full, down or behind', async () => {
    vi.stubEnv('SOLANA_RPC_URL', `${KEY}, ${SPARE}`)
    for (const bad of [() => reply('slow down', 429), () => { throw new TypeError('fetch failed') }, () => reply({ error: { code: -32005, message: 'behind' } }), () => reply('<html>')]) {
      fetch.mockImplementationOnce(async () => bad())
      const r = await call(ask('getBlockHeight'))
      expect(r.status).toBe(200); expect(calls.at(-1)[0]).toBe(SPARE)
    }
  })
  it('hands back real Solana errors instead of hiding them', async () => {
    fetch.mockImplementationOnce(async () => reply({ error: { code: -32002, message: 'simulation failed' } }))
    const r = await call(ask('sendTransaction', ['tx']))
    expect(r.status).toBe(200); expect(r.body).toContain('simulation failed')
  })
  it('never leaks the key, in replies or logs', async () => {
    for (const bad of [() => reply(`bad key ${KEY}`, 401), () => { throw new TypeError(`Failed to parse URL from ${KEY}`) }]) {
      fetch.mockImplementation(async () => bad())
      const r = [await call(ask('getBlockHeight')), await call(undefined, { method: 'GET' })]
      expect(r[0].status).toBe(502); expect(JSON.parse(r[1].body).private).toBe(false)
      expect(JSON.stringify([r, console.error.mock.calls])).not.toMatch(/SECRET|api-key/)
    }
  })
  it('slows down one greedy visitor without touching the others', async () => {
    const all = []; for (let i = 0; i < 120; i++) all.push((await call(ask('getBlockHeight'), { visitor: '9.9.9.9' })).status)
    expect(all.filter((s) => s === 429).length).toBeGreaterThan(30); expect(all.slice(0, 80).every((s) => s === 200)).toBe(true)
    expect((await call(ask('getBlockHeight'), { visitor: '8.8.8.8' })).status).toBe(200)
  })
  it('reports its own health', async () => { const r = JSON.parse((await call(undefined, { method: 'GET' })).body); expect(r.private).toBe(true); expect(r.servers).toHaveLength(1) })
})
