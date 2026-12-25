import { Keypair, PublicKey, SystemProgram } from '@solana/web3.js'
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from '@solana/spl-token'
import { describe, expect, it, vi } from 'vitest'
import { PAY_TAG } from '../launch'
import { cleanInput, formatUnits, parseUnits, usdToUnits } from './amount'
import { buildInstructions, explainFailure, judge, receivedIn } from './pay'
import { parseRequest, requestLink, type PayRequest } from './request'
import { getToken, TOKENS } from './tokens'

const a = Keypair.generate().publicKey, b = Keypair.generate().publicKey, ref = Keypair.generate().publicKey

describe('amounts', () => {
  it('parses exactly, without float drift', () => {
    expect(parseUnits('0.1', 9)).toBe(100000000n)
    expect(parseUnits('1234567.654321', 6)).toBe(1234567654321n)
    expect(parseUnits('.5', 6)).toBe(500000n)
  })
  it.each(['', '0', '0.0', '-1', '1e5', '1.1234567', 'abc', '.', '99999999999999999999'])('rejects %j', (v) => expect(parseUnits(v, 6)).toBeNull())
  it('round trips', () => expect(formatUnits(parseUnits('12.034', 6)!, 6)).toBe('12.034'))
  it('converts dollars, rounding up', () => {
    expect(usdToUnits('10', 0.000362, 6)).toBe(27624309393n)
    expect(usdToUnits('10', 0, 6)).toBeNull()
    expect(usdToUnits('10', NaN, 6)).toBeNull()
  })
  it('cleans typing', () => {
    expect(cleanInput('1,5', 2)).toBe('1.5')
    expect(cleanInput('00012.3456', 2)).toBe('12.34')
    expect(cleanInput('.5', 2)).toBe('0.5')
    expect(cleanInput('1.2.3', 2)).toBe('1.23')
  })
})

describe('request links', () => {
  const r: PayRequest = { to: a.toBase58(), token: 'any', unit: 'usd', amount: '12.50', reference: ref.toBase58(), name: 'Maya', note: 'tacos & salsa #1 🌮' }
  const hash = (x: PayRequest) => new URL(requestLink(x, 'https://x.test/')).hash
  it('round trips', () => expect(parseRequest(hash(r))).toEqual(r))
  it('ignores other hashes', () => expect(parseRequest('#costs')).toBeNull())
  it.each([
    { to: 'nope' }, { amount: '0' }, { amount: '-5' }, { amount: '1.234' }, { reference: '' },
    { token: 'any', unit: 'token' }, { token: 'FakeMint' as never }, { unit: 'eur' as never },
  ])('rejects tampering %j', (p) => expect(parseRequest(hash({ ...r, ...p } as PayRequest))).toBe('invalid'))
})

describe('checkout links', () => {
  const r: PayRequest = { to: a.toBase58(), token: 'any', unit: 'usd', amount: '9.00', reference: ref.toBase58(), name: 'Taco stand', note: undefined, shop: { order: '1001', origin: 'https://tacos.test' } }
  const parse = (x: PayRequest) => parseRequest(new URL(requestLink(x, 'https://x.test/')).hash)
  it('round trips', () => expect(parse(r)).toEqual(r))
  it('allows an open amount only for shops', () => {
    expect(parse({ ...r, amount: '' })).toMatchObject({ amount: '' })
    expect(parse({ ...r, amount: '', shop: undefined })).toBe('invalid')
  })
  it.each(['javascript:alert(1)', 'https://tacos.test/path', 'nope', '*'])('drops a bad origin %j', (origin) =>
    expect((parse({ ...r, shop: { origin } }) as PayRequest).shop?.origin).toBeUndefined())
})

