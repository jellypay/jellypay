// The Jelly Market. Holders list files, buyers pay the seller directly, and a file opens once Solana shows it was paid for.
// JellyPay never holds the money. There is no list of buyers either: the payment itself is the receipt, and it is read from the chain each time.
import { createHash, createHmac, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto'
import { COVER_MAX, extOf, HOLD_TO_REPORT, HOLD_TO_SELL, jobs, matches, proofText, readItem, REASONS } from '../../src/lib/market-rules.js'

/** Mint and decimals. Keep in step with src/lib/tokens.ts; market.test.ts checks. */
export const COINS = {
  jellypay: ['FTd7eGndbcfKzSdqMZNjmv7waeoLQHr7evQm7LXMpump', 6],
  jelly: ['FeR8VBqNRSUD5NtXAj2n3j1dAHkZHfyDktKuLXD4pump', 6],
  jellyt: ['FYgaJcuqXyL7RWdpgUHcxc2Lx74hDUyhuvEAAMv8pump', 6],
}
/** New listings wait for a person to look at them. Set to false to let them go straight up. */
export const REVIEW = true

const MINUTE = 60_000, DAY = 86_400_000
const PER_WALLET_A_DAY = 3, PER_WALLET = 20, REPORTS_A_DAY = 15
// Free storage takes 1 GB in all, 1,000 files a day and a 2 MB list. New listings stop well before each, so nothing else is held up.
const SPACE = 900 * 1024 * 1024, LISTINGS_A_DAY = 300, LIST_MAX = 1_500_000
const DRAFT_LIFE = 60 * MINUTE, QUOTE_LIFE = 600, DESK_LIFE = 60 * MINUTE

export class Refuse extends Error { constructor(status, message, more) { super(message); this.status = status; this.more = more } }

const ABC = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
export function to58(bytes) {
  let n = BigInt('0x' + (Buffer.from(bytes).toString('hex') || '0')), s = ''
  while (n) { s = ABC[Number(n % 58n)] + s; n /= 58n }
  for (const b of bytes) { if (b) break; s = '1' + s }
  return s
}
/** 32 bytes from an address, or null. */
export function from58(s) {
  if (typeof s !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)) return null
  let n = 0n
  for (const c of s) n = n * 58n + BigInt(ABC.indexOf(c))
  const hex = n.toString(16)
  if (hex.length > 64) return null
  const out = Buffer.from(hex.padStart(64, '0'), 'hex')
  return to58(out) === s ? out : null
}

const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y) }
const SPKI = Buffer.from('302a300506032b6570032100', 'hex')
export function signed(text, wallet, proof) {
  const raw = from58(wallet)
  if (!raw || typeof proof !== 'string' || proof.length > 100) return false
  try { return verify(null, Buffer.from(text), createPublicKey({ key: Buffer.concat([SPKI, raw]), format: 'der', type: 'spki' }), Buffer.from(proof, 'base64')) } catch { return false }
}

const EMPTY = () => ({ items: [], reports: [], blocked: [], day: '', listed: 0 })
const publicItem = (i) => ({ id: i.id, title: i.title, about: i.about, kind: i.kind, price: i.price, seller: i.seller, at: i.at, file: { ext: extOf(i.file.name), size: i.file.size } })

