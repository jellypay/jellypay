import { Connection, PublicKey, SystemProgram } from '@solana/web3.js'
import { PAY_TAG } from '../launch'
import { getTransaction, judge, receivedIn, type Payment } from './pay'
import { isAddress, NAME_MAX, NOTE_MAX } from './request'
import { fetchPrices } from './tokens'

export const MAX_PEOPLE = 19
export const MAX_CENTS = 1_000_000

/** One bill, paid by one person and owed back by the others. Everything about it is in the link. */
export interface Tab {
  to: string
  /** On every payment for this bill, so one look at Solana finds them all. */
  reference: string
  cents: number
  who: string[]
  /** The person who paid was there too, so one share is theirs. */
  mine: boolean
  note?: string
  name?: string
}

const tidy = (s: string, max: number) => s.replace(/\s+/g, ' ').trim().slice(0, max).trim()
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const named = (s: string) => s.replace(/(^|[\s-])(\p{Ll})/gu, (_, gap: string, c: string) => gap + c.toUpperCase())
const MONEY = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?`

/** Reads a line like "dinner 84 with sam, jo and kim". Whatever is missing comes back empty, so the page can ask for it. */
export function readLine(line: string): { cents: number | null; note?: string; who: string[] } {
  let rest = ` ${line.replace(/[\n\t]/g, ' ')} `
  // "$84" is surely the price, then "84 for", then the last number: "2 pizzas 40".
  const found = new RegExp(String.raw`(\s)\$\s?(${MONEY})(?![\d.,]*\d)`).exec(rest)
    ?? new RegExp(String.raw`(\s)(${MONEY})(?=\s+(?:for|on)\s)`, 'i').exec(rest)
    ?? [...rest.matchAll(new RegExp(String.raw`(\s)(${MONEY})(?=[\s,.]|$)`, 'g'))].pop() ?? null
  let cents: number | null = null
  if (found) {
    const n = Math.round(Number(found[2].replace(/,/g, '')) * 100)
    if (n > 0) cents = n
    rest = `${rest.slice(0, found.index)} ${rest.slice(found.index + found[0].length)}`
  }
  const cut = /\s(?:with|w\/)\s*/i.exec(rest)
  let what = cut ? rest.slice(0, cut.index) : rest, people = cut ? rest.slice(cut.index + cut[0].length) : ''
  const after = /\sfor\s+(.+)$/i.exec(people)
  if (after) { people = people.slice(0, after.index); if (!what.replace(/\b(split|for|on)\b/gi, '').trim()) what = after[1] }
  const names = people.split(people.includes(',') ? /,|\s(?:and|&)\s/i : /\s+(?:(?:and|&)\s+)?/i).map((s) => named(tidy(s.replace(/^\s*(?:and|&)\s/i, '').replace(/[^\p{L}\p{N}\p{M}\p{Extended_Pictographic}\u200d\ufe0f' .-]/gu, ''), NAME_MAX).replace(/[.\s-]+$/, '')))
  const seen = new Set<string>()
  const who = names.filter((n) => { const k = n.toLowerCase(); if (!k || /^(me|myself|i|and)$/.test(k) || seen.has(k)) return false; seen.add(k); return true })
  const note = tidy(what.replace(/^\s*split(?:ting)?\s/i, ' ').replace(/^\s*(?:for|on)\s/i, ' ').replace(/\s(?:for|on|was|is|cost)\s*$/i, ' '), NOTE_MAX)
  return { cents, who, note: note ? capital(note) : undefined }
}

/** What each of the others owes. Odd cents go to whoever paid, or to the first names when they weren't there. */
export function shares({ cents, who, mine }: Pick<Tab, 'cents' | 'who' | 'mine'>): number[] {
  const each = Math.floor(cents / (who.length + (mine ? 1 : 0))), left = mine ? 0 : cents - each * who.length
  return who.map((_, i) => each + (i < left ? 1 : 0))
}

export const dollars = (cents: number) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: cents % 100 ? 2 : 0 })
export const list = (names: string[]) => new Intl.ListFormat('en', { type: 'conjunction' }).format(names).replace(/, and /, ' and ')

/** Marks a payment as one person's share. It is worked out from the bill, so names never reach Solana. */
export const shareKey = (reference: string, i: number) =>
  PublicKey.findProgramAddressSync([Buffer.from('tab'), new PublicKey(reference).toBuffer(), Buffer.from([i])], SystemProgram.programId)[0]

/** Details go after the # so they never reach a web server. */
export function tabLink(t: Tab, base: string): string {
  const q = new URLSearchParams({ to: t.to, ref: t.reference, total: String(t.cents), who: t.who.join(',') })
  if (!t.mine) q.set('me', '0')
  if (t.note) q.set('for', t.note)
  if (t.name) q.set('name', t.name)
  return `${base}#tab?${q}`
}

/** Null: not a bill. "invalid": a bill that cannot be trusted. */
export function parseTab(hash: string): Tab | 'invalid' | null {
  if (!hash.startsWith('#tab?')) return null
  const q = new URLSearchParams(hash.slice(5)), to = q.get('to') ?? '', reference = q.get('ref') ?? '', total = q.get('total') ?? ''
  const who = (q.get('who') ?? '').split(',').map((n) => tidy(n, NAME_MAX)), cents = /^\d{1,7}$/.test(total) ? Number(total) : 0
  if (!isAddress(to) || !isAddress(reference) || reference === PAY_TAG || !cents || cents > MAX_CENTS) return 'invalid'
  if (who.length > MAX_PEOPLE || who.some((n) => !n) || new Set(who.map((n) => n.toLowerCase())).size !== who.length) return 'invalid'
  const tab = { to, reference, cents, who, mine: q.get('me') !== '0', note: tidy(q.get('for') ?? '', NOTE_MAX) || undefined, name: tidy(q.get('name') ?? '', NAME_MAX) || undefined }
  return shares(tab).every((c) => c > 0) ? tab : 'invalid'
}

export type Seen = Map<string, (Payment & { person: number }) | null>

/** Who has paid, by their place in the list. Each payment is read and judged once: coin prices move, and a paid share must stay paid. */
export async function readTab(connection: Connection, tab: Tab, seen: Seen = new Map()): Promise<Map<number, Payment>> {
  const sigs = (await connection.getSignaturesForAddress(new PublicKey(tab.reference), { limit: 100 }, 'confirmed')).filter((s) => !s.err).reverse()
  const keys = tab.who.map((_, i) => shareKey(tab.reference, i).toBase58()), owed = shares(tab)
  for (const s of sigs) {
    if (seen.has(s.signature)) continue
    const tx = await getTransaction(connection, s.signature)
    if (!tx) continue // Listed a moment before it can be read. The next look gets it.
    const person = keys.findIndex((k) => tx.transaction.message.accountKeys.some((a) => a.pubkey === k)), got = receivedIn(tx, tab.to, s.signature)
    if (person < 0 || !got) { seen.set(s.signature, null); continue }
    const verdict = judge({ token: 'any', unit: 'usd', amount: (owed[person] / 100).toFixed(2) }, got, await fetchPrices(), s.blockTime ? Date.now() / 1000 - s.blockTime : 0)
    seen.set(s.signature, { ...got, verdict, person })
  }
  const paid = new Map<number, Payment>()
  for (const s of sigs) {
    const p = seen.get(s.signature), had = p && paid.get(p.person)
    if (p && (!had || (had.verdict === 'short' && p.verdict !== 'short'))) paid.set(p.person, { signature: p.signature, token: p.token, units: p.units, verdict: p.verdict })
  }
  return paid
}
