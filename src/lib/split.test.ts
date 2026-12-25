import { Keypair, PublicKey, type Connection } from '@solana/web3.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PAY_TAG } from '../launch'
import { buildInstructions } from './pay'
import { dollars, list, parseTab, readLine, readTab, shareKey, shares, tabLink, type Tab } from './split'
import { getToken } from './tokens'

const to = Keypair.generate().publicKey.toBase58(), reference = Keypair.generate().publicKey.toBase58()
const tab: Tab = { to, reference, cents: 8400, who: ['Sam', 'Jo', 'Kim'], mine: true, note: 'Dinner', name: 'Alex' }

describe('reading a line', () => {
  it.each([
    ['dinner 84 with sam jo kim', 8400, 'Dinner', ['Sam', 'Jo', 'Kim']],
    ['dinner 84 with sam, jo and kim', 8400, 'Dinner', ['Sam', 'Jo', 'Kim']],
    ['Split $84.50 for pizza w/ sam & jo', 8450, 'Pizza', ['Sam', 'Jo']],
    ['84 for 2 pizzas with sam', 8400, '2 pizzas', ['Sam']],
    ['2 pizzas 40 with sam', 4000, '2 pizzas', ['Sam']],
    ['$1,240 cabin with mary ann, jo', 124000, 'Cabin', ['Mary Ann', 'Jo']],
    ['with sam and jo for tacos 30', 3000, 'Tacos', ['Sam', 'Jo']],
    ['dinner with sam jo 84', 8400, 'Dinner', ['Sam', 'Jo']],
    ['dinner was 84 with me, sam and SAM', 8400, 'Dinner', ['Sam']],
    ['84 with sam', 8400, undefined, ['Sam']],
    ['dîner 60 with zoë, 李雷 and josé', 6000, 'Dîner', ['Zoë', '李雷', 'José']],
    ['dinner with sam', null, 'Dinner', ['Sam']],
    ['dinner 84', 8400, 'Dinner', []],
    ['', null, undefined, []],
    ['0 with sam', null, undefined, ['Sam']],
  ])('%j', (line, cents, note, who) => { const r = readLine(line); expect(r.who).toEqual(who); if (cents) expect(r).toEqual({ cents, note, who }); else expect(r.cents).toBeNull() })
  it('never leaves a comma in a name, so the link always reads back', () => { for (const n of readLine('10 with a,b;c, <d>, e|f').who) expect(n).not.toMatch(/[,<>|;]/) })
})

describe('shares', () => {
  it('counts whoever paid, and gives them the odd cents', () => { expect(shares(tab)).toEqual([2100, 2100, 2100]); expect(shares({ cents: 1000, who: ['a', 'b'], mine: true })).toEqual([333, 333]) })
  it('adds up to the whole bill when they weren’t there', () => { const s = shares({ cents: 1000, who: ['a', 'b', 'c'], mine: false }); expect(s).toEqual([334, 333, 333]) })
  it('reads well', () => { expect([dollars(2100), dollars(2133)]).toEqual(['$21', '$21.33']); expect([list(['A']), list(['A', 'B']), list(['A', 'B', 'C'])]).toEqual(['A', 'A and B', 'A, B and C']) })
})

describe('the link', () => {
  const hash = (t: Partial<Tab>) => tabLink({ ...tab, ...t }, '')
  it('reads back the same', () => { for (const t of [tab, { ...tab, mine: false, note: undefined, name: undefined }, { ...tab, who: ['Zoë', 'O’Neil & co', '#1 fan'] }]) expect(parseTab(tabLink(t, ''))).toEqual(t) })
  it.each([['to', 'x'], ['ref', 'x'], ['ref', PAY_TAG], ['total', '0'], ['total', '-5'], ['total', '1e3'], ['total', '1000001'], ['total', '2'], ['who', ''], ['who', 'Sam,,Jo'], ['who', 'Sam,sam'], ['who', Array.from({ length: 20 }, (_, i) => `p${i}`).join()]])('refuses %s=%s', (k, v) => {
    const q = new URLSearchParams(hash({}).slice(5)); q.set(k, v); expect(parseTab(`#tab?${q}`)).toBe('invalid')
  })
  it('leaves other links alone', () => { expect(parseTab('#split')).toBeNull(); expect(parseTab('#pay?to=x')).toBeNull() })
})

