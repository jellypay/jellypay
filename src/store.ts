import { useCallback, useState } from 'react'
import type { CardState } from './lib/cards'
import type { Kind } from './lib/dollars'
import type { PayRequest } from './lib/request'
import type { Verdict } from './lib/pay'
import type { Tab } from './lib/split'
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

/**
 * A store order or cash that was paid for. Card numbers and sign-ins are never kept here. A cash link is, because
 * nobody can look it up again and losing it would lose the money.
 */
export interface DollarOrder {
  id: string; kind: Kind; cents: number; at: number; owner: string; to?: string
  nonce: string; until: number; state: 'paying' | 'paid' | 'stuck'
  signature?: string; card?: string; link?: string; payout?: string
}

const DOLLARS_KEY = 'jellypay.dollars.v1'
const loadDollars = (): DollarOrder[] => {
  try {
    const v = JSON.parse(localStorage.getItem(DOLLARS_KEY) ?? '[]')
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

export function useDollars() {
  const [orders, set] = useState(loadDollars)
  const change = useCallback((f: (o: DollarOrder[]) => DollarOrder[]) => set((old) => {
    const next = f(old).slice(0, 100)
    try { localStorage.setItem(DOLLARS_KEY, JSON.stringify(next)) } catch { /* Private mode: keep it for this visit. */ }
    return next
  }), [])
  return { orders, change }
}

/** A bill this browser made, and who has paid, by their place in the list. */
export interface SavedTab { tab: Tab; at: number; paid: Record<number, Settled> }

const TABS_KEY = 'jellypay.tabs.v1'
const loadTabs = (): SavedTab[] => {
  try {
    const v = JSON.parse(localStorage.getItem(TABS_KEY) ?? '[]')
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

export function useTabs() {
  const [tabs, set] = useState(loadTabs)
  const change = useCallback((f: (t: SavedTab[]) => SavedTab[]) => set((old) => {
    const next = f(old).slice(0, 50)
    try { localStorage.setItem(TABS_KEY, JSON.stringify(next)) } catch { /* Private mode: keep it for this visit. */ }
    return next
  }), [])
  return { tabs, change }
}
