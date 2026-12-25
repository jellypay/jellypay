export type Kind = 'art' | 'music' | 'template' | 'guide'
export type Reason = 'stolen' | 'wrong' | 'unsafe' | 'banned'
export type MarketCoin = 'jellypay' | 'jelly' | 'jellyt'
export interface Draft { title: string; about: string; kind: Kind; price: number; file: { name: string; size: number } }
export type Field = 'title' | 'about' | 'kind' | 'price' | 'file'
export const KINDS: Record<Kind, string>
export const TYPES: Record<string, { mime: string }>
export const FILE_MAX: number, COVER_MAX: number, TITLE_MAX: number, ABOUT_MAX: number, PRICE_MIN: number, PRICE_MAX: number, HOLD_TO_SELL: number, HOLD_TO_REPORT: number
export const MARKET_COINS: MarketCoin[]
export const REASONS: Record<Reason, string>
export function extOf(name: string): string | null
export function matches(ext: string, bytes: Uint8Array): boolean
export function safeName(name: string): string
export function readItem(raw: unknown): { errors: Partial<Record<Field, string>> } & ({ item: Draft; field?: undefined; error?: undefined } | { item?: undefined; field: Field; error: string })
export function proofText(job: string, wallet: string, at: number): string
export const jobs: { list(i: Draft): string; open(id: string): string; hide(id: string): string; report(id: string, why: Reason): string; desk(): string }
