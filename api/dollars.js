// Real dollars through Laso Finance (https://docs.laso.finance): one-time cards for store orders, and cash for friends.
// Laso only answers its own website and servers, so this passes messages between it and the buyer's browser.
// The buyer's own wallet pays Laso directly. Nothing here can move money without a payment they signed.
const LASO = 'https://laso.finance'
/** Smallest and largest order, in dollars. Keep in step with src/lib/dollars.ts. */
export const LIMITS = { card: [5, 200], link: [10, 200], venmo: [5, 200], paypal: [5, 200] }
// Laso sees this server's country and not the visitor's, so the places it won't serve are stopped here.
const BLOCKED = new Set('AF AL BY CF CU CD ER ET IR IQ LB LY ML MM NI KP RU SO SS SD SY TN TR UA VE YE ZW'.split(' '))

class LasoError extends Error {}

const TOKEN = /^[\w.-]{20,4000}$/, ID = /^[\w:.-]{1,120}$/, BASE64 = /^[A-Za-z0-9+/]{20,6000}={0,2}$/, KEY = /^[0-9a-f-]{36}$/i
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/, NAME = /^[A-Za-z]{1,40}$/, PHONE = /^[2-9]\d{9}$/, EMAIL = /^[^\s@]{1,64}@[^\s@.]+(\.[^\s@.]+)+$/

async function call(path, { method = 'GET', headers = {}, body, wait = 15_000 } = {}) {
  const partner = process.env.LASO_PARTNER
  let r
  try {
    r = await fetch(LASO + path, {
      method, redirect: 'error', signal: AbortSignal.timeout(wait),
      headers: { accept: 'application/json', ...(partner && { 'X-Laso-Partner': partner }), ...(body && { 'content-type': 'application/json' }), ...headers },
      ...(body && { body: JSON.stringify(body) }),
    })
  } catch { throw new LasoError('lost') }
  return { status: r.status, headers: r.headers, data: await r.json().catch(() => null) }
}

/** What went wrong, in the few words the page knows. */
function reason({ status, data }) {
  if (status === 401) return 'signin'
  if (status === 429) return 'busy'
  if (status === 403) return data?.frozen_message || /frozen/i.test(data?.error ?? '') ? 'frozen' : 'signin'
  if (status === 422 || status === 503) return 'paused'
  return 'down'
}
async function mine(token, path, options = {}) {
  if (!TOKEN.test(token)) throw new LasoError('signin')
  const r = await call(path, { ...options, headers: { ...options.headers, authorization: `Bearer ${token}` } })
  if (r.status >= 400 || !r.data) throw new LasoError(reason(r))
  return r.data
}

/** The one address for what is being bought, so the page can never ask for anything else. Null when a detail is wrong. */
export function orderPath({ kind, cents, person }) {
  const [min, max] = Object.hasOwn(LIMITS, kind) ? LIMITS[kind] : [1, 0]
  if (!Number.isSafeInteger(cents) || cents < min * 100 || cents > max * 100) return null
  const amount = String(cents / 100)
  if (kind === 'card') return `/get-card?amount=${amount}`
  if (kind === 'link') return `/get-push-to-card?amount=${amount}&currency=USD`
  const { id, first, last } = person ?? {}
  if (typeof id !== 'string' || !(kind === 'venmo' ? PHONE : EMAIL).test(id) || id.length > 200 || !NAME.test(first) || !NAME.test(last)) return null
  return `/send-payment?${new URLSearchParams({ platform: kind, amount, recipient_id: id, recipient_first_name: first, recipient_last_name: last })}`
}

const unpack = (v) => { try { return JSON.parse(Buffer.from(v, 'base64').toString('utf8')) } catch { return null } }
const text = (v) => (v === undefined || v === null || v === '' ? undefined : String(v))
const https = (v) => { try { const u = new URL(v); return u.protocol === 'https:' ? u.href : undefined } catch { return undefined } }

async function terms(path) {
  const r = await call(path)
  const accepts = r.data?.accepts?.find?.((a) => a.network?.startsWith('solana:') && a.scheme === 'exact')
  if (r.status !== 402 || !accepts) throw new LasoError(r.status === 400 ? 'person' : reason(r))
  return { resource: r.data.resource, accepts }
}

async function pay(path, payment) {
  // Never retried here. If the answer gets lost, the page asks Solana whether the money moved before anything else.
  const r = await call(path, { headers: { 'PAYMENT-SIGNATURE': payment }, wait: 80_000 })
  const receipt = unpack(r.headers.get('payment-response') ?? ''), signature = receipt?.success ? text(receipt.transaction) : undefined
  const d = r.data ?? {}, token = text(d.auth?.id_token)
  if (r.status === 200 || r.status === 202) {
    return { token, signature, card: text(d.card?.card_id), link: https(d.redemption_url), payout: text(d.payment_id), ...(d.kyc_required && { idCheck: true }) }
  }
  // Paid, but Laso couldn't finish the job. The money is then in the payer's Laso balance, and the page can send it back.
  if (signature) return { token, signature }
  // "refused" promises that nothing was charged. A payment Laso sent off but lost sight of doesn't get that promise.
  throw new LasoError(r.status !== 402 ? reason(r) : /pending|transaction|settle|duplicate|confirm/i.test(d.errorReason ?? '') ? 'lost' : 'refused')
}

