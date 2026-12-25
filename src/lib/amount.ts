/** Parses a plain decimal string into base units. Null when it is not an exact, positive amount. */
export function parseUnits(value: string, decimals: number): bigint | null {
  const v = value.trim()
  if (!/^(\d+\.?\d*|\.\d+)$/.test(v)) return null
  const [whole, frac = ''] = v.split('.')
  if (frac.length > decimals) return null
  const units = BigInt((whole || '0') + frac.padEnd(decimals, '0'))
  return units > 0n && units <= 0xffff_ffff_ffff_ffffn ? units : null
}

export function formatUnits(units: bigint, decimals: number): string {
  const s = units.toString().padStart(decimals + 1, '0')
  const frac = s.slice(-decimals).replace(/0+$/, '')
  return s.slice(0, -decimals) + (frac ? `.${frac}` : '')
}

/** Rounds up by at most one base unit, so the receiver is never short. */
export function usdToUnits(usd: string, price: number, decimals: number): bigint | null {
  if (!parseUnits(usd, 2) || !(price > 0)) return null
  const n = Math.ceil((Number(usd) / price) * 10 ** decimals)
  return Number.isSafeInteger(n) && n > 0 ? BigInt(n) : null
}

export const unitsToNumber = (units: bigint, decimals: number) => Number(units) / 10 ** decimals

export function showUnits(units: bigint, decimals: number): string {
  const n = unitsToNumber(units, decimals)
  return n.toLocaleString("en-US", n < 1 ? { maximumSignificantDigits: 5 } : { maximumFractionDigits: n >= 1000 ? 0 : 3 })
}

export const showUsd = (n: number) =>
  n > 0 && n < 0.01
    ? `$${n.toLocaleString('en-US', { maximumSignificantDigits: 3 })}`
    : n.toLocaleString('en-US', { style: 'currency', currency: 'USD' })

/** Keeps typed text to one decimal point and the allowed number of places. */
export function cleanInput(raw: string, places: number): string {
  let v = raw.replace(/,/g, '.').replace(/[^\d.]/g, '')
  const dot = v.indexOf('.')
  if (dot >= 0) v = v.slice(0, dot + 1) + v.slice(dot + 1).replace(/\./g, '').slice(0, places)
  v = v.replace(/^0+(?=\d)/, '')
  return v.startsWith('.') ? `0${v}`.slice(0, 13) : v.slice(0, 13)
}

/** Unit prices need more digits than payment totals do. */
export const showPrice = (n: number) =>
  n < 0.995 ? showSmall(n) : showUsd(n)
const showSmall = (n: number) => "$" + n.toLocaleString("en-US", { maximumSignificantDigits: 3 })
