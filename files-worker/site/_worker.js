// Where the Jelly Market keeps its files: a Cloudflare Worker, with KV for the files and a D1 database for the list.
// The market's server (api/_market/files-store.js) shares a secret with it. Nothing opens without that secret or an address signed with it.
const text = new TextEncoder()
const bytes = (hex) => Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16))
const GONE = 99, TRIES = 3
const HEAD = 16 // Enough bytes to tell what a file is.
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'PUT', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' }
const say = (status, body = {}) => Response.json(body, { status, headers: { ...CORS, 'cache-control': 'no-store' } })

async function isServer(req, env) {
  const [a, b] = await Promise.all([req.headers.get('authorization') ?? '', `Bearer ${env.FILES_SECRET}`].map((s) => crypto.subtle.digest('SHA-256', text.encode(s))))
  return crypto.subtle.timingSafeEqual(a, b)
}
async function isSigned(method, path, q, env) {
  const key = await crypto.subtle.importKey('raw', text.encode(env.FILES_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify'])
  const ok = await crypto.subtle.verify('HMAC', key, bytes(q.get('sig') ?? ''), text.encode([method, path, q.get('size'), q.get('type'), q.get('until')].join('|')))
  return ok && Number(q.get('until')) > Date.now() / 1000
}

const jobs = {
  async read(_, db) {
    const row = await db.prepare('SELECT body, version FROM list').first()
    return row ? { data: JSON.parse(row.body), etag: row.version } : null
  },
  /** False when someone else changed it since it was read. */
  async write({ data, etag }, db) {
    const body = JSON.stringify(data)
    const { meta } = await (etag
      ? db.prepare('UPDATE list SET body = ?, version = version + 1 WHERE version = ?').bind(body, etag)
      : db.prepare('INSERT INTO list (id, body, version) VALUES (1, ?, 1) ON CONFLICT DO NOTHING').bind(body)).run()
    return meta.changes === 1
  },
  /** The size and first bytes of a file. */
  peek: ({ path }, db) => db.prepare("SELECT size, head FROM files WHERE path = ? AND key != ''").bind(path).first(),
  /** A removed path stays used up, so an upload address that is still valid can't fill it again. */
  async remove({ paths }, db, kv) {
    const old = await db.batch(paths.map((p) => db.prepare("SELECT key FROM files WHERE path = ? AND key != ''").bind(p)))
    await db.batch(paths.map((p) => db.prepare("INSERT INTO files (path, tries) VALUES (?1, ?2) ON CONFLICT (path) DO UPDATE SET key = '', head = '', tries = ?2").bind(p, GONE)))
    await Promise.all(old.flatMap((r) => r.results).map((r) => kv.delete(r.key)))
    return true
  },
}

/** Takes one file of exactly the signed size, once. A cut-off upload can be tried again. */
async function take(req, path, size, type, { DB, FILES }) {
  if (Number(req.headers.get('content-length')) !== size || !req.body) return say(413, { error: 'That isn’t the size this address is for.' })
  const claim = await DB.prepare("INSERT INTO files (path, tries) VALUES (?1, 1) ON CONFLICT (path) DO UPDATE SET tries = tries + 1 WHERE key = '' AND tries < ?2").bind(path, TRIES).run()
  if (claim.meta.changes !== 1) return say(409, { error: 'This address has been used.' })
  const key = crypto.randomUUID(), whole = new FixedLengthStream(size)
  const reader = req.body.getReader({ mode: 'byob' }), start = (await reader.readAtLeast(Math.min(HEAD, size), new Uint8Array(HEAD))).value
  reader.releaseLock()
  const out = whole.writable.getWriter(), first = out.write(start)
  const head = [...start.slice(0, HEAD)].map((b) => b.toString(16).padStart(2, '0')).join('')
  out.releaseLock()
  await Promise.all([FILES.put(key, whole.readable), first, req.body.pipeTo(whole.writable)])
  const kept = await DB.prepare("UPDATE files SET key = ?, type = ?, size = ?, head = ? WHERE path = ? AND key = '' AND tries < ?").bind(key, type, size, head, path, GONE).run()
  if (kept.meta.changes === 1) return say(200)
  await FILES.delete(key)
  return say(409, { error: 'This address has been used.' })
}

async function give(path, { DB, FILES }) {
  const row = await DB.prepare("SELECT key, type, size FROM files WHERE path = ? AND key != ''").bind(path).first()
  const body = row && (await FILES.get(row.key, 'stream'))
  if (!body) return say(404, { error: 'This file is gone.' })
  const whole = new FixedLengthStream(row.size), name = encodeURIComponent(path.split('/').pop()).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16))
  body.pipeTo(whole.writable).catch(() => {}) // The visitor left.
  return new Response(whole.readable, { headers: {
    'content-type': row.type, 'content-disposition': path.startsWith('files/') ? `attachment; filename*=UTF-8''${name}` : 'inline',
    'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox", 'x-robots-tag': 'noindex',
  } })
}

export default {
  async fetch(req, env) {
    try {
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
      if ((env.FILES_SECRET ?? '').length < 32) return say(503)
      const u = new URL(req.url), q = u.searchParams
      if (req.method === 'POST') {
        if (!(await isServer(req, env))) return say(403)
        const job = await req.json()
        return Object.hasOwn(jobs, job.do) ? say(200, { out: await jobs[job.do](job, env.DB, env.FILES) }) : say(400)
      }
      const path = decodeURIComponent(u.pathname.slice(1))
      if (!['GET', 'PUT'].includes(req.method) || !(await isSigned(req.method, path, q, env))) return say(403, { error: 'This address has run out.' })
      return req.method === 'GET' ? await give(path, env) : await take(req, path, Number(q.get('size')), q.get('type'), env)
    } catch (e) {
      console.error(req.method, e.name, e.message)
      return say(503, { error: 'Storage didn’t answer. Try again in a moment.' })
    }
  },
}
