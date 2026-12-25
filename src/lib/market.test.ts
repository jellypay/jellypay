import { Keypair, PublicKey } from '@solana/web3.js'
// @ts-expect-error Node only. The page's own types don't include it.
import { sign as edSign, createPrivateKey } from 'node:crypto'
import { describe, expect, it } from 'vitest'
// @ts-expect-error Plain JavaScript that runs on the server.
import { COINS, createMarket, from58, to58 } from '../../api/_market/market.js'
import { PAY_TAG } from '../launch'
import { extOf, jobs, MARKET_COINS, matches, proofText, readItem, safeName, type Draft } from './market-rules'
import { buildInstructions } from './pay'
import { getToken } from './tokens'

const PRICE: Record<string, number> = { [COINS.jellypay[0]]: 0.00002, [COINS.jelly[0]]: 0.02, [COINS.jellyt[0]]: 0.001 }
const pdf = (n: number) => Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(n - 9, 1)])
const jpg = Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.alloc(500, 2)]).toString('base64')
const good: Draft = { title: 'Reef brushes', about: 'Forty brushes for painting water.', kind: 'art', price: 5, file: { name: 'reef.pdf', size: 2000 } }

/** A store in memory, a chain in memory, and wallets that sign like real ones. */
function world({ review = false } = {}) {
  let now = 1_800_000_000_000, list: { data: string; etag: number } | null = null, clash = 0
  const blobs = new Map<string, Buffer>(), txs = new Map<string, any>(), holdings = new Map<string, any>(), count = { files: 0 }
  const boss = Keypair.generate()
  const store = {
    read: async () => (list ? { data: JSON.parse(list.data), etag: list.etag } : null),
    write: async (data: unknown, etag?: number) => { if (clash > 0) { clash--; return false } if ((list?.etag ?? undefined) !== etag) return false; list = { data: JSON.stringify(data), etag: (etag ?? 0) + 1 }; return true },
    put: async (p: string, b: Buffer) => { blobs.set(p, b); count.files++ }, get: async (p: string) => blobs.get(p) ?? null,
    peek: async (p: string) => { const b = blobs.get(p); return b ? { size: b.length, head: b.subarray(0, 16) } : null },
    upload: async (p: string) => `put:${p}`, link: async (p: string) => `get:${p}`, remove: async (ps: string[]) => { ps.forEach((p) => blobs.delete(p)) },
  }
  const rpc = async (m: string, [a]: any[]) => m === 'getTransaction' ? txs.get(a) ?? null
    : m === 'getSignaturesForAddress' ? [...txs].filter(([, t]) => t.transaction.message.accountKeys.some((k: any) => k.pubkey === a)).map(([signature, t]) => ({ signature, err: t.meta.err }))
    : { value: holdings.has(a) ? { data: { parsed: { info: holdings.get(a) } } } : null }
  const market = createMarket({ store, rpc, prices: async () => PRICE, secret: 'x'.repeat(40), owners: [boss.publicKey.toBase58()], now: () => now, review })
  const key = (k: Keypair) => createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), k.secretKey.subarray(0, 32)]), format: 'der', type: 'pkcs8' })
  const prove = (k: Keypair, job: string, at = now) => ({ wallet: k.publicKey.toBase58(), at, proof: edSign(null, Buffer.from(proofText(job, k.publicKey.toBase58(), at)), key(k)).toString('base64') })
  const hold = (k: Keypair, dollars: number, coin = 'jellypay', owner = k) => { const at = Keypair.generate().publicKey.toBase58(), [mint] = COINS[coin]; holdings.set(at, { mint, owner: owner.publicKey.toBase58(), tokenAmount: { amount: String(Math.round((dollars / PRICE[mint]) * 1e6)) } }); return at }
  const start = (k: Keypair, item = good, o: object = {}) => market.run({ do: 'list', item, cover: jpg, holding: hold(k, 6), ...prove(k, jobs.list(readItem(item).item ?? item)), ...o })
  const list_ = async (k: Keypair, item = good, body = pdf(item.file.size)) => { const r = await start(k, item); blobs.set(r.upload.slice(4), body); return market.run({ do: 'publish', id: r.id, ticket: r.ticket }) }
  /** What the chain shows after `from` pays `units` of `coin` to `to` with these keys on the transfer. */
  const pay = ({ from, to, coin, units, keys = [], late = 5, err = null }: { from: string; to: string; coin: string; units: bigint; keys?: string[]; late?: number; err?: unknown }) => {
    const sig = to58(Buffer.from([...Keypair.generate().secretKey])), mint = COINS[coin]?.[0] ?? coin
    txs.set(sig, { blockTime: now / 1000 + late, transaction: { message: { accountKeys: [from, to, ...keys].map((pubkey) => ({ pubkey })) } }, meta: { err, preTokenBalances: [{ mint, owner: to, uiTokenAmount: { amount: '700' } }], postTokenBalances: [{ mint, owner: to, uiTokenAmount: { amount: String(700n + units) } }] } })
    return sig
  }
  const quote = (id: string, buyer: string, coin = 'jelly', check?: boolean) => market.run({ do: 'quote', id, buyer, coin, check })
  const settle = (q: any, from: string, o: object = {}) => pay({ from, to: q.to, coin: q.coin, units: BigInt(q.units), keys: [PAY_TAG, q.receipt, q.key], ...o })
  return { market, blobs, count, boss, prove, hold, start, list: list_, pay, quote, settle, later: (ms: number) => { now += ms }, clash: (n: number) => { clash = n }, saved: () => JSON.parse(list!.data), refill: (d: unknown) => { list!.data = JSON.stringify(d) } }
}
const seller = Keypair.generate(), buyer = Keypair.generate(), other = Keypair.generate(), B = buyer.publicKey.toBase58(), S = seller.publicKey.toBase58()

