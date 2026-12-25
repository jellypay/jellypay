// One shared price lookup for everyone, so shops and customers on the same
// connection don't run into Jupiter's per-address limit.
const MINTS = [
  'FTd7eGndbcfKzSdqMZNjmv7waeoLQHr7evQm7LXMpump',
  'FeR8VBqNRSUD5NtXAj2n3j1dAHkZHfyDktKuLXD4pump',
  'FYgaJcuqXyL7RWdpgUHcxc2Lx74hDUyhuvEAAMv8pump',
  'So11111111111111111111111111111111111111112',
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
]

export default async function handler(_req, res) {
  try {
    const r = await fetch(`https://lite-api.jup.ag/price/v3?ids=${MINTS.join(',')}`, { signal: AbortSignal.timeout(5000) })
    if (!r.ok) throw new Error(`Jupiter ${r.status}`)
    const data = await r.json()
    const out = Object.fromEntries(MINTS.flatMap((m) => (data[m]?.usdPrice > 0 ? [[m, { usdPrice: data[m].usdPrice }]] : [])))
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=10')
    res.status(200).json(out)
  } catch (e) {
    res.setHeader('Cache-Control', 'no-store')
    res.status(502).json({ error: 'Prices unavailable' })
  }
}
