import { PublicKey } from '@solana/web3.js'
import { PAY_TAG } from '../launch'
import { parseUnits } from './amount'
import { tokenById, type TokenId } from './tokens'

export const NOTE_MAX = 80
export const NAME_MAX = 24

export interface PayRequest {
  to: string
  /** "any" lets the payer choose; the amount is then always in dollars. */
  token: TokenId | 'any'
  unit: 'usd' | 'token'
  amount: string
  reference: string
  name?: string
  note?: string
  /** Present when a shop is asking. An empty amount means the customer types it. */
  shop?: { order?: string; origin?: string }
}

const isOrigin = (s: string) => {
  try {
    const u = new URL(s)
    return u.origin === s && (u.protocol === 'https:' || u.protocol === 'http:')
  } catch {
    return false
  }
}

export const isAddress = (s: string) => {
  try {
    return new PublicKey(s).toBase58() === s
  } catch {
    return false
  }
}

/** Details go after the # so they never reach a web server. */
export function requestLink(r: PayRequest, base: string): string {
  const q = new URLSearchParams({ to: r.to, token: r.token, unit: r.unit, amount: r.amount, ref: r.reference })
  if (r.name) q.set('name', r.name)
  if (r.note) q.set('note', r.note)
  if (r.shop?.order) q.set('order', r.shop.order)
  if (r.shop?.origin) q.set('origin', r.shop.origin)
  return `${base}#${r.shop ? 'checkout' : 'pay'}?${q}`
}

/** Null: not a payment link. "invalid": a payment link that cannot be trusted. */
export function parseRequest(hash: string): PayRequest | 'invalid' | null {
  const [kind] = hash.split('?')
  if ((kind !== '#pay' && kind !== '#checkout') || !hash.includes('?')) return null
  const isShop = kind === '#checkout'
  const q = new URLSearchParams(hash.slice(kind.length + 1))
  const to = q.get('to') ?? ''
  const reference = q.get('ref') ?? ''
  const unit = q.get('unit')
  const tokenId = q.get('token')
  const amount = q.get('amount') ?? ''
  const token = tokenById(tokenId)
  // The tag is on every payment, so as an order number it would match other people's.
  if (!isAddress(to) || !isAddress(reference) || reference === PAY_TAG) return 'invalid'
  if (unit !== 'usd' && unit !== 'token') return 'invalid'
  if (!token && !(tokenId === 'any' && unit === 'usd')) return 'invalid'
  const openAmount = isShop && amount === '' && unit === 'usd'
  if (!openAmount && !parseUnits(amount, unit === 'usd' ? 2 : token!.decimals)) return 'invalid'
  return {
    to,
    reference,
    unit,
    amount,
    token: token?.id ?? 'any',
    name: q.get('name')?.trim().slice(0, NAME_MAX) || undefined,
    note: q.get('note')?.trim().slice(0, NOTE_MAX) || undefined,
    ...(isShop && {
      shop: {
        order: q.get('order')?.trim().slice(0, 40) || undefined,
        origin: isOrigin(q.get('origin') ?? '') ? q.get('origin')! : undefined,
      },
    }),
  }
}