describe('who has paid', () => {
  afterEach(() => vi.unstubAllGlobals())
  /** A chain that only knows these payments, oldest first. */
  function chain(list: { sig: string; person: number | null; units: bigint; ago?: number; to?: string; mint?: string; err?: unknown }[], price = 0.02) {
    const calls = { read: 0 }, now = Date.now() / 1000
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const json = (o: unknown) => new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json' } })
      if (String(url).includes('price')) return json({ [getToken('jelly').mint]: { usdPrice: price } })
      calls.read++
      const p = list.find((x) => x.sig === JSON.parse(String(init?.body)).params[0])!, bal = (n: bigint) => [{ mint: p.mint ?? getToken('jelly').mint, owner: p.to ?? to, uiTokenAmount: { amount: String(n) } }]
      return json({ result: { meta: { err: null, preBalances: [9], postBalances: [9], preTokenBalances: bal(5n), postTokenBalances: bal(5n + p.units) }, transaction: { message: { accountKeys: [{ pubkey: reference }, ...(p.person === null ? [] : [{ pubkey: shareKey(reference, p.person).toBase58() }])] } } } })
    })
    const c = { getSignaturesForAddress: async (k: PublicKey) => { expect(k.toBase58()).toBe(reference); return [...list].reverse().map((p) => ({ signature: p.sig, err: p.err ?? null, blockTime: now - (p.ago ?? 5) })) } } as unknown as Connection
    return { c, calls }
  }
  const full = 1_050_000_000n // $21 of jelly at 2 cents
  it('matches each payment to its person, and reads each one once', async () => {
    const { c, calls } = chain([{ sig: 'a', person: 2, units: full }, { sig: 'b', person: 0, units: full }]), seen = new Map()
    const paid = await readTab(c, tab, seen)
    expect([...paid.keys()].sort()).toEqual([0, 2]); expect(paid.get(0)).toEqual({ signature: 'b', token: 'jelly', units: full, verdict: 'paid' })
    await readTab(c, tab, seen); expect(calls.read).toBe(2)
  })
  it('ignores payments that failed, went elsewhere, used a copycat coin or name nobody', async () => {
    const { c } = chain([{ sig: 'a', person: 0, units: full, err: {} }, { sig: 'b', person: 0, units: full, to: Keypair.generate().publicKey.toBase58() }, { sig: 'c', person: 1, units: full, mint: Keypair.generate().publicKey.toBase58() }, { sig: 'd', person: null, units: full }])
    expect((await readTab(c, tab)).size).toBe(0)
  })
  it('says when it was too little, until the rest is paid properly', async () => {
    const small = { sig: 'a', person: 1, units: 1000n }
    expect((await readTab(chain([small]).c, tab)).get(1)?.verdict).toBe('short')
    expect((await readTab(chain([small, { sig: 'b', person: 1, units: full }]).c, tab)).get(1)).toMatchObject({ signature: 'b', verdict: 'paid' })
    expect((await readTab(chain([{ sig: 'b', person: 1, units: full }, small]).c, tab)).get(1)).toMatchObject({ signature: 'b', verdict: 'paid' })
  })
  it('keeps a paid share paid when the coin drops', async () => {
    const seen = new Map(), l = [{ sig: 'a', person: 0, units: full }]
    await readTab(chain(l).c, tab, seen); expect((await readTab(chain(l, 0.001).c, tab, seen)).get(0)?.verdict).toBe('paid')
  })
  it('puts the bill and the person on the payment, and no names', () => {
    const ix = buildInstructions({ from: Keypair.generate().publicKey, to: new PublicKey(to), token: getToken('jelly'), units: full, note: tab.note, reference: new PublicKey(reference), receipt: shareKey(reference, 1) })
    const keys = ix.flatMap((i) => i.keys.map((k) => k.pubkey.toBase58()))
    expect(keys).toEqual(expect.arrayContaining([PAY_TAG, reference, shareKey(reference, 1).toBase58()])); expect(ix.map((i) => i.data.toString()).join()).not.toMatch(/Sam|Jo|Kim|Alex/)
    expect(new Set([0, 1, 2].map((i) => shareKey(reference, i).toBase58())).size).toBe(3)
  })
})