describe('market rules', () => {
  it('cleans a listing and keeps what was typed', () => expect(readItem({ ...good, title: '  Reef\u202E\n brushes ' }).item).toEqual({ ...good, title: 'Reef brushes' }))
  it.each([
    [{ title: '' }, 'title'], [{ title: 'x'.repeat(61) }, 'title'], [{ title: 'Claim at jelly.com' }, 'title'], [{ about: ' ' }, 'about'], [{ about: 'see https://evil' }, 'about'], [{ kind: 'toString' }, 'kind'],
    [{ price: 0.5 }, 'price'], [{ price: 501 }, 'price'], [{ price: 1.234 }, 'price'], [{ price: 'NaN' }, 'price'], [{ file: null }, 'file'], [{ file: { name: 'a.zip', size: 5 } }, 'file'], [{ file: { name: 'a.pdf.exe', size: 5 } }, 'file'],
    [{ file: { name: 'constructor', size: 5 } }, 'file'], [{ file: { name: 'a.constructor', size: 5 } }, 'file'], [{ file: { name: 'a.svg', size: 5 } }, 'file'], [{ file: { name: 'a.pdf', size: 0 } }, 'file'], [{ file: { name: 'a.pdf', size: 21 * 1024 * 1024 } }, 'file'],
  ])('refuses %j', (bad, field) => expect(readItem({ ...good, ...bad })).toMatchObject({ field }))
  it('says everything that is wrong at once', () => expect(Object.keys(readItem({}).errors)).toEqual(['file', 'title', 'about', 'kind', 'price']))
  it('allows ordinary prices and words', () => { for (const price of [1, 4.99, 19.95, 0.1 + 1, 500]) expect(readItem({ ...good, price, about: 'Version 2.0, e.g. for A4. Made w/ love.' }).error).toBeUndefined() })
  it('names files safely', () => {
    expect(safeName('../../My  Song!!.MP3')).toBe('My-Song.mp3')
    expect(safeName('日本.jpeg')).toBe('file.jpg')
    expect(extOf('noext')).toBeNull()
  })
  it('checks what a file really is', () => {
    expect(matches('pdf', pdf(20))).toBe(true)
    expect(matches('pdf', Buffer.from('MZ program'))).toBe(false)
    expect(matches('wav', Buffer.from('RIFF1234WEBP'))).toBe(false)
    expect(matches('mp3', Buffer.from('ID3abc'))).toBe(true)
    expect(matches('png', Buffer.alloc(0))).toBe(false)
  })
  it('takes the same coins on both sides', () => {
    expect(Object.keys(COINS)).toEqual(MARKET_COINS)
    for (const c of MARKET_COINS) expect(COINS[c]).toEqual([getToken(c).mint, getToken(c).decimals])
  })
  it('reads addresses like Solana does', () => {
    for (let i = 0; i < 40; i++) { const k = Keypair.generate().publicKey; expect(to58(k.toBytes())).toBe(k.toBase58()); expect(Buffer.compare(from58(k.toBase58()), k.toBuffer())).toBe(0) }
    expect(to58(new Uint8Array(32))).toBe(PublicKey.default.toBase58())
    for (const x of ['', 'nope', 'z'.repeat(44), null, {}]) expect(from58(x)).toBeNull()
  })
})

