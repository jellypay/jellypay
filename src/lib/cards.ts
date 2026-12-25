import { PayError } from './pay'

export interface Card { id: string; name: string; icon: 'taco' | 'bag' | 'cup'; min: number; max: number; picks: number[]; how: string }

/** To add a shop: its id from bitrefill.com, here and in api/cards.js. */
export const CARDS: Card[] = [
  { id: 'taco-bell-usa', name: 'Taco Bell', icon: 'taco', min: 15, max: 500, picks: [15, 25, 50], how: 'Add it in the Taco Bell app or at tacobell.com, under Payments.' },
  { id: 'uber-eats-usa', name: 'Uber Eats', icon: 'bag', min: 15, max: 500, picks: [15, 25, 50], how: 'In the app, open Account, then Wallet, then add a gift card. Uber takes one a day per account.' },
  { id: 'starbucks-usa', name: 'Starbucks', icon: 'cup', min: 5, max: 500, picks: [5, 10, 25], how: 'Show it at the counter, or add it in the Starbucks app.' },
]
export const cardById = (id: string) => CARDS.find((c) => c.id === id)

/** `secret` opens the card, so it stays in this browser and is only ever sent to our own server. */
export interface Order { id: string; secret: string; to: string; units: string; expires: number }

export type CardState = 'unpaid' | 'working' | 'ready' | 'review' | 'retrying' | 'problem' | 'refunded'
export interface CardStatus { state: CardState; page?: string; code?: string; pin?: string; link?: string }

const WORDS: Record<string, string> = {
  email: 'Enter a full email address.',
  terms: 'Agree to the terms first.',
  country: 'These cards can’t be sold where you are.',
  busy: 'The card store is busy. Wait a minute and try again.',
  product_not_available: 'That card is sold out right now. Pick another one.',
  product_not_found: 'That card is sold out right now. Pick another one.',
  invalid_package: 'That amount isn’t available. Try another one.',
  purchase_limit_reached: 'That’s over the store’s limit for one buyer. Try a smaller amount, or come back tomorrow.',
  verification_required: 'The store wants to check who’s buying, so this has to be bought on bitrefill.com.',
  access_denied: 'The store turned this order down.',
  'odd price': 'The store’s price for this card looks wrong, so we stopped. Nothing was charged. Try another card.',
}

async function call<T>(body: object): Promise<T> {
  let res: Response
  try {
    res = await fetch('/api/cards', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) })
  } catch { throw new PayError('Couldn’t reach the card store. Check your connection and try again.') }
  const out = await res.json().catch(() => ({}))
  if (!res.ok) throw new PayError(WORDS[out.error] ?? 'The card store isn’t answering. Nothing was charged. Try again in a minute.')
  return out
}

export const placeOrder = (card: string, value: number, email: string) => call<Order>({ do: 'order', card, value, email, agreed: true })
export const readOrder = (o: Pick<Order, 'id' | 'secret'>) => call<CardStatus>({ do: 'read', id: o.id, secret: o.secret })
