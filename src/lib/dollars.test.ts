import { ComputeBudgetProgram, Connection, Keypair, PublicKey } from '@solana/web3.js'
import { getAssociatedTokenAddressSync } from '@solana/spl-token'
import { afterEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error The server file is plain JavaScript.
import handler, { card, LIMITS as SERVER_LIMITS, orderPath } from '../../api/dollars.js'
import { buildSwap } from './cardpay'
import { base58, buildDollarPayment, checkTerms, costUnits, emailOk, feeCents, LASO_WALLET, LIMITS, nameOk, phoneOk, sealPayment, settled, signInText, toCents, type Terms } from './dollars'
import { getToken } from './tokens'

const me = Keypair.generate().publicKey, sponsor = Keypair.generate().publicKey, USDC = getToken('usdc').mint
const terms = (amount: string, more = {}): Terms => ({ resource: { url: 'https://laso.finance/get-card?amount=25' }, accepts: { scheme: 'exact', network: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', asset: USDC, payTo: LASO_WALLET, amount, extra: { feePayer: sponsor.toBase58() }, ...more } })
const chain = (more = {}) => ({
  getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 100 }),
  simulateTransaction: async () => ({ value: { err: null, logs: [], unitsConsumed: 9000 } }), ...more,
}) as unknown as Connection
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('prices', () => {
  // Read from Laso's own price replies on 25 December 2026.
  it.each([['card', 2753, 27_530_000n], ['link', 1000, 11_500_000n], ['link', 3333, 34_930_000n], ['link', 5777, 60_550_000n], ['link', 20_000, 209_600_000n], ['venmo', 4713, 49_440_000n], ['paypal', 2000, 21_500_000n]] as const)('match Laso for %s %i', (kind, cents, units) => expect(costUnits(kind, cents)).toBe(units))
  it('has no fee on cards', () => expect(feeCents('card', 20_000)).toBe(0))
  it('reads typed dollars without losing a cent', () => expect(['0.29', '19.99', '1.1', '200', ''].map((v) => toCents(v || '0'))).toEqual([29, 1999, 110, 20_000, 0]))
  it('has the same limits on the page and the server', () => expect(SERVER_LIMITS).toEqual(LIMITS))
})

describe('what the wallet is asked to sign', () => {
  it('stops when anything differs from what was shown', () => {
    expect(checkTerms(terms('25000000'), 'card', 2500, me).equals(sponsor)).toBe(true)
    for (const bad of [terms('25000001'), terms('24999999'), terms('25000000', { payTo: me.toBase58() }), terms('25000000', { asset: getToken('jelly').mint }), terms('25000000', { network: 'solana:devnet' }), terms('25000000', { scheme: 'upto' }), terms('25000000', { extra: {} }), terms('25000000', { extra: { feePayer: me.toBase58() } }), null as unknown as Terms])
      expect(() => checkTerms(bad, 'card', 2500, me)).toThrow('Nothing was sent')
  })
  it('is one exact transfer to Laso, with Laso paying the fee', async () => {
    const { tx, nonce } = await buildDollarPayment(chain(), me, terms('25000000'), 'card', 2500), m = tx.message, keys = m.staticAccountKeys
    expect(keys[0].equals(sponsor)).toBe(true)
    expect(m.header.numRequiredSignatures).toBe(2)
    expect(keys[1].equals(me)).toBe(true)
    const steps = m.compiledInstructions
    expect(steps.map((i) => keys[i.programIdIndex].toBase58())).toEqual([ComputeBudgetProgram.programId.toBase58(), ComputeBudgetProgram.programId.toBase58(), 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'])
    const [from, mint, to, owner] = steps[2].accountKeyIndexes.map((i) => keys[i].toBase58()), usdc = new PublicKey(USDC)
    expect([from, mint, to, owner]).toEqual([getAssociatedTokenAddressSync(usdc, me).toBase58(), USDC, getAssociatedTokenAddressSync(usdc, new PublicKey(LASO_WALLET)).toBase58(), me.toBase58()])
    expect(Buffer.from(steps[2].data).readBigUInt64LE(1)).toBe(25_000_000n)
    expect(Buffer.from(steps[3].data).toString()).toBe(nonce)
    expect(nonce).toMatch(/^[0-9a-f]{32}$/)
    const sealed = JSON.parse(atob(sealPayment(terms('25000000'), tx)))
    expect(sealed).toMatchObject({ x402Version: 2, accepted: { payTo: LASO_WALLET } })
    expect(sealed.payload.transaction).toBe(Buffer.from(tx.serialize()).toString('base64'))
  })
  it('stops when the test run fails', async () => {
    const poor = chain({ simulateTransaction: async () => ({ value: { err: { InstructionError: [2, { Custom: 1 }] }, logs: ['Error: insufficient funds'] } }) })
    await expect(buildDollarPayment(poor, me, terms('25000000'), 'card', 2500)).rejects.toThrow('enough USDC')
  })
  it('swaps into the payer’s own wallet, and stops if too little would arrive', async () => {
    const jelly = getToken('jelly'), route = { inAmount: '1', outAmount: '1', otherAmountThreshold: '1' }, mine = getAssociatedTokenAddressSync(new PublicKey(USDC), me).toBase58()
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ setupInstructions: [], swapInstruction: { programId: 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4', data: '', accounts: [{ pubkey: me.toBase58(), isSigner: true, isWritable: true }] } })))
    const account = (n: bigint) => { const d = Buffer.alloc(165); d.writeBigUInt64LE(n, 64); return d }, asked: string[] = []
    const run = (had: bigint, has: bigint) => buildSwap(chain({ getAccountInfo: async () => ({ data: account(had) }), simulateTransaction: async (_: unknown, o: { accounts: { addresses: string[] } }) => { asked.push(...o.accounts.addresses); return { value: { err: null, logs: [], unitsConsumed: 1, accounts: [{ data: [account(has).toString('base64'), 'base64'] }] } } } }), { from: me, units: 25_000_000n, quote: { token: jelly, spend: 1n, route }, price: 0.02 })
    expect((await run(7_000_000n, 32_000_000n)).tx.message.compiledInstructions).toHaveLength(3)
    expect(asked).toEqual([mine])
    await expect(run(7_000_000n, 31_999_999n)).rejects.toThrow('came up short')
    await expect(buildSwap(chain(), { from: me, units: 1n, quote: { token: getToken('usdc'), spend: 1n } })).rejects.toThrow('already in dollars')
  })
})

describe('when the answer gets lost', () => {
  const look = (memo: string | null, height: number, err: unknown = null) => settled(chain({ getBlockHeight: async () => height, getSignaturesForAddress: async () => [{ signature: 'sig', err, memo }] }), me, 'abc123', 100, 0)
  it('finds the payment by its note', async () => expect(await look('[32] abc123', 50)).toEqual({ signature: 'sig' }))
  it('only says no once it can’t land any more', async () => { expect(await look('[32] other', 111)).toBe('no'); expect(await look('[32] abc123', 111, { failed: 1 })).toBe('no'); expect(await look(null, 110)).toBe('unknown') })
  it('says so when Solana can’t be asked', async () => expect(await settled(chain({ getBlockHeight: async () => { throw new Error('down') } }), me, 'abc123', 100, 0)).toBe('unknown'))
})

it('lays out the sign-in the standard way', () => expect(signInText({ domain: 'laso.finance', uri: 'https://laso.finance/auth', version: '1', nonce: 'n1', issuedAt: 'a', expirationTime: 'b', statement: 'Sign in to Laso Finance', resources: ['https://laso.finance/auth'] }, 'ADDR'))
  .toBe('laso.finance wants you to sign in with your Solana account:\nADDR\n\nSign in to Laso Finance\n\nURI: https://laso.finance/auth\nVersion: 1\nChain ID: 5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp\nNonce: n1\nIssued At: a\nExpiration Time: b\nResources:\n- https://laso.finance/auth'))
it('writes base58 the way Solana does', () => { for (let i = 0; i < 20; i++) { const k = Keypair.generate().publicKey; expect(base58(k.toBytes())).toBe(k.toBase58()) } expect(base58(new Uint8Array(32))).toBe('1'.repeat(32)) })
it('checks who gets the money', () => {
  expect([phoneOk('(555) 123-4567'), phoneOk('+1 555 123 4567'), phoneOk('155512345'), phoneOk('1234567890')]).toEqual(['5551234567', '5551234567', null, null])
  expect([emailOk(' jane@example.com '), emailOk('jane@'), nameOk('Jane'), nameOk('Jane Ann'), nameOk('José')]).toEqual(['jane@example.com', null, 'Jane', null, null])
})

describe('the server', () => {
  const laso = vi.fn()
  const run = async (body: unknown, headers = {}) => {
    vi.stubGlobal('fetch', laso)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let status = 0, out: unknown
    const res = { setHeader() {}, status(s: number) { status = s; return this }, json(b: unknown) { out = b; return this } }
    await handler({ method: 'POST', headers: { origin: 'https://jellypay.fun', host: 'jellypay.fun', 'x-real-ip': String(Math.random()), ...headers }, body }, res)
    return { status, out: out as Record<string, unknown> }
  }
  const reply = (status: number, body: unknown, headers = {}) => laso.mockResolvedValueOnce(new Response(JSON.stringify(body), { status, headers }))
  const payment = 'A'.repeat(40), pay = { do: 'pay', kind: 'card', cents: 2500, payment, agreed: true }
  const receipt = { 'payment-response': btoa(JSON.stringify({ success: true, transaction: 'sig' })) }
  afterEach(() => { laso.mockReset() })

  it('builds only the addresses it should', () => {
    expect(orderPath({ kind: 'card', cents: 2753 })).toBe('/get-card?amount=27.53')
    expect(orderPath({ kind: 'link', cents: 1000 })).toBe('/get-push-to-card?amount=10&currency=USD')
    const person = { id: '5551234567', first: 'Jane', last: 'Doe' }
    expect(orderPath({ kind: 'venmo', cents: 500, person })).toBe('/send-payment?platform=venmo&amount=5&recipient_id=5551234567&recipient_first_name=Jane&recipient_last_name=Doe')
    for (const bad of [{ kind: 'card', cents: 499 }, { kind: 'card', cents: 20_001 }, { kind: 'card', cents: 500.5 }, { kind: 'card', cents: '500' }, { kind: 'constructor', cents: 500 }, { kind: 'venmo', cents: 500 }, { kind: 'paypal', cents: 500, person }, { kind: 'venmo', cents: 500, person: { ...person, last: 'D&x=1' } }]) expect(orderPath(bad)).toBeNull()
  })
  it('turns away other sites, unknown jobs, untouched terms and blocked countries before asking Laso', async () => {
    expect((await run(pay, { origin: 'https://evil.example' })).status).toBe(403)
    expect((await run({ do: 'constructor' })).status).toBe(400)
    expect((await run({ ...pay, agreed: false })).out).toEqual({ error: 'terms' })
    expect((await run(pay, { 'x-vercel-ip-country': 'CU' })).out).toEqual({ error: 'country' })
    expect((await run({ ...pay, payment: 'not a payment' })).status).toBe(400)
    expect((await run({ do: 'withdraw', token: 'T'.repeat(30), dollars: 5, to: 'nope', key: crypto.randomUUID() })).status).toBe(400)
    expect(laso).not.toHaveBeenCalled()
  })
  it('hands back the card, or the receipt when Laso took the money but failed', async () => {
    reply(200, { auth: { id_token: 'tok', refresh_token: 'secret' }, card: { card_id: 'O-1' } }, receipt)
    expect((await run(pay)).out).toEqual({ token: 'tok', signature: 'sig', card: 'O-1' })
    expect(laso.mock.calls[0]).toMatchObject(['https://laso.finance/get-card?amount=25', { headers: { 'PAYMENT-SIGNATURE': payment } }])
    reply(422, { error: 'unavailable' }, receipt)
    expect(await run(pay)).toMatchObject({ status: 200, out: { signature: 'sig' } })
    expect(laso).toHaveBeenCalledTimes(2)
  })
  it('only promises nothing was charged when Laso is sure', async () => {
    reply(402, { success: false, errorReason: 'insufficient_funds' }); expect((await run(pay)).out).toEqual({ error: 'refused' })
    reply(402, { success: false, errorReason: 'settlement_pending' }); expect((await run(pay)).out).toEqual({ error: 'lost' })
    laso.mockRejectedValueOnce(new Error('timeout')); expect((await run(pay)).out).toEqual({ error: 'lost' })
  })
  it('drops links that aren’t secure and says when ID is needed', async () => {
    reply(200, { redemption_url: 'javascript:alert(1)' }, receipt); expect((await run({ ...pay, kind: 'link' })).out).toEqual({ signature: 'sig' })
    reply(200, { kyc_required: true, auth: { id_token: 'tok' } }, receipt); expect((await run({ ...pay, kind: 'venmo', person: { id: '5551234567', first: 'Jane', last: 'Doe' } })).out).toEqual({ token: 'tok', signature: 'sig', idCheck: true })
  })
  it('never logs what it was sent or got back', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    laso.mockRejectedValueOnce(new Error('4111111111111111')); await run({ do: 'card', token: 'SECRETTOKENSECRETTOKEN', id: 'O-1' })
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/4111|SECRET|O-1/)
  })
  it('shows card details only once they are ready', () => {
    const c = { card_id: 'O-1', usd_amount: 25, timestamp: 5, status: 'ready', card_details: { card_number: '4111 1111 1111 1111', exp_month: '3', exp_year: '2027', cvv: '012', available_balance: 25, billing_address: { name: 'Laso Finance', line_1: '1 A St', line_2: '#2', city: 'Covina', state: 'CA', zip: '91723' } } }
    expect(card(c)).toEqual({ id: 'O-1', dollars: 25, at: 5, ready: true, details: { number: '4111111111111111', month: '03', year: '27', cvv: '012', balance: 25, billing: { name: 'Laso Finance', street: '1 A St #2', city: 'Covina', state: 'CA', zip: '91723' } } })
    expect(card({ ...c, status: 'pending' })).toEqual({ id: 'O-1', dollars: 25, at: 5, ready: false })
  })
})
