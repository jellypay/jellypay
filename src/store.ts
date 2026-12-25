import { useCallback, useState } from 'react'
import type { CardState } from './lib/cards'
import type { PayRequest } from './lib/request'
import type { Verdict } from './lib/pay'
import type { TokenId } from './lib/tokens'

/** Payments saved before amounts were checked have no verdict. */
export type Settled = { signature: string; token: TokenId; units: string; verdict?: Verdict }

export type Entry =
  | { kind: 'sent'; at: number; owner: string; to: string; token: TokenId; units: string; note?: string; signature: string; status: 'confirmed' | 'unknown' }
  | { kind: 'request'; at: number; owner: string; request: PayRequest; paid?: Settled }

const KEY = 'jellypay.activity.v1'
const load = (): Entry[] => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

export function useActivity() {
  const [entries, set] = useState(load)
  const change = useCallback((f: (e: Entry[]) => Entry[]) => set((old) => {
    const next = f(old).slice(0, 100)
    try { localStorage.setItem(KEY, JSON.stringify(next)) } catch { /* Private mode: keep it for this visit. */ }
    return next
  }), [])
  return { entries, change }
}

/** A gift card. The secret opens it, so it never leaves this browser except to our own server. The code itself is not kept. */
export interface Bought { id: string; secret: string; expires: number; card: string; value: string; at: number; owner: string; signature?: string; state?: CardState }

const CARDS_KEY = 'jellypay.cards.v1'
const loadCards = (): Bought[] => {
  try {
    const v = JSON.parse(localStorage.getItem(CARDS_KEY) ?? '[]')
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

export function useCards() {
  const [cards, set] = useState(loadCards)
  const change = useCallback((f: (c: Bought[]) => Bought[]) => set((old) => {
    const next = f(old).slice(0, 100)
    try { localStorage.setItem(CARDS_KEY, JSON.stringify(next)) } catch { /* Private mode: keep it for this visit. */ }
    return next
  }), [])
  return { cards, change }
}
