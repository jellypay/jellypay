import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkInstructions, getQuote, jumped } from './cardpay'
import { CARDS } from './cards'
import { getToken, TOKENS } from './tokens'

const USDC = getToken('usdc').mint, ID = '6b2e7524-8001-4fcf-98e6-ffd6aabbccdd', SECRET = 'secret_token_12345'
type Reply = { status: number; body: any }
let server: any

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
const tool = (text: string, isError = false) => json({ result: { isError, content: [{ type: 'text', text }] } })
const sale = (over = {}) => tool(JSON.stringify({ response: { invoice_id: ID, invoice_access_token: SECRET, expiration_minutes: 60, payment_info: { address: 'store', contractAddress: USDC, altBasePrice: 5_050_000, ...over } } }))
/** Answers the guest pass, then each store call in turn. */
function store(...answers: Response[]) {
  vi.stubGlobal('fetch', vi.fn(async (u) => (String(u).includes('/token') ? json({ access_token: 'p' }) : answers.shift()!)))
}
const sent = () => vi.mocked(fetch).mock.calls.filter((c) => String(c[0]).endsWith('/mcp')).map((c) => JSON.parse(String(c[1]!.body)).params)

async function call(body: unknown, headers = {}, method = 'POST'): Promise<Reply> {
  const out: Reply = { status: 0, body: null }
  const res = { setHeader() {}, status(s: number) { out.status = s; return res }, json(b: unknown) { out.body = b } }
  await server.default({ method, body, headers: { origin: 'https://jellypay.test', host: 'jellypay.test', 'x-real-ip': '1', ...headers } }, res)
  return out
}
const good = { do: 'order', card: 'starbucks-usa', value: 5, email: 'buyer@example.com', agreed: true }

beforeEach(async () => {
  vi.resetModules(); vi.spyOn(console, 'error').mockImplementation(() => {})
  // @ts-expect-error The server functions are plain JavaScript.
  server = await import('../../api/cards.js')
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('the page and the server sell the same cards', () => {
  expect(Object.fromEntries(CARDS.map((c) => [c.id, [c.min, c.max]]))).toEqual(server.CARDS)
  for (const c of CARDS) for (const v of c.picks) expect(v >= c.min && v <= c.max).toBe(true)
})

describe('placing an order', () => {
  it('asks for the right card and returns the exact price', async () => {
    store(sale())
    const r = await call(good)
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ id: ID, secret: SECRET, to: 'store', units: '5050000' })
    expect(sent()).toEqual([{ name: 'buy-products', arguments: { cart_items: [{ product_id: 'starbucks-usa', package_value: '5' }], payment_method: 'usdc_solana', email: 'buyer@example.com', return_payment_link: false } }])
  })
  it.each([
    ['an unknown card', { card: 'nope' }, 400], ['a built-in name as a card', { card: 'constructor' }, 400], ['too little', { value: 4.99 }, 400], ['too much', { value: 501 }, 400],
    ['a part of a cent', { value: 5.005 }, 400], ['no amount', { value: 'x' }, 400], ['a bad email', { email: 'a@b' }, 400], ['no agreement', { agreed: 'yes' }, 400],
  ])('refuses %s without asking the store', async (_n, over, status) => {
    store()
    expect((await call({ ...good, ...over })).status).toBe(status)
    expect(fetch).not.toHaveBeenCalled()
  })
  it('refuses other sites, blocked countries and reads by link', async () => {
    store()
    expect((await call(good, { origin: 'https://evil.test' })).status).toBe(403)
    expect((await call(good, { origin: undefined })).status).toBe(403)
    expect((await call(good, { 'x-vercel-ip-country': 'KP' })).body).toEqual({ error: 'country' })
    expect((await call(good, {}, 'GET')).status).toBe(405)
    expect(fetch).not.toHaveBeenCalled()
  })
  it.each([['too high', { altBasePrice: 5_600_000 }], ['too low', { altBasePrice: 1 }], ['not whole', { altBasePrice: 5_050_000.5 }], ['in another coin', { contractAddress: 'other' }]])('stops when the price is %s', async (_n, over) => {
    store(sale(over))
    expect(await call(good)).toEqual({ status: 502, body: { error: 'odd price' } })
  })
  it('passes on why the store said no', async () => {
    store(tool(JSON.stringify({ code: 'INVALID_INPUT', details: { status: 'product_not_available' } }), true))
    expect((await call(good)).body).toEqual({ error: 'product_not_available' })
  })
  it('gets a new guest pass once when the old one is refused', async () => {
    store(json({}, 401), sale())
    expect((await call(good)).status).toBe(200)
    store(json({}, 401), json({}, 401))
    expect((await call(good)).status).toBe(502)
  })
  it('slows down one visitor without slowing others', async () => {
    store(...Array.from({ length: 8 }, () => sale()))
    for (let i = 0; i < 6; i++) expect((await call(good)).status).toBe(200)
    expect((await call(good)).status).toBe(429)
    expect((await call(good, { 'x-real-ip': '2' })).status).toBe(200)
  })
  it('never writes the order’s secret to the log', async () => {
    store(json({}, 500))
    await call({ do: 'read', id: ID, secret: SECRET })
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(SECRET)
  })
})

