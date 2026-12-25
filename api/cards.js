// Gift cards for real shops, bought from Bitrefill's guest checkout.
// The buyer's wallet pays Bitrefill directly. This only places the order and reads it back.
import { decode } from '@toon-format/toon'

const STORE = 'https://api.bitrefill.com'
const APP = 'https://jellypay.fun/bitrefill-client.json' // Names JellyPay to the store. See public/.
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
/** The cards on sale and the smallest and largest value of each. Keep in step with src/lib/cards.ts. */
export const CARDS = { 'taco-bell-usa': [15, 500], 'uber-eats-usa': [15, 500], 'starbucks-usa': [5, 500] }
// The store sees this server's country and not the visitor's, so places it can't sell to are stopped here.
const BLOCKED = new Set(['CU', 'IR', 'KP'])

class StoreError extends Error {}

let pass = null // A guest pass is shared by everyone this server talks for. It says nothing about the buyer.
function guestPass() {
  if (pass && pass.until > Date.now()) return pass.token
  const token = fetch(`${STORE}/oauth/mcp/token`, {
    method: 'POST', signal: AbortSignal.timeout(10_000),
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: APP, scope: 'mcp', resource: `${STORE}/mcp` }),
  }).then(async (r) => {
    if (!r.ok) throw new StoreError(r.status === 429 ? 'busy' : 'down')
    return (await r.json()).access_token
  })
  const mine = (pass = { token, until: Date.now() + 5 * 3600_000 })
  token.catch(() => { if (pass === mine) pass = null })
  return token
}

async function ask(name, args, again = true) {
  const r = await fetch(`${STORE}/mcp`, {
    method: 'POST', signal: AbortSignal.timeout(20_000),
    headers: { authorization: `Bearer ${await guestPass()}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  if (r.status === 401 && again) { pass = null; return ask(name, args, false) }
  if (!r.ok) throw new StoreError(r.status === 429 ? 'busy' : 'down')
  let body = await r.text()
  if (r.headers.get('content-type')?.includes('event-stream')) body = body.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5)).join('')
  const { result } = JSON.parse(body)
  const text = (result?.content ?? []).map((c) => c.text ?? '').join('')
  if (!result || result.isError) {
    let e = {}
    try { e = JSON.parse(text) } catch { /* Not an error we know. */ }
    throw new StoreError(e.details?.status ?? (e.code === 'SERVICE_UNAVAILABLE' ? 'busy' : e.code ?? 'down'))
  }
  return text
}

async function order({ card, value, email }) {
  const { response: o } = JSON.parse(await ask('buy-products', {
    cart_items: [{ product_id: card, package_value: String(value) }], payment_method: 'usdc_solana', email, return_payment_link: false,
  }))
  const p = o.payment_info, units = p.altBasePrice, face = value * 1e6
  // The wallet will be asked to send exactly this, so anything odd stops here.
  if (p.contractAddress !== USDC || !Number.isSafeInteger(units) || units < face * 0.8 || units > face * 1.1) throw new StoreError('odd price')
  return { id: o.invoice_id, secret: o.invoice_access_token, to: p.address, units: String(units), expires: Date.now() + (o.expiration_minutes - 10) * 60_000 }
}

const https = (u, host) => {
  try { const x = new URL(u); return x.protocol === 'https:' && (!host || x.host === host) ? x.href : undefined } catch { return undefined }
}
const text = (v) => (v === undefined || v === null || v === '' ? undefined : String(v))

/** The store's many states, boiled down to what a buyer needs to know. */
export function read(d) {
  const o = d.orders?.[0] ?? {}, r = o.redemption_info ?? {}, stuck = ['all_error', 'partial_delivery'].includes(d.orders_delivery_status) && o.status !== 'processing'
  const page = https(o.access_link, 'www.bitrefill.com') ?? https(d.checkout_url, 'www.bitrefill.com')
  const state = o.refunded === true || o.status === 'refunded' ? 'refunded'
    : o.status === 'delivered' ? 'ready'
    : d.invoice_status === 'blocked' ? 'review'
    : stuck && o.will_retry ? 'retrying'
    : stuck || ['denied', 'payment_error'].includes(d.invoice_status) ? 'problem'
    : d.invoice_status === 'unpaid' ? 'unpaid' : 'working'
  return { state, page: state === 'problem' || state === 'retrying' ? https(d.checkout_url, 'www.bitrefill.com') ?? page : page, ...(state === 'ready' && { code: text(r.code ?? r.barcode_value), pin: text(r.pin), link: https(r.link) }) }
}

const seen = new Map()
function tooMany(ip) {
  const now = Date.now()
  if (seen.size > 5000) seen.clear()
  const v = seen.get(ip) ?? { left: 6, at: now }
  v.left = Math.min(6, v.left + (now - v.at) / 30_000) - 1
  v.at = now
  seen.set(ip, v)
  if (v.left >= 0) return false
  v.left = 0
  return true
}

const EMAIL = /^[^\s@]{1,64}@[^\s@.]+(\.[^\s@.]+)+$/, ID = /^[0-9a-f-]{36}$/i, SECRET = /^[\w.~-]{10,300}$/

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  const fail = (status, error) => res.status(status).json({ error })
  if (req.method !== 'POST') return fail(405, 'POST only')
  let from, b
  try { from = new URL(req.headers.origin).host } catch { /* No usable origin. */ }
  if (!from || from !== req.headers.host) return fail(403, 'Only for JellyPay pages')
  try { b = req.body } catch { /* Not JSON. */ }
  if (!b || typeof b !== 'object') return fail(400, 'bad request')
  try {
    if (b.do === 'read') {
      if (!ID.test(b.id) || !SECRET.test(b.secret)) return fail(400, 'bad request')
      return res.status(200).json(read(decode(await ask('get-invoice-by-id', { invoice_id: b.id, invoice_access_token: b.secret }))))
    }
    const [min, max] = Object.hasOwn(CARDS, b.card) ? CARDS[b.card] : [1, 0], value = Number(b.value)
    if (b.do !== 'order' || !(value >= min && value <= max) || Math.abs(value * 100 - Math.round(value * 100)) > 1e-6) return fail(400, 'bad request')
    if (typeof b.email !== 'string' || b.email.length > 200 || !EMAIL.test(b.email)) return fail(400, 'email')
    if (b.agreed !== true) return fail(400, 'terms')
    if (BLOCKED.has(req.headers['x-vercel-ip-country'])) return fail(403, 'country')
    if (tooMany(req.headers['x-real-ip'] ?? 'unknown')) return fail(429, 'busy')
    return res.status(200).json(await order({ card: b.card, value, email: b.email }))
  } catch (e) {
    // Never log the request: the order's secret can open the card.
    const why = e instanceof StoreError ? e.message : 'down'
    console.error('gift cards', b.do, why, e instanceof StoreError ? '' : e.name)
    return fail(why === 'busy' ? 429 : 502, why)
  }
}