describe('listing', () => {
  it('goes up after the file arrives, and hides where it is kept', async () => {
    const w = world(), { id, status } = await w.list(seller)
    expect(status).toBe('live')
    const { items } = await w.market.list()
    expect(items).toEqual([{ id, title: good.title, about: good.about, kind: 'art', price: 5, seller: S, at: expect.any(Number), file: { ext: 'pdf', size: 2000 } }])
    expect(JSON.stringify(items)).not.toContain('files/')
    expect((await w.market.cover(id)).type).toBe('image/jpeg')
  })
  it('waits for approval when review is on', async () => {
    const w = world({ review: true }), { id, status } = await w.list(seller)
    expect(status).toBe('waiting')
    expect((await w.market.list()).items).toEqual([])
    await expect(w.market.cover(id)).rejects.toThrow('gone')
    await expect(w.quote(id, B)).rejects.toThrow('gone')
    const desk = await w.market.run({ do: 'desk', ...w.prove(w.boss, jobs.desk()) }), who = { wallet: w.boss.publicKey.toBase58(), pass: desk.pass }
    expect(desk.items[0]).toMatchObject({ id, status: 'waiting', name: 'reef.pdf' })
    await w.market.run({ do: 'decide', id, move: 'approve', ...who })
    expect((await w.market.list()).items).toHaveLength(1)
  })
  it('needs the seller’s own coins', async () => {
    const w = world(), no = (holding: string) => expect(w.start(seller, good, { holding })).rejects.toThrow('Hold at least $5 of JELLYPAY')
    await no(w.hold(seller, 4)); await no(w.hold(other, 100)); await no(w.hold(seller, 100, 'jelly')); await no('nope'); await no(Keypair.generate().publicKey.toBase58())
  })
  it('needs the seller’s signature on this exact listing, made just now', async () => {
    const w = world()
    await expect(w.start(seller, good, w.prove(seller, jobs.list({ ...good, price: 6 })))).rejects.toThrow('signature')
    await expect(w.start(seller, good, { wallet: B })).rejects.toThrow('signature')
    await expect(w.start(seller, good, { proof: 'AAAA' })).rejects.toThrow('signature')
    await expect(w.start(seller, good, w.prove(seller, jobs.list(good), 1_800_000_000_000 - 16 * 60_000))).rejects.toThrow('too long')
    await expect(w.start(seller, good, { at: undefined })).rejects.toThrow('too long')
  })
  it('refuses a picture that isn’t one', async () => {
    const w = world()
    for (const cover of [undefined, '', 'PHN2Zz4=', Buffer.from('<svg onload=alert(1)>').toString('base64'), Buffer.concat([Buffer.from('ffd8ff', 'hex'), Buffer.alloc(400_000)]).toString('base64')]) await expect(w.start(seller, good, { cover })).rejects.toThrow('picture')
  })
  it('throws away a file that isn’t what it says', async () => {
    const w = world(), exe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(1998)])
    await expect(w.list(seller, good, exe)).rejects.toThrow('doesn’t match')
    await expect(w.list(seller, good, pdf(1999))).rejects.toThrow('doesn’t match')
    expect(w.blobs.size).toBe(0)
    expect(w.saved().items).toEqual([])
  })
  it('can’t be finished by someone else or without the file', async () => {
    const w = world(), r = await w.start(seller)
    await expect(w.market.run({ do: 'publish', id: r.id, ticket: 'x' })).rejects.toThrow('isn’t your')
    await expect(w.market.run({ do: 'publish', id: r.id, ticket: r.ticket })).rejects.toThrow('didn’t arrive')
  })
  it('stops at three a day', async () => {
    const w = world()
    for (let i = 0; i < 3; i++) await w.list(seller)
    await expect(w.start(seller)).rejects.toThrow('3 files a day')
    w.later(86_400_001)
    await w.list(seller)
  })
  it('clears out listings that were never finished', async () => {
    const w = world(); await w.start(seller); expect(w.blobs.size).toBe(1)
    w.later(61 * 60_000); await w.list(other)
    expect(w.saved().items).toHaveLength(1); expect([...w.blobs.keys()].filter((k) => k.startsWith('covers/'))).toHaveLength(1)
  })
  it('stops for the day before the free limit, then carries on tomorrow', async () => {
    const w = world()
    let full = 0
    for (let i = 0; i < 310; i++) await w.list(Keypair.generate()).catch((e) => { expect((e as Error).message).toContain('full'); full++ })
    expect(full).toBe(10)
    expect(w.count.files).toBe(300) // The files themselves go straight from the browser to storage: 300 more, out of 1,000.
    w.later(86_400_000); await w.list(seller)
  })
  it('stops before the list gets too big to save', async () => {
    const w = world(); await w.list(seller)
    w.refill({ ...w.saved(), blocked: ['x'.repeat(1_400_000)] }); await w.list(other)
    w.refill({ ...w.saved(), blocked: ['x'.repeat(1_500_000)] }); await expect(w.list(buyer)).rejects.toThrow('full')
  })
  it('keeps both when two people list at once', async () => {
    const w = world(); await Promise.all([w.list(seller), w.list(other), w.list(buyer)])
    expect((await w.market.list()).items).toHaveLength(3)
    w.clash(2); await w.list(Keypair.generate()); expect((await w.market.list()).items).toHaveLength(4)
  })
})