describe('reading an order', () => {
  const page = 'https://www.bitrefill.com/account/1', d = (over = {}, order = {}) => ({ invoice_status: 'complete', orders_delivery_status: 'all_delivered', orders: [{ status: 'delivered', access_link: page, redemption_info: { code: '0061', pin: '0042' }, ...order }], ...over })
  it('gives the code only when the card is ready, with its leading zeros', () => {
    expect(server.read(d())).toMatchObject({ state: 'ready', code: '0061', pin: '0042', page })
    expect(server.read(d({ invoice_status: 'payment_confirmed' }, { status: 'processing' })).code).toBeUndefined()
  })
  it.each([
    ['unpaid', { invoice_status: 'unpaid', orders_delivery_status: 'not_delivered' }, { status: 'created' }],
    ['working', { invoice_status: 'payment_confirmed', orders_delivery_status: 'not_delivered' }, { status: 'processing' }],
    ['review', { invoice_status: 'blocked', orders_delivery_status: 'not_delivered' }, { status: 'created' }],
    ['retrying', { orders_delivery_status: 'all_error' }, { status: 'failed', will_retry: true }],
    ['problem', { orders_delivery_status: 'all_error' }, { status: 'failed', will_retry: false }],
    ['problem', { invoice_status: 'denied', orders_delivery_status: 'not_delivered' }, { status: 'created' }],
    ['refunded', {}, { refunded: true }],
  ])('says %s', (state, over, order) => expect(server.read(d(over, order)).state).toBe(state))
  it('never links anywhere unsafe', () => {
    const r = server.read(d({}, { access_link: 'https://evil.test/x', redemption_info: { link: 'javascript:alert(1)' } }))
    expect([r.page, r.link]).toEqual([undefined, undefined])
  })
  it('turns the store’s text into a status', async () => {
    store(tool(`invoice_id: ${ID}\ninvoice_status: complete\norders_delivery_status: all_delivered\norders[1]:\n  - order_id: 1\n    status: delivered\n    refunded: false\n    redemption_info:\n      code: "0061234500009876"\n`))
    expect(await call({ do: 'read', id: ID, secret: SECRET })).toMatchObject({ status: 200, body: { state: 'ready', code: '0061234500009876' } })
  })
})

describe('what a wallet may be asked to sign', () => {
  const me = Keypair.generate().publicKey, other = Keypair.generate().publicKey
  const step = (programId: PublicKey, signer?: PublicKey) => new TransactionInstruction({ programId, keys: signer ? [{ pubkey: signer, isSigner: true, isWritable: true }] : [] })
  it('allows known programs signed by the buyer', () => expect(() => checkInstructions([step(ComputeBudgetProgram.programId), step(SystemProgram.programId, me)], me)).not.toThrow())
  it('stops unknown programs and other signers', () => {
    expect(() => checkInstructions([step(other, me)], me)).toThrow('unexpected')
    expect(() => checkInstructions([step(SystemProgram.programId, other)], me)).toThrow('unexpected')
  })
})

describe('the price in the buyer’s coin', () => {
  const swap = (rate: number) => vi.stubGlobal('fetch', vi.fn(async (u) => { const n = Number(new URL(String(u)).searchParams.get('amount')); const slip = Number(new URL(String(u)).searchParams.get('slippageBps')) / 1e4; return json({ inAmount: String(n), outAmount: String(Math.floor(n * rate)), otherAmountThreshold: String(Math.floor(n * rate * (1 - slip))) }) }))
  it('is the price itself in USDC', async () => expect(await getQuote(getToken('usdc'), 5_050_000n, 1)).toMatchObject({ spend: 5_050_000n }))
  it('always covers the card, by no more than 1%', async () => {
    swap(0.02 * 0.995)
    for (const t of TOKENS.filter((x) => x.id !== 'usdc' && x.decimals === 6)) {
      const q = await getQuote(t, 5_050_000n, 0.02), least = Number(q.route!.otherAmountThreshold)
      expect(least).toBeGreaterThanOrEqual(5_050_000); expect(least).toBeLessThanOrEqual(5_050_000 * (t.id === 'jellypay' ? 1.03 : 1.01))
    }
  })
  it('refuses to lose over 5% on a swap', async () => { swap(0.02 * 0.9); await expect(getQuote(getToken('jelly'), 5_050_000n, 0.02)).rejects.toThrow('more than 5%') })
  it('shows a price that jumped before anyone pays it', () => {
    const token = getToken('jelly')
    expect([101n, 102n, 103n].map((spend) => jumped({ token, spend }, { token, spend: 100n }))).toEqual([false, false, true])
  })
})