export function createMarket({ store, rpc, prices, secret, owners = [], now = Date.now, review = REVIEW }) {
  const mac = (text) => createHmac('sha256', secret).update(text).digest()

  // ---- Payment keys
  // Every quote gets its own key, which travels with the payment. It holds the time and a code only this server can make for
  // that listing, buyer, coin and exact amount. So the payment proves its own price, however long ago it was made.
  const keyCode = (head, id, buyer, coin, units) => mac(`pay|${head.toString('hex')}|${id}|${buyer}|${coin}|${units}`).subarray(0, 22)
  const makeKey = (id, buyer, coin, units) => {
    const head = Buffer.concat([Buffer.alloc(5), randomBytes(5)])
    head.writeUIntBE(Math.floor(now() / 1000), 0, 5)
    return to58(Buffer.concat([head, keyCode(head, id, buyer, coin, units)]))
  }
  const readKey = (key, id, buyer, coin, units) => {
    const raw = from58(key), head = raw?.subarray(0, 10)
    return raw && timingSafeEqual(raw.subarray(10), keyCode(head, id, buyer, coin, units)) ? head.readUIntBE(0, 5) : null
  }
  /** The same for one wallet and one listing every time, so a payment can be found again from any device. */
  const receiptKey = (id, buyer) => to58(createHash('sha256').update(`jellypay-market|${id}|${buyer}`).digest())

  /** What this transaction bought, if anything. Goes by what the seller's balance gained, not by any label. */
  function readSale(tx, item) {
    if (!tx?.meta || tx.meta.err || !tx.blockTime) return null
    const keys = tx.transaction.message.accountKeys, buyer = keys[0]?.pubkey
    if (!buyer || buyer === item.seller) return null
    for (const [coin, [mint]] of Object.entries(COINS)) {
      const sum = (list) => (list ?? []).filter((b) => b.mint === mint && b.owner === item.seller).reduce((n, b) => n + BigInt(b.uiTokenAmount.amount), 0n)
      const units = sum(tx.meta.postTokenBalances) - sum(tx.meta.preTokenBalances)
      if (units <= 0n) continue
      for (const { pubkey } of keys) {
        const at = readKey(pubkey, item.id, buyer, coin, units)
        if (at !== null && tx.blockTime >= at - 120 && tx.blockTime <= at + QUOTE_LIFE) return { buyer, coin, units, key: pubkey }
      }
    }
    return null
  }
  const transaction = (sig) => rpc('getTransaction', [sig, { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 255 }])
  const payments = async (key) => (await rpc('getSignaturesForAddress', [key, { limit: 20, commitment: 'confirmed' }])).filter((s) => !s.err).map((s) => s.signature)
  async function findSale(item, sigs, fits) {
    for (const sig of sigs) {
      const sale = readSale(await transaction(sig), item)
      if (sale && fits(sale)) return sale
    }
    return null
  }

  // ---- The list
  let seen = null
  const read = async () => {
    if (!seen || now() - seen.at > 15_000) seen = { at: now(), data: (await store.read())?.data ?? EMPTY() }
    return seen.data
  }
  /** Changes the list. If someone else changed it first, starts again from theirs. */
  async function change(edit) {
    for (let i = 0; i < 6; i++) {
      const got = await store.read(true), data = got?.data ?? EMPTY(), day = new Date(now()).toISOString().slice(0, 10)
      if (data.day !== day) Object.assign(data, { day, listed: 0 })
      const old = data.items.filter((x) => x.status === 'draft' && now() - x.at > DRAFT_LIFE)
      data.items = data.items.filter((x) => !old.includes(x))
      const out = edit(data)
      if (await store.write(data, got?.etag)) {
        seen = { at: now(), data }
        if (old.length) await store.remove(old.flatMap(files)).catch(() => {})
        return out
      }
      await new Promise((r) => setTimeout(r, 40 + Math.random() * 160 * (i + 1)))
    }
    throw new Refuse(503, 'The market is busy. Try again in a moment.')
  }
  const files = (i) => [`covers/${i.id}`, i.path]
  const find = (data, id) => data.items.find((i) => i.id === id)
  const live = async (id) => {
    const item = find(await read(), id)
    if (item?.status !== 'live') throw new Refuse(404, 'This listing is gone.')
    return item
  }

  // ---- Who is asking
  function prove(job, { wallet, at, proof }) {
    if (!from58(wallet)) throw new Refuse(400, 'Connect a wallet first.')
    if (!(Math.abs(now() - at) < 15 * MINUTE)) throw new Refuse(401, 'That took too long, or your clock is wrong. Try again.')
    if (!signed(proofText(job, wallet, at), wallet, proof)) throw new Refuse(401, 'Your wallet’s signature didn’t match. Try again.')
    return wallet
  }
  /** `holding` is the token account the page says to look at. What is in it, and whose it is, comes from Solana. */
  async function holds(wallet, holding, coins, dollars) {
    if (from58(holding)) {
      const info = (await rpc('getAccountInfo', [holding, { encoding: 'jsonParsed', commitment: 'confirmed' }]))?.value?.data?.parsed?.info
      const coin = coins.find((c) => COINS[c][0] === info?.mint)
      // Prices wobble between the page and here, so allow a little under.
      if (coin && info.owner === wallet && (Number(info.tokenAmount.amount) / 10 ** COINS[coin][1]) * ((await prices())[COINS[coin][0]] ?? 0) >= dollars * 0.95) return true
    }
    return false
  }
  const deskPass = (wallet, until) => `${until}.${mac(`desk|${wallet}|${until}`).toString('hex')}`
  function boss({ wallet, pass }) {
    const until = Number(String(pass).split('.')[0])
    if (!owners.includes(wallet) || !(until > now()) || !same(pass, deskPass(wallet, until))) throw new Refuse(403, 'Sign in to the desk again.')
  }

  // ---- Jobs
  const act = {
    /** Works out the exact amount, and hands out the key that ties a payment to it. */
    async quote({ id, buyer, coin, check }) {
      const item = await live(id)
      if (!from58(buyer)) throw new Refuse(400, 'Connect a wallet first.')
      if (!Object.hasOwn(COINS, coin)) throw new Refuse(400, 'Pay with JELLYPAY, JELLYJELLY or JELLYT.')
      if (buyer === item.seller) throw new Refuse(409, 'This is your own listing.')
      const receipt = receiptKey(id, buyer)
      if (check && (await findSale(item, await payments(receipt), (s) => s.buyer === buyer))) return { bought: true }
      const [mint, decimals] = COINS[coin], price = (await prices())[mint]
      if (!(price > 0)) throw new Refuse(503, 'No live price for that coin right now.')
      const units = String(Math.ceil((item.price / price) * 10 ** decimals)), key = makeKey(id, buyer, coin, units)
      return { to: item.seller, coin, units, key, receipt, claim: mac(`claim|${key}`).toString('hex') }
    },

    /** Opens a paid file. Either with the claim this browser got with its quote, or by proving which wallet paid. */
    async open({ id, key, claim, signature, ...who }) {
      const item = find(await read(), id)
      if (item?.status === 'removed') throw new Refuse(410, 'JellyPay took this file down, so it can’t be opened.')
      if (!item || !['live', 'hidden'].includes(item.status)) throw new Refuse(404, 'This listing is gone.')
      if (key !== undefined) {
        if (!same(claim, mac(`claim|${key}`).toString('hex'))) throw new Refuse(403, 'That isn’t your receipt.')
        const sigs = typeof signature === 'string' && /^\w{64,90}$/.test(signature) ? [signature] : await payments(key)
        if (!(await findSale(item, sigs, (s) => s.key === key))) return { wait: true }
      } else {
        const wallet = prove(jobs.open(id), who)
        if (wallet !== item.seller && !(await findSale(item, await payments(receiptKey(id, wallet)), (s) => s.buyer === wallet)))
          throw new Refuse(402, 'This wallet hasn’t paid for this file. If you just paid, wait a few seconds and try again.')
      }
      return { url: await store.link(item.path), name: item.file.name }
    },

    /** Step one of listing: checks everything, saves the picture and gives back a one-time place to send the file. */
    async list({ item: raw, cover, holding, ...who }) {
      const { item, error, field } = readItem(raw)
      if (error) throw new Refuse(400, error, { field })
      const pic = Buffer.from(typeof cover === 'string' && cover.length < COVER_MAX * 1.4 ? cover : '', 'base64')
      const type = ['jpg', 'webp'].find((t) => matches(t, pic))
      if (!type || pic.length > COVER_MAX) throw new Refuse(400, 'That picture didn’t work. Try a different one.', { field: 'cover' })
      const seller = prove(jobs.list(item), who)
      if (!(await holds(seller, holding, ['jellypay'], HOLD_TO_SELL))) throw new Refuse(403, `Hold at least $${HOLD_TO_SELL} of JELLYPAY to sell here.`)
      const id = to58(randomBytes(8)), path = `files/${id}-${randomBytes(12).toString('hex')}/${item.file.name}`
      await change((d) => {
        if (d.blocked.includes(seller)) throw new Refuse(403, 'This wallet can’t sell here.')
        const mine = d.items.filter((i) => i.seller === seller && i.status !== 'removed')
        if (mine.filter((i) => now() - (i.made ?? i.at) < DAY).length >= PER_WALLET_A_DAY) throw new Refuse(429, `You can list ${PER_WALLET_A_DAY} files a day. Come back tomorrow.`)
        if (mine.length >= PER_WALLET) throw new Refuse(429, `You can have ${PER_WALLET} files listed at once.`)
        const used = d.items.reduce((n, i) => n + (i.status === 'removed' ? 0 : i.file.size + COVER_MAX), 0)
        if (d.listed >= LISTINGS_A_DAY || used + item.file.size > SPACE || Buffer.byteLength(JSON.stringify(d)) > LIST_MAX) throw new Refuse(503, 'The market is full right now. Try again soon.')
        d.items.push({ id, ...item, seller, status: 'draft', at: now(), made: now(), path, pic: type })
        d.listed++
      })
      await store.put(`covers/${id}`, pic, type)
      return { id, upload: await store.upload(path, item.file.size), ticket: mac(`draft|${id}`).toString('hex') }
    },

    /** Step two: looks at the file that arrived, and puts the listing up. */
    async publish({ id, ticket }) {
      if (!same(ticket, mac(`draft|${id}`).toString('hex'))) throw new Refuse(403, 'That isn’t your listing.')
      const item = find((await store.read(true))?.data ?? EMPTY(), id)
      if (!item) throw new Refuse(410, 'This took too long. Start again.')
      if (item.status !== 'draft') return { id, status: item.status }
      const got = await store.peek(item.path)
      if (!got) throw new Refuse(409, 'The file didn’t arrive. Try again.')
      if (got.size !== item.file.size || !matches(extOf(item.file.name), got.head)) {
        await change((d) => { d.items = d.items.filter((i) => i.id !== id) })
        await store.remove(files(item)).catch(() => {})
        throw new Refuse(400, 'What’s inside that file doesn’t match its name. Save it again and retry.', { field: 'file' })
      }
      const status = review ? 'waiting' : 'live'
      await change((d) => { const i = find(d, id); if (i?.status === 'draft') Object.assign(i, { status, at: now() }) })
      return { id, status }
    },

    /** A seller takes their own listing down. Anyone who already paid can still open the file. */
    async hide({ id, ...who }) {
      const wallet = prove(jobs.hide(id), who)
      const gone = await change((d) => {
        const i = find(d, id)
        if (!i || i.seller !== wallet) throw new Refuse(404, 'That isn’t your listing.')
        if (i.status === 'live') { i.status = 'hidden'; return null }
        if (i.status === 'waiting') { d.items = d.items.filter((x) => x !== i); return i }
        return null
      })
      if (gone) await store.remove(files(gone)).catch(() => {})
      return { ok: true }
    },

    async report({ id, why, holding, ...who }) {
      if (!Object.hasOwn(REASONS, why)) throw new Refuse(400, 'Pick a reason.')
      await live(id)
      const wallet = prove(jobs.report(id, why), who)
      if (!(await holds(wallet, holding, Object.keys(COINS), HOLD_TO_REPORT))) throw new Refuse(403, `Reports need a wallet holding $${HOLD_TO_REPORT} of any jelly coin. You can also message us on X.`)
      await change((d) => {
        if (d.reports.some((r) => r.id === id && r.by === wallet)) throw new Refuse(409, 'You already reported this one.')
        if (d.reports.filter((r) => now() - r.at < DAY).length >= REPORTS_A_DAY) throw new Refuse(429, 'We have a lot of reports right now. Message us on X instead.')
        d.reports.push({ id, by: wallet, why, at: now() })
      })
      return { ok: true }
    },

    // ---- The desk, for the wallets in MARKET_OWNER only
    async desk({ pass, ...who }) {
      if (pass === undefined) {
        prove(jobs.desk(), who)
        if (!owners.includes(who.wallet)) throw new Refuse(403, 'This wallet doesn’t run the market.')
        pass = deskPass(who.wallet, now() + DESK_LIFE)
      } else boss({ wallet: who.wallet, pass })
      const d = (await store.read(true))?.data ?? EMPTY()
      const items = await Promise.all(d.items.filter((i) => ['waiting', 'live', 'hidden'].includes(i.status)).map(async (i) => ({
        ...publicItem(i), status: i.status, name: i.file.name, cover: await store.link(`covers/${i.id}`), url: await store.link(i.path),
        reports: d.reports.filter((r) => r.id === i.id).map((r) => ({ why: r.why, by: r.by, at: r.at })),
      })))
      return { pass, items, blocked: d.blocked, used: d.items.reduce((n, i) => n + (i.status === 'removed' ? 0 : i.file.size), 0) }
    },
    async decide({ id, move, wallet, pass }) {
      boss({ wallet, pass })
      if (!['approve', 'remove', 'block', 'keep'].includes(move)) throw new Refuse(400, 'Unknown move.')
      const gone = await change((d) => {
        const i = find(d, id)
        if (!i || i.status === 'removed') throw new Refuse(404, 'That listing is already gone.')
        d.reports = d.reports.filter((r) => r.id !== id)
        if (move === 'keep') return []
        if (move === 'approve') { if (i.status === 'waiting') Object.assign(i, { status: 'live', at: now() }); return [] }
        const out = move === 'block' ? d.items.filter((x) => x.seller === i.seller && x.status !== 'removed') : [i]
        if (move === 'block' && !d.blocked.includes(i.seller)) d.blocked.push(i.seller)
        const paths = out.flatMap(files)
        // What stays is enough to tell a buyer why their file no longer opens.
        for (const x of out) { x.status = 'removed'; x.at = now(); x.about = ''; delete x.path; delete x.pic }
        return paths
      })
      if (gone.length) await store.remove(gone)
      return { ok: true }
    },
  }

  return {
    async list() { return { items: (await read()).items.filter((i) => i.status === 'live').sort((a, b) => b.at - a.at).map(publicItem) } },
    /** Where a seller's own listings are up to. */
    async mine(seller) { return { items: (await read()).items.filter((i) => i.seller === seller && ['live', 'waiting', 'hidden', 'removed'].includes(i.status)).sort((a, b) => b.at - a.at).map((i) => ({ id: i.id, title: i.title, price: i.price, status: i.status })) } },
    async cover(id) { const i = await live(id), body = await store.get(`covers/${id}`); if (!body) throw new Refuse(404, 'No picture.'); return { body, type: i.pic === 'webp' ? 'image/webp' : 'image/jpeg' } },
    async run(body) {
      if (!body || typeof body !== 'object' || !Object.hasOwn(act, body.do)) throw new Refuse(400, 'Not something the market does.')
      return act[body.do](body)
    },
  }
}