describe('was it paid in full?', () => {
  const got = (token: 'jelly' | 'usdc' | 'sol', units: bigint) => ({ signature: 's', token, units })
  const usd = { token: 'any', unit: 'usd', amount: '18.40' } as const
  const prices = { usdc: 1, jelly: 0.02 }
  it('catches an edited link that pays 1 cent', () => {
    expect(judge(usd, got('usdc', 10_000n), prices, 5)).toBe('short')
    expect(judge(usd, got('usdc', 10_000n), prices, 9999)).toBe('short')
  })
  it('accepts the full amount in any coin, with a little price movement', () => {
    expect(judge(usd, got('usdc', 18_400_000n), prices, 5)).toBe('paid')
    expect(judge(usd, got('jelly', 920_000_000n), prices, 5)).toBe('paid')
    expect(judge(usd, got('jelly', 890_000_000n), prices, 5)).toBe('paid')
    expect(judge(usd, got('jelly', 800_000_000n), prices, 5)).toBe('short')
  })
  it('does not call an old payment short just because the coin fell', () =>
    expect(judge(usd, got('jelly', 920_000_000n), { jelly: 0.015 }, 86_400)).toBe('received'))
  it('never guesses without a price', () => expect(() => judge(usd, got('sol', 5n), prices, 5)).toThrow())
  it('checks coin amounts exactly', () => {
    const asked = { token: 'jelly', unit: 'token', amount: '10' } as const
    expect(judge(asked, got('jelly', 10_000_000n), {}, 5)).toBe('paid')
    expect(judge(asked, got('jelly', 9_999_999n), {}, 5)).toBe('short')
  })
})

describe('prices', () => {
  const mint = getToken('jelly').mint
  const load = async (reply: (url: string) => object) => {
    vi.resetModules()
    const calls: string[] = []
    vi.stubGlobal('fetch', async (u: string) => { calls.push(u); return { ok: true, status: 200, json: async () => ({}), ...reply(u) } })
    return { calls, fetchPrices: (await import('./tokens')).fetchPrices }
  }
  const good = { json: async () => ({ [mint]: { usdPrice: 0.02 } }) }
  it('shares one lookup', async () => {
    const { calls, fetchPrices } = await load(() => good)
    await Promise.all([fetchPrices(), fetchPrices()])
    expect(await fetchPrices()).toEqual({ jelly: 0.02 })
    expect(calls).toEqual(['/api/prices'])
  })
  it('falls back to Jupiter when ours is down', async () => {
    const { calls, fetchPrices } = await load((u) => (u.startsWith('/api') ? { ok: false, status: 502 } : good))
    expect(await fetchPrices()).toEqual({ jelly: 0.02 })
    expect(calls.length).toBe(2)
  })
  it('fails instead of guessing, then tries again', async () => {
    let up = false
    const { fetchPrices } = await load(() => (up ? good : { ok: false, status: 429 }))
    await expect(fetchPrices()).rejects.toThrow(/unavailable/)
    up = true
    expect(await fetchPrices()).toEqual({ jelly: 0.02 })
  })
})

describe('server check', async () => {
  // @ts-expect-error plain JS file shipped to shops
  const { verifyPayment } = await import('../../public/jellypay-verify.mjs')
  const jelly = getToken('jelly').mint
  const run = async (over: object, meta: object = {}, usd = 9, extra = 'ref') => {
    const tx = { meta: { err: null, preBalances: [9, 0, 0], postBalances: [8, 0, 0], preTokenBalances: [], postTokenBalances: [{ mint: jelly, owner: 'shop', uiTokenAmount: { amount: '100000000' } }], ...meta }, transaction: { message: { accountKeys: ['payer', 'shop', extra].map((pubkey) => ({ pubkey })) } } }
    vi.stubGlobal('fetch', async (u: string) => ({ json: async () => (String(u).includes('jup') ? { [jelly]: { usdPrice: 0.09 } } : { result: tx }) }))
    return verifyPayment({ signature: 's', reference: 'ref', to: 'shop', usd, ...over }).finally(() => vi.unstubAllGlobals())
  }
  it('accepts a full payment', async () => expect(await run({})).toMatchObject({ ok: true, coin: 'jelly', amount: 100 }))
  it('rejects the wrong order, wallet, amount, coin or a failure', async () => {
    expect((await run({ reference: 'other' })).ok).toBe(false)
    expect((await run({ to: 'thief' })).ok).toBe(false)
    expect((await run({ reference: PAY_TAG }, {}, 9, PAY_TAG)).reason).toBe('payment is for a different order')
    expect((await run({}, {}, 20)).reason).toBe('underpaid')
    expect((await run({}, { err: {} })).ok).toBe(false)
    expect((await run({}, { postTokenBalances: [{ mint: 'fake', owner: 'shop', uiTokenAmount: { amount: '999999999999' } }] })).ok).toBe(false)
  })
})

