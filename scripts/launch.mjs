// node scripts/launch.mjs CONTRACT_ADDRESS [project folder]
// Switches on the JellyPay coin: its section on the page, and paying with it at checkout.
// Everything but the address is read from Solana, and anything that could break payments stops it.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [mint, root = '.'] = process.argv.slice(2)
process.on('uncaughtException', (e) => { console.error(`Stopped, nothing changed: ${e.message}`); process.exitCode = 1 })
const stop = (why) => { throw new Error(why) }
if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint ?? '')) stop('that is not a contract address.')

const PROGRAMS = { TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA: 'spl', TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb: 'token-2022' }
const HARMLESS = ['metadataPointer', 'tokenMetadata']

const res = await fetch('https://solana-rpc.publicnode.com', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getAccountInfo', params: [mint, { encoding: 'jsonParsed', commitment: 'confirmed' }] }),
})
const account = (await res.json()).result?.value
if (!account) stop('nothing exists at that address on Solana yet.')
const program = PROGRAMS[account.owner]
if (!program || account.data?.parsed?.type !== 'mint') stop('that address is not a coin.')
const { decimals, mintAuthority, freezeAuthority, extensions = [] } = account.data.parsed.info
if (mintAuthority) stop('someone can still create more of this coin.')
if (freezeAuthority) stop('someone can freeze this coin in people’s wallets.')
const odd = extensions.map((e) => e.extension).filter((e) => !HARMLESS.includes(e))
if (odd.length) stop(`the coin has special rules that could change or block payments: ${odd.join(', ')}.`)
const { name, symbol } = extensions.find((e) => e.extension === 'tokenMetadata')?.state ?? {}
if (!name?.trim() || !symbol?.trim()) stop('the coin does not carry its own name. Fill in src/launch.ts, api/prices.js and public/jellypay-verify.mjs by hand.')

const edits = [
  ['src/launch.ts', [
    ["COIN: string = ''", `COIN: string = '${mint}'`],
    ["COIN_SYMBOL: string = ''", `COIN_SYMBOL: string = ${JSON.stringify(symbol.trim())}`],
    ["COIN_NAME: string = ''", `COIN_NAME: string = ${JSON.stringify(name.trim())}`],
    ['COIN_DECIMALS: number = 6', `COIN_DECIMALS: number = ${Number(decimals)}`],
    ["= 'token-2022'", `= '${program}'`],
  ]],
  ['api/prices.js', [['const MINTS = [', `const MINTS = [\n  '${mint}',`]]],
  ['public/jellypay-verify.mjs', [['const COINS = {', `const COINS = {\n  '${mint}': ['jellypay', ${Number(decimals)}],`]]],
].map(([file, swaps]) => {
  const path = join(root, file)
  let text = readFileSync(path, 'utf8')
  if (text.includes(mint)) stop(`${file} already has this coin.`)
  for (const [from, to] of swaps) {
    if (text.split(from).length !== 2) stop(`${file} is not as expected. Is another coin already filled in?`)
    text = text.replace(from, () => to)
  }
  return [path, text]
})
for (const [path, text] of edits) writeFileSync(path, text)

const price = await fetch(`https://lite-api.jup.ag/price/v3?ids=${mint}`).then((r) => r.json()).then((d) => d[mint]?.usdPrice).catch(() => 0)
console.log(`Switched on ${name.trim()} (${symbol.trim()}), ${mint}`)
console.log(price > 0 ? `Live price: $${price}` : 'No live price yet. People can’t pay with it until there is one, usually within a minute of the first trade.')
