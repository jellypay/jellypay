/**
 * Run this on your server before you hand over goods. Browser events can be
 * faked; the chain cannot. Also store each signature and refuse to accept it twice.
 *
 *   const r = await verifyPayment({ signature, reference, to: YOUR_WALLET, usd: 9 })
 *   if (r.ok) shipIt()
 */
const COINS = {
  'FTd7eGndbcfKzSdqMZNjmv7waeoLQHr7evQm7LXMpump': ['jellypay', 6],
  FeR8VBqNRSUD5NtXAj2n3j1dAHkZHfyDktKuLXD4pump: ['jelly', 6],
  FYgaJcuqXyL7RWdpgUHcxc2Lx74hDUyhuvEAAMv8pump: ['jellyt', 6],
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: ['usdc', 6],
}
const SOL = 'So11111111111111111111111111111111111111112'
/** On every JellyPay payment, so it can't stand in for one order. */
const TAG = 'HoDGY9YfSMNGVSSf6VTch9tnQpczc9bYFC6WqnDmf7kc'

export async function verifyPayment({ signature, reference, to, usd, tolerance = 0.05, rpc = 'https://solana-rpc.publicnode.com' }) {
  const no = (reason) => ({ ok: false, reason })
  if (!signature || !reference || !to || !(usd > 0)) return no('missing details')
  const res = await fetch(rpc, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [signature, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 255 }] }),
  })
  const { result: tx, error } = await res.json()
  if (error) return no(error.message)
  if (!tx?.meta) return no('not finalized yet, try again in a few seconds')
  if (tx.meta.err) return no('payment failed on chain')
  const keys = tx.transaction.message.accountKeys.map((k) => k.pubkey)
  if (reference === TAG || !keys.includes(reference)) return no('payment is for a different order')

  let mint, got = 0
  for (const [m, [, decimals]] of Object.entries(COINS)) {
    const sum = (list) => (list ?? []).filter((b) => b.mint === m && b.owner === to).reduce((n, b) => n + BigInt(b.uiTokenAmount.amount), 0n)
    const gained = sum(tx.meta.postTokenBalances) - sum(tx.meta.preTokenBalances)
    if (gained > 0n) { mint = m; got = Number(gained) / 10 ** decimals; break }
  }
  if (!mint) {
    const i = keys.indexOf(to)
    got = i < 0 ? 0 : (tx.meta.postBalances[i] - tx.meta.preBalances[i]) / 1e9
    mint = SOL
  }
  if (!(got > 0)) return no('nothing arrived in your wallet')
  const price = await fetch(`https://lite-api.jup.ag/price/v3?ids=${mint}`).then((r) => r.json()).then((d) => d[mint]?.usdPrice).catch(() => 0)
  if (!(price > 0)) return no('no live price, try again')
  const value = got * price
  const coin = COINS[mint]?.[0] ?? 'sol'
  // Prices move between paying and checking, so allow a small gap.
  return value >= usd * (1 - tolerance) ? { ok: true, coin, amount: got, value } : { ...no('underpaid'), coin, amount: got, value }
}
