// The private Solana connection. The provider key stays here, on the server.
// Set SOLANA_RPC_URL in Vercel. Several addresses, separated by commas, are tried in order.
const METHODS = new Set([
  'getAccountInfo', 'getBlockHeight', 'getLatestBlockhash', 'getMultipleAccounts', 'getSignaturesForAddress',
  'getSignatureStatuses', 'getTransaction', 'sendTransaction', 'simulateTransaction',
])
// Codes that mean "this server is busy or behind", not "your request is wrong".
const BUSY = new Set([-32005, -32007, -32014, -32016, -32429])
const BURST = 80, PER_SECOND = 6 // Per visitor address. A busy shop with several tills stays well under this.

const servers = () => (process.env.SOLANA_RPC_URL ?? '').split(/[\s,]+/).filter((u) => u.startsWith('https://'))

const visitors = new Map()
function tooMany(ip) {
  const now = Date.now()
  if (visitors.size > 5000) visitors.clear()
  const v = visitors.get(ip) ?? { left: BURST, at: now }
  v.left = Math.min(BURST, v.left + ((now - v.at) / 1000) * PER_SECOND) - 1
  v.at = now
  visitors.set(ip, v)
  if (v.left >= 0) return false
  v.left = 0
  return true
}

/** Only what JellyPay itself asks for, so nobody can use this as a free general-purpose connection. */
function allowed(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false
  const { method, params = [] } = body
  if (!METHODS.has(method) || !Array.isArray(params) || JSON.stringify(params).length > 6000) return false
  if (method === 'getSignaturesForAddress') return params[1]?.limit <= 10
  if (method === 'getMultipleAccounts' || method === 'getSignatureStatuses') return Array.isArray(params[0]) && params[0].length <= 5
  return true
}

async function ask(url, body) {
  const r = await fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(4500),
  })
  if (!r.ok) throw new Error(`status ${r.status}`)
  const text = await r.text()
  const code = JSON.parse(text).error?.code
  if (BUSY.has(code)) throw new Error(`code ${code}`)
  return text
}
// Fetch errors can contain the address, and the address contains the key.
const reason = (e) => (/^(status|code) -?\d+$/.test(e.message) ? e.message : e.name === 'TimeoutError' ? 'too slow' : 'unreachable')

/** For our own server code, which has no browser to fall back to the public connection for it. */
export async function askSolana(method, params) {
  let problem
  for (const url of [...servers(), 'https://solana-rpc.publicnode.com']) {
    try {
      const { result, error } = JSON.parse(await ask(url, { jsonrpc: '2.0', id: 1, method, params }))
      if (!error) return result
      problem = `code ${error.code}`
    } catch (e) { problem = reason(e) }
  }
  throw new Error(`Solana didn't answer ${method}: ${problem}`)
}

async function health(res) {
  const out = []
  for (const url of servers()) {
    const t = Date.now()
    try { out.push({ ok: JSON.parse(await ask(url, { jsonrpc: '2.0', id: 1, method: 'getSlot', params: [] })).result > 0, ms: Date.now() - t }) }
    catch (e) { out.push({ ok: false, problem: reason(e) }) }
  }
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=15')
  res.status(200).json({ private: out.some((s) => s.ok), servers: out })
}

export default async function handler(req, res) {
  if (req.method === 'GET') return health(res)
  res.setHeader('Cache-Control', 'no-store')
  const fail = (status, error, rest) => { if (rest) res.setHeader('Retry-After', String(rest)); res.status(status).json({ error }) }
  if (req.method !== 'POST') return fail(405, 'POST only')
  let from
  try { from = new URL(req.headers.origin).host } catch { /* No usable origin. */ }
  if (!from || from !== req.headers.host) return fail(403, 'Only for JellyPay pages')
  const urls = servers()
  if (!urls.length) return fail(503, 'No private connection set', 600)
  if (tooMany(req.headers['x-real-ip'] ?? 'unknown')) return fail(429, 'Too many requests', 10)
  let body
  try { body = req.body } catch { /* Not JSON. */ }
  if (!allowed(body)) return fail(400, 'Not something JellyPay asks for')

  const { id = 1, method, params = [] } = body
  for (const [i, url] of urls.entries()) {
    try {
      const text = await ask(url, { jsonrpc: '2.0', id, method, params })
      res.setHeader('Content-Type', 'application/json')
      return res.status(200).send(text)
    } catch (e) { console.error('solana server', i + 1, method, reason(e)) }
  }
  fail(502, 'Private connection is busy', 20)
}
