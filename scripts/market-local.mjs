// Tries the market on your own computer: node scripts/market-local.mjs [port] [folder]
// Files are kept in a folder instead of online storage. Everything else is real, including Solana, so payments are too.
// Run `npx vite build` first. MARKET_OWNER=your-wallet opens the desk at #market/desk.
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMarket } from '../api/_market/market.js'
import { TYPES, extOf } from '../src/lib/market-rules.js'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const TYPE = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.json': 'application/json', '.mjs': 'text/javascript' }

/** The same functions as api/_market/files-store.js, on a folder. */
export function folderStore(dir) {
  fs.mkdirSync(dir, { recursive: true })
  const at = (p) => { const f = path.join(dir, p); if (!f.startsWith(path.join(dir, path.sep))) throw new Error('outside the folder'); return f }
  const save = (p, b) => { fs.mkdirSync(path.dirname(at(p)), { recursive: true }); fs.writeFileSync(at(p), b) }
  const load = (p) => { try { return fs.readFileSync(at(p)) } catch { return null } }
  const etag = (b) => createHash('sha256').update(b).digest('hex')
  const open = new Map() // One-time addresses.
  const address = (job, p, size, ms) => { const k = randomBytes(16).toString('hex'); open.set(k, { job, p, size, until: Date.now() + ms }); return `/local/${k}` }
  return {
    read: async () => { const b = load('market.json'); return b && { data: JSON.parse(b), etag: etag(b) } },
    write: async (data, tag) => { const b = load('market.json'); if ((b ? etag(b) : undefined) !== tag) return false; save('market.json', JSON.stringify(data)); return true },
    put: async (p, b) => save(p, b), get: async (p) => load(p),
    peek: async (p) => { const b = load(p); return b && { size: b.length, head: b.subarray(0, 16) } },
    upload: async (p, size) => address('put', p, size, 900_000), link: async (p) => address('get', p, 0, 120_000),
    remove: async (ps) => { for (const p of ps.filter(Boolean)) fs.rmSync(at(p), { force: true }) },
    /** Plays the part of the storage service for the two kinds of address above. */
    async serve(req, res, k) {
      const o = open.get(k)
      if (!o || o.until < Date.now() || (o.job === 'put') !== (req.method === 'PUT')) return res.writeHead(403).end()
      if (o.job === 'put') {
        const parts = []; let n = 0
        for await (const c of req) { n += c.length; if (n > o.size) return res.writeHead(413).end(); parts.push(c) }
        open.delete(k); save(o.p, Buffer.concat(parts)); return res.writeHead(200).end()
      }
      const b = load(o.p), ext = extOf(o.p)
      if (!b) return res.writeHead(404).end()
      res.writeHead(200, { 'content-type': ext ? TYPES[ext].mime : 'image/jpeg', 'content-disposition': `${ext ? 'attachment' : 'inline'}; filename="${path.basename(o.p)}"` }).end(b)
    },
  }
}

export async function start({ port = 4680, dir = path.join(ROOT, '.market-local'), dist = path.join(ROOT, 'dist'), wrap = (m) => m, owners = [], rpc, prices, apis = {}, review, store = folderStore(dir) } = {}) {
  dist = path.resolve(dist)
  const { serve, prices: live } = await import('../api/market.js'), { askSolana } = await import('../api/rpc.js')
  const keep = path.join(dir, 'secret')
  fs.mkdirSync(dir, { recursive: true })
  if (!fs.existsSync(keep)) fs.writeFileSync(keep, randomBytes(32).toString('hex'))
  const market = wrap(createMarket({ store, rpc: rpc ?? askSolana, prices: prices ?? live, secret: fs.readFileSync(keep, 'utf8'), owners, review }))
  const routes = { '/api/market': serve(() => market), '/api/prices': (await import('../api/prices.js')).default, '/api/rpc': (await import('../api/rpc.js')).default, ...apis }
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://localhost')
    if (u.pathname.startsWith('/local/')) return store.serve(req, res, u.pathname.slice(7))
    res.status = (s) => { res.statusCode = s; return res }; res.send = (b) => res.end(b); res.json = (b) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(b)) }
    if (routes[u.pathname]) {
      const parts = []; for await (const c of req) parts.push(c)
      req.query = Object.fromEntries(u.searchParams)
      try { req.body = parts.length ? JSON.parse(Buffer.concat(parts)) : undefined } catch { req.body = undefined }
      return routes[u.pathname](req, res)
    }
    const f = path.join(dist, u.pathname === '/' ? 'index.html' : path.normalize(u.pathname))
    if (!f.startsWith(dist) || !fs.existsSync(f)) return res.writeHead(404).end()
    res.setHeader('content-type', TYPE[path.extname(f)] ?? 'text/html')
    fs.createReadStream(f).pipe(res)
  })
  await new Promise((r) => server.listen(port, '127.0.0.1', r))
  return { server, market, store }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const [, , port = '4680', dir] = process.argv
  await start({ port: +port, ...(dir && { dir: path.resolve(dir) }), owners: (process.env.MARKET_OWNER ?? '').split(/[\s,]+/).filter(Boolean) })
  console.log(`The market is at http://localhost:${port}/#market`)
}