/** The card as the page shows it. Its numbers pass through to the owner's browser and are not kept or logged. */
export function card(c) {
  const d = c.card_details, b = d?.billing_address ?? {}
  return {
    id: String(c.card_id), dollars: Number(c.usd_amount), at: Number(c.timestamp) || 0, ready: c.status === 'ready' && !!d?.card_number,
    ...(c.status === 'ready' && d?.card_number && { details: {
      number: String(d.card_number).replace(/\D/g, ''), month: String(d.exp_month).padStart(2, '0'), year: String(d.exp_year).slice(-2), cvv: String(d.cvv ?? ''),
      balance: Number.isFinite(d.available_balance) ? d.available_balance : null,
      billing: { name: b.name ?? 'Laso Finance', street: [b.line_1, b.line_2].filter(Boolean).join(' '), city: b.city ?? '', state: b.state ?? '', zip: b.zip ?? '' },
    } }),
  }
}
const PAYOUT = { complete: 'complete', failed: 'failed', cancelled: 'failed', 'awaiting-funding': 'delayed' }

const jobs = {
  terms: (b, path) => terms(path),
  pay: (b, path) => (BASE64.test(b.payment) ? pay(path, b.payment) : null),
  async challenge() {
    const r = await call('/auth'), info = (r.data?.extensions ?? unpack(r.headers.get('payment-required') ?? '')?.extensions)?.['sign-in-with-x']?.info
    if (!info) throw new LasoError(reason(r))
    const { domain, uri, version, nonce, issuedAt, expirationTime, statement, resources } = info
    return { domain, uri, version, nonce, issuedAt, expirationTime, statement, resources }
  },
  async signin(b) {
    if (!BASE64.test(b.proof)) return null
    const r = await call('/auth', { headers: { 'SIGN-IN-WITH-X': b.proof } })
    if (r.status !== 200 || !r.data?.auth?.id_token) throw new LasoError(r.status === 402 ? 'proof' : reason(r))
    return { token: r.data.auth.id_token }
  },
  card: async (b) => (ID.test(b.id) ? card(await mine(b.token, `/get-card-data?card_id=${encodeURIComponent(b.id)}`)) : null),
  async account(b) {
    const [list, money] = await Promise.all([
      mine(b.token, `/get-card-data?card_type=${encodeURIComponent('Non-Reloadable U.S.')}`),
      mine(b.token, '/get-account-balance').catch((e) => { if (e.message === 'signin' || e.message === 'frozen') throw e; return null }), // A new wallet has no balance yet.
    ])
    return { cards: (list.cards ?? []).map(card).sort((x, y) => y.at - x.at), balance: Number(money?.balance) || 0 }
  },
  async payout(b) {
    if (!ID.test(b.id)) return null
    const { payment } = await mine(b.token, `/get-payment-status?payment_id=${encodeURIComponent(b.id)}`)
    return { state: PAYOUT[payment?.state] ?? 'moving' }
  },
  async idcheck(b) {
    const s = await mine(b.token, '/get-kyc-status')
    return s.kyc_verified === true ? { done: true } : { done: false, review: text(s.kyc_review_status), url: https((await mine(b.token, '/get-kyc-link')).kyc_url) }
  },
  async withdraw(b) {
    if (!(b.dollars > 0 && b.dollars <= 1000) || !ADDRESS.test(b.to) || !KEY.test(b.key)) return null
    await mine(b.token, '/withdraw', { method: 'POST', headers: { 'Idempotency-Key': b.key }, body: { amount: b.dollars, solana_address: b.to } })
    return { ok: true }
  },
}
const ORDERS = new Set(['terms', 'pay'])

const seen = new Map()
/** Watching an order takes many small questions, so those are cheap. Starting one costs more. */
function tooMany(ip, cost) {
  const now = Date.now()
  if (seen.size > 5000) seen.clear()
  const v = seen.get(ip) ?? { left: 60, at: now }
  v.left = Math.min(60, v.left + (now - v.at) / 1000) - cost
  v.at = now
  seen.set(ip, v)
  if (v.left >= 0) return false
  v.left = 0
  return true
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  const fail = (status, error) => res.status(status).json({ error })
  if (req.method !== 'POST') return fail(405, 'POST only')
  let from, b
  try { from = new URL(req.headers.origin).host } catch { /* No usable origin. */ }
  if (!from || from !== req.headers.host) return fail(403, 'Only for JellyPay pages')
  try { b = req.body } catch { /* Not JSON. */ }
  if (!b || typeof b !== 'object' || !Object.hasOwn(jobs, b.do)) return fail(400, 'bad request')
  const ordering = ORDERS.has(b.do), path = ordering ? orderPath(b) : null
  if (ordering && !path) return fail(400, 'bad request')
  if (b.do === 'pay' && b.agreed !== true) return fail(400, 'terms')
  // Someone who already has a card, or money to take back, is never locked out by where they are.
  if ((ordering || b.do === 'idcheck') && BLOCKED.has(req.headers['x-vercel-ip-country'])) return fail(403, 'country')
  // A signed payment is never turned away: by then the buyer has approved it.
  if (b.do !== 'pay' && tooMany(req.headers['x-real-ip'] ?? 'unknown', ordering || b.do === 'signin' || b.do === 'challenge' ? 5 : 1)) return fail(429, 'busy')
  try {
    const out = await jobs[b.do](b, path)
    return out ? res.status(200).json(out) : fail(400, 'bad request')
  } catch (e) {
    // Never log the request or the answer: they hold card numbers, names and sign-ins.
    const why = e instanceof LasoError ? e.message : 'down'
    console.error('dollars', b.do, b.kind && Object.hasOwn(LIMITS, b.kind) ? b.kind : '', why, e instanceof LasoError ? '' : e.name)
    return fail(why === 'signin' ? 401 : why === 'busy' ? 429 : why === 'frozen' ? 403 : 502, why)
  }
}