describe('buying', () => {
  const shop = async () => { const w = world(), { id } = await w.list(seller); return { w, id } }
  const claim = (w: any, id: string, q: any, signature?: string) => w.market.run({ do: 'open', id, key: q.key, claim: q.claim, signature })
  const asWallet = (w: any, id: string, k: Keypair) => w.market.run({ do: 'open', id, ...w.prove(k, jobs.open(id)) })

  it.each(['jellypay', 'jelly', 'jellyt'])('opens the file once %s lands', async (coin) => {
    const { w, id } = await shop(), q = await w.quote(id, B, coin)
    expect(q.to).toBe(S)
    expect((Number(q.units) / 1e6) * PRICE[COINS[coin][0]]).toBeCloseTo(5, 4)
    expect(await claim(w, id, q)).toEqual({ wait: true })
    const sig = w.settle(q, B)
    expect(await claim(w, id, q, sig)).toMatchObject({ url: expect.stringMatching(/^get:files\/.*\/reef\.pdf$/), name: 'reef.pdf' })
    expect(await claim(w, id, q)).toHaveProperty('url')
  })
  it.each(['sol', 'usdc', 'toString', undefined])('won’t take %s', async (coin) => { const { w, id } = await shop(); await expect(w.market.run({ do: 'quote', id, buyer: B, coin })).rejects.toThrow('Pay with JELLYPAY') })
  it('opens for the paying wallet on another device, months later, at the price back then', async () => {
    const { w, id } = await shop(), q = await w.quote(id, B); w.settle(q, B)
    w.later(200 * 86_400_000)
    const before = PRICE[COINS.jelly[0]]; PRICE[COINS.jelly[0]] = before / 50
    expect(await asWallet(w, id, buyer)).toHaveProperty('url')
    expect(await w.quote(id, B, 'jelly', true)).toEqual({ bought: true })
    PRICE[COINS.jelly[0]] = before
    await expect(asWallet(w, id, other)).rejects.toThrow('hasn’t paid')
    expect(await asWallet(w, id, seller)).toHaveProperty('url')
  })
  it('stays shut for a payment that isn’t right', async () => {
    const { w, id } = await shop(), { id: id2 } = await w.list(other, { ...good, title: 'Another', price: 1 }), q = await w.quote(id, B), n = BigInt(q.units), O = other.publicKey.toBase58()
    const tries: [string, () => string][] = [
      ['one unit short', () => w.settle(q, B, { units: n - 1n })], ['a different coin', () => w.settle(q, B, { coin: 'jellypay' })], ['a coin with no value', () => w.settle(q, B, { coin: Keypair.generate().publicKey.toBase58() })],
      ['paid to someone else', () => w.settle(q, B, { to: O })], ['sent by someone else', () => w.settle(q, O)], ['failed on Solana', () => w.settle(q, B, { err: {} })], ['paid long after the quote', () => w.settle(q, B, { late: 700 })],
      ['without its key', () => w.settle(q, B, { keys: [q.receipt] })], ['a made-up key', () => w.settle(q, B, { keys: [q.receipt, Keypair.generate().publicKey.toBase58()] })],
    ]
    for (const [why, send] of tries) {
      const sig = send()
      expect(await claim(w, id, q, sig), why).toEqual({ wait: true })
      await expect(asWallet(w, id, buyer), why).rejects.toThrow('hasn’t paid')
    }
    const cheap = await w.quote(id2, B), sig = w.settle(cheap, B)
    expect(await claim(w, id2, cheap, sig)).toHaveProperty('url')
    await expect(claim(w, id, cheap, sig)).resolves.toEqual({ wait: true })
  })
  it('won’t open for someone who only saw the payment on Solana', async () => {
    const { w, id } = await shop(), q = await w.quote(id, B), signature = w.settle(q, B), theirs = await w.quote(id, B)
    await expect(claim(w, id, { key: q.key, claim: 'x' }, signature)).rejects.toThrow('isn’t your receipt')
    await expect(claim(w, id, { key: q.key, claim: theirs.claim }, signature)).rejects.toThrow('isn’t your receipt')
    // Asking for a quote in the buyer's name gives a claim to a different key, so it doesn't open theirs.
    expect(await claim(w, id, theirs, signature)).toEqual({ wait: true })
  })
  it('won’t sell to the seller', async () => { const { w, id } = await shop(); await expect(w.quote(id, S)).rejects.toThrow('own listing') })
  it('fits everything on a real transfer', async () => {
    const { w, id } = await shop(), q = await w.quote(id, B)
    const t = buildInstructions({ from: buyer.publicKey, to: seller.publicKey, token: getToken('jelly'), units: BigInt(q.units), receipt: new PublicKey(q.receipt), reference: new PublicKey(q.key) }).at(-1)!
    expect(t.keys.slice(-3).map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable])).toEqual([PAY_TAG, q.receipt, q.key].map((k) => [k, false, false]))
  })
})