describe('transactions', () => {
  it.each(TOKENS)('$symbol uses the right program and carries the reference', (token) => {
    const ix = buildInstructions({ from: a, to: b, token, units: 5n, note: 'hi', reference: ref })
    const t = ix.at(-1)!
    const program = { native: '11111111111111111111111111111111', spl: TOKEN_PROGRAM_ID.toBase58(), 'token-2022': TOKEN_2022_PROGRAM_ID.toBase58() }[token.program]
    expect(t.programId.toBase58()).toBe(program)
    expect(t.keys.at(-1)).toMatchObject({ pubkey: ref, isSigner: false, isWritable: false })
    expect(ix.flatMap((i) => i.keys).filter((k) => k.isSigner).every((k) => k.pubkey.equals(a))).toBe(true)
  })
  it.each(TOKENS)('$symbol carries the public tag once, on the transfer, with no power over it', (token) => {
    for (const reference of [ref, undefined]) {
      const ix = buildInstructions({ from: a, to: b, token, units: 5n, reference })
      const tags = ix.flatMap((i, n) => i.keys.filter((k) => k.pubkey.toBase58() === PAY_TAG).map((k) => [n, k.isSigner, k.isWritable]))
      expect(tags).toEqual([[ix.length - 1, false, false]])
    }
  })
  it('uses a tag nobody can have a key for', () => {
    expect(PublicKey.findProgramAddressSync([Buffer.from('jellypay')], SystemProgram.programId)[0].toBase58()).toBe(PAY_TAG)
    expect(PublicKey.isOnCurve(new PublicKey(PAY_TAG).toBytes())).toBe(false)
  })
  it('refuses the tag as an order number', () => {
    const link = (reference: string) => new URL(requestLink({ to: b.toBase58(), token: 'any', unit: 'usd', amount: '5', reference }, 'https://x.test/')).hash
    expect(parseRequest(link(ref.toBase58()))).toMatchObject({ amount: '5' })
    expect(parseRequest(link(PAY_TAG))).toBe('invalid')
  })
  const tx = (meta: object) => ({ meta: { err: null, preBalances: [5, 0], postBalances: [2, 3], preTokenBalances: [], postTokenBalances: [], ...meta }, transaction: { message: { accountKeys: [{ pubkey: a.toBase58() }, { pubkey: b.toBase58() }] } } }) as never
  const bal = (mint: string, owner: PublicKey, amount: string) => [{ mint, owner: owner.toBase58(), uiTokenAmount: { amount } }]
  it('reads what the receiver gained', () => {
    expect(receivedIn(tx({ postTokenBalances: bal(getToken('jelly').mint, b, '70') }), b.toBase58(), 's')).toEqual({ signature: 's', token: 'jelly', units: 70n })
    expect(receivedIn(tx({}), b.toBase58(), 's')).toEqual({ signature: 's', token: 'sol', units: 3n })
  })
  it('ignores failed payments, copycat mints and other receivers', () => {
    expect(receivedIn(tx({ err: {} }), b.toBase58(), 's')).toBeNull()
    expect(receivedIn(tx({ postBalances: [5, 0], postTokenBalances: bal(a.toBase58(), b, '70') }), b.toBase58(), 's')).toBeNull()
    expect(receivedIn(tx({ postTokenBalances: bal(getToken('jelly').mint, a, '70') }), ref.toBase58(), 's')).toBeNull()
  })
  it('explains failures', () => {
    expect(explainFailure({ InstructionError: [1, { Custom: 1 }] }, ['Program log: Error: insufficient funds'], getToken('jelly'))).toMatch(/enough JELLYJELLY/)
    expect(explainFailure('AccountNotFound', [], getToken('sol'))).toMatch(/network fee/)
  })
})
