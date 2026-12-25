// Where the market keeps things: the Cloudflare Worker in files-worker/. Nothing in it opens without an address signed here.
// scripts/market-local.mjs has a stand-in with the same functions, for trying the market on your own computer.
import { createHmac } from 'node:crypto'
import { extOf, TYPES } from '../../src/lib/market-rules.js'

export function filesStore({ url, secret }) {
  const address = (method, path, seconds, size = 0, type = '') => {
    const until = Math.floor(Date.now() / 1000) + seconds
    const sig = createHmac('sha256', secret).update([method, path, size, type, until].join('|')).digest('hex')
    return `${url}/${path.split('/').map(encodeURIComponent).join('/')}?${new URLSearchParams({ size, type, until, sig })}`
  }
  const answer = async (r) => { if (!r.ok) throw new Error(`storage ${r.status}`); return r }
  const ask = async (job, more) => (await (await answer(await fetch(url, {
    method: 'POST', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ do: job, ...more }), signal: AbortSignal.timeout(8000),
  }))).json()).out

  return {
    read: () => ask('read'),
    /** False when someone else changed it since it was read. */
    write: (data, etag) => ask('write', { data, etag }),
    async put(path, body, type) {
      await answer(await fetch(address('PUT', path, 60, body.length, type === 'webp' ? 'image/webp' : 'image/jpeg'), { method: 'PUT', body, signal: AbortSignal.timeout(8000) }))
    },
    async get(path) {
      const r = await fetch(address('GET', path, 60), { signal: AbortSignal.timeout(8000) })
      return r.status === 404 ? null : Buffer.from(await (await answer(r)).arrayBuffer())
    },
    /** The size and first bytes of a file, without downloading it. */
    async peek(path) { const f = await ask('peek', { path }); return f && { size: f.size, head: Buffer.from(f.head, 'hex') } },
    /** One address that takes one file of exactly this size, once, for 15 minutes. */
    upload: async (path, size) => address('PUT', path, 900, size, TYPES[extOf(path)].mime),
    /** An address that opens one file for two minutes. */
    link: async (path) => address('GET', path, 120),
    remove: (paths) => ask('remove', { paths: paths.filter(Boolean) }),
  }
}
