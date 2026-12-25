import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const json = (b: unknown, status = 200, h = {}) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json', ...h } })
const urls = () => vi.mocked(fetch).mock.calls.map((c) => String(c[0]))
let rpc: typeof import('./rpc')

beforeEach(async () => {
  vi.resetModules(); vi.useFakeTimers()
  vi.stubGlobal('location', { origin: 'https://jellypay.test' })
  vi.stubGlobal('fetch', vi.fn(async (u) => json({ result: String(u) })))
  rpc = await import('./rpc')
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs() })
const go = async () => (await (await rpc.rpcFetch('ignored', { method: 'POST', body: '{"a":1}' })).json()).result

describe('choosing a connection', () => {
  it('uses the private one first, with the same request', async () => {
    expect(await go()).toBe('/api/rpc')
    expect(vi.mocked(fetch).mock.calls[0][1]).toMatchObject({ method: 'POST', body: '{"a":1}' })
  })
  it.each([
    ['is full', async () => json({}, 429)], ['breaks', async () => json({}, 502)], ['is offline', async () => { throw new TypeError('offline') }],
    ['answers with a web page', async () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } })],
  ])('uses the backup when the private one %s, then goes back', async (_n, bad) => {
    vi.mocked(fetch).mockImplementationOnce(bad as typeof fetch)
    expect(await go()).toBe(rpc.PUBLIC_RPC)
    expect(await go()).toBe(rpc.PUBLIC_RPC) // Still resting: goes straight to the backup.
    expect(urls()).toEqual(['/api/rpc', rpc.PUBLIC_RPC, rpc.PUBLIC_RPC])
    vi.advanceTimersByTime(21_000)
    expect(await go()).toBe('/api/rpc')
  })
  it('waits as long as it is told to', async () => {
    vi.mocked(fetch).mockImplementationOnce(async () => json({}, 503, { 'retry-after': '600' }))
    await go(); vi.advanceTimersByTime(599_000); expect(await go()).toBe(rpc.PUBLIC_RPC)
    vi.advanceTimersByTime(2_000); expect(await go()).toBe('/api/rpc')
  })
  it('fails loudly only when both are down', async () => { vi.mocked(fetch).mockRejectedValue(new TypeError('offline')); await expect(go()).rejects.toThrow('offline') })
  it('can use a browser-safe address instead of our server', async () => {
    vi.stubEnv('VITE_RPC_URL', 'https://safe.example.com'); vi.resetModules(); rpc = await import('./rpc')
    expect(await go()).toBe('https://safe.example.com')
  })
})

describe('how often to look for a payment', () => {
  it('checks new requests every time and old ones rarely', () => {
    const min = 60_000
    expect([0, 9 * min, 11 * min, 23 * 60 * min, 48 * 60 * min].map(rpc.checkGap)).toEqual([0, 0, min, min, 10 * min])
  })
})
