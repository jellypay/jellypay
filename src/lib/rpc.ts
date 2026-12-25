/**
 * Every Solana call goes through here. The private connection is tried first
 * and the public one is the backup, so a full or broken private connection
 * slows a payment down instead of stopping it.
 */
export const PUBLIC_RPC = 'https://solana-rpc.publicnode.com'

/** Only for an address that is safe to show the world. A secret key belongs in SOLANA_RPC_URL, on the server. */
const browserSafe = import.meta.env.VITE_RPC_URL as string | undefined
const routes = [browserSafe || (typeof location === 'undefined' ? '' : '/api/rpc'), PUBLIC_RPC].filter(Boolean)

const restUntil = new Map<string, number>()

/**
 * Same shape as fetch, for web3.js. Its address is ignored: wallets read that one to tell which network they are on.
 * Its headers are dropped too, because public servers refuse the "solana-client" one.
 */
export async function rpcFetch(_url: unknown, init?: RequestInit): Promise<Response> {
  const backup = routes[routes.length - 1]
  const send = (url: string, ms: number) =>
    fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: init?.body, signal: AbortSignal.timeout(ms) })
  for (const url of routes.slice(0, -1)) {
    if ((restUntil.get(url) ?? 0) > Date.now()) continue
    let restSeconds = 20
    try {
      const res = await send(url, 10_000)
      if (res.ok && res.headers.get('content-type')?.includes('json')) return res
      restSeconds = Number(res.headers.get('retry-after')) || restSeconds
    } catch { /* Offline, too slow or blocked. The backup may still work. */ }
    restUntil.set(url, Date.now() + restSeconds * 1000)
  }
  return send(backup, 20_000)
}

const MINUTE = 60_000
/** How long to leave between checks. New requests get paid within minutes; old ones rarely do. */
export const checkGap = (ageMs: number) => (ageMs < 10 * MINUTE ? 0 : ageMs < 24 * 60 * MINUTE ? MINUTE : 10 * MINUTE)