describe('taking things down', () => {
  it('lets a seller hide a listing, and still opens it for buyers', async () => {
    const w = world(), { id } = await w.list(seller), q = await w.quote(id, B); w.settle(q, B)
    await expect(w.market.run({ do: 'hide', id, ...w.prove(other, jobs.hide(id)) })).rejects.toThrow('isn’t your')
    await w.market.run({ do: 'hide', id, ...w.prove(seller, jobs.hide(id)) })
    expect((await w.market.list()).items).toEqual([])
    await expect(w.quote(id, B)).rejects.toThrow('gone')
    expect(await w.market.run({ do: 'open', id, key: q.key, claim: q.claim })).toHaveProperty('url')
    expect((await w.market.mine(S)).items).toMatchObject([{ id, status: 'hidden' }])
  })
  it('takes one report per wallet, from holders', async () => {
    const w = world(), { id } = await w.list(seller), say = (k: Keypair, o: object = {}) => w.market.run({ do: 'report', id, why: 'stolen', holding: w.hold(k, 2, 'jellyt'), ...w.prove(k, jobs.report(id, 'stolen')), ...o })
    await say(buyer)
    await expect(say(buyer)).rejects.toThrow('already')
    await expect(say(other, { holding: w.hold(other, 0.5) })).rejects.toThrow('$1 of any')
    await expect(say(other, { why: 'constructor' })).rejects.toThrow('reason')
    const desk = await w.market.run({ do: 'desk', ...w.prove(w.boss, jobs.desk()) })
    expect(desk.items[0].reports).toMatchObject([{ why: 'stolen', by: B }])
  })
  it('only opens the desk for the owner', async () => {
    const w = world(), { id } = await w.list(seller), me = w.boss.publicKey.toBase58()
    await expect(w.market.run({ do: 'desk', ...w.prove(seller, jobs.desk()) })).rejects.toThrow('doesn’t run')
    const { pass } = await w.market.run({ do: 'desk', ...w.prove(w.boss, jobs.desk()) })
    for (const bad of [{ wallet: S, pass }, { wallet: me, pass: 'x' }, { wallet: me }, { wallet: me, pass: `9${pass}` }, {}]) await expect(w.market.run({ do: 'decide', id, move: 'remove', ...bad })).rejects.toThrow('Sign in')
    w.later(61 * 60_000)
    await expect(w.market.run({ do: 'decide', id, move: 'remove', wallet: me, pass })).rejects.toThrow('Sign in')
    expect((await w.market.list()).items).toHaveLength(1)
  })
  it('removes a listing and its files, or everything from one seller', async () => {
    const w = world(), a = await w.list(seller), b = await w.list(seller), c = await w.list(other), q = await w.quote(a.id, B); w.settle(q, B)
    const { pass } = await w.market.run({ do: 'desk', ...w.prove(w.boss, jobs.desk()) }), who = { wallet: w.boss.publicKey.toBase58(), pass }
    await w.market.run({ do: 'decide', id: a.id, move: 'block', ...who })
    expect((await w.market.list()).items.map((i: any) => i.id)).toEqual([c.id])
    expect(w.blobs.size).toBe(2)
    await expect(w.market.run({ do: 'open', id: a.id, key: q.key, claim: q.claim })).rejects.toThrow('took this file down')
    await expect(w.start(seller)).rejects.toThrow('can’t sell here')
    await expect(w.market.run({ do: 'decide', id: b.id, move: 'approve', ...who })).rejects.toThrow('already gone')
  })
  it('ignores anything it doesn’t know', async () => { const w = world(); for (const b of [null, 'x', {}, { do: 'constructor' }, { do: '__proto__' }]) await expect(w.market.run(b)).rejects.toThrow('Not something') })
})
