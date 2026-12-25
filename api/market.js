// The Jelly Market's address. What it does is in _market/market.js.
// Needs the storage in files-worker/ (FILES_URL and FILES_SECRET), MARKET_SECRET (any long random text, never changed: old receipts depend on it)
// and MARKET_OWNER (the wallet addresses allowed to approve and remove listings, separated by commas).
import { filesStore } from './_market/files-store.js'
import { COINS, createMarket, Refuse } from './_market/market.js'
import { askSolana } from './rpc.js'

let priced = null
/** Dollar prices by mint, at most 10 seconds old. */
export function prices() {
  if (priced && Date.now() - priced.at < 10_000) return priced.got
  const mine = (priced = {
    at: Date.now(),
    got: fetch(`https://lite-api.jup.ag/price/v3?ids=${Object.values(COINS).map(([m]) => m).join(',')}`, { signal: AbortSignal.timeout(5000) })
      .then(async (r) => { if (!r.ok) throw new Refuse(503, 'No live prices right now. Try again in a moment.'); return Object.fromEntries(Object.entries(await r.json()).map(([m, p]) => [m, p?.usdPrice ?? 0])) }),
  })
  mine.got.catch(() => { if (priced === mine) priced = null })
  return mine.got
}

const visitors = new Map()
/** Per visitor. Checking on a payment happens every few seconds, so that costs less than the rest. */
function tooMany(ip, cost) {
  const at = Date.now()
  if (visitors.size > 5000) visitors.clear()
  const v = visitors.get(ip) ?? { left: 60, at }
  v.left = Math.min(60, v.left + (at - v.at) / 1000) - cost
  v.at = at
  visitors.set(ip, v)
  if (v.left >= 0) return false
  v.left = 0
  return true
}
const COST = { list: 6, report: 6, desk: 3 }

export function serve(market, { ready = () => true } = {}) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    try {
      if (!ready()) throw new Refuse(503, 'The market isn’t switched on.')
      if (req.method === 'GET') {
        const { cover, seller } = req.query
        if (cover) {
          const { body, type } = await market().cover(String(cover))
          res.setHeader('Content-Type', type)
          res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
          // Short, so a picture that gets taken down is gone within minutes.
          res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=600')
          return res.status(200).send(body)
        }
        if (seller) return res.status(200).json(await market().mine(String(seller)))
        const out = await market().list()
        res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=20, stale-while-revalidate=60')
        return res.status(200).json(out)
      }
      if (req.method !== 'POST') throw new Refuse(405, 'POST only')
      let from
      try { from = new URL(req.headers.origin).host } catch { /* No usable origin. */ }
      if (!from || from !== req.headers.host) throw new Refuse(403, 'Only for JellyPay pages')
      let body
      try { body = req.body } catch { /* Not JSON. */ }
      if (tooMany(req.headers['x-real-ip'] ?? 'unknown', COST[body?.do] ?? 1)) throw new Refuse(429, 'Too many tries. Wait a few seconds.')
      return res.status(200).json(await market().run(body))
    } catch (e) {
      if (e instanceof Refuse) return res.status(e.status).json({ error: e.message, ...e.more })
      // The message can hold a storage or connection address, so it stays out of the reply.
      console.error('market', req.method, req.body?.do ?? '', e.name, String(e.message).replace(/https?:\S+/g, '(address)').slice(0, 200))
      res.status(502).json({ error: 'The market didn’t answer. Try again in a moment.' })
    }
  }
}

let made = null
const market = () => (made ??= createMarket({
  store: filesStore({ url: process.env.FILES_URL, secret: process.env.FILES_SECRET }), rpc: askSolana, prices, secret: process.env.MARKET_SECRET,
  owners: (process.env.MARKET_OWNER ?? '').split(/[\s,]+/).filter(Boolean),
}))
export default serve(market, { ready: () => (process.env.MARKET_SECRET ?? '').length >= 32 && !!(process.env.FILES_URL && process.env.FILES_SECRET) })
