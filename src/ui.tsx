import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { COIN } from './launch'
import { showPrice, showUnits } from './lib/amount'
import { symbolOf, type Balances } from './lib/pay'
import { getToken, TOKENS, type Prices, type TokenId } from './lib/tokens'

/** How wide an amount is in this typeface, dollar sign included, so .amount can shrink until all of it shows. */
export const fit = (typed: string) => ({ '--w': [...(typed || '0')].reduce((w, c) => w + (c === '.' ? 0.31 : 0.69), 0.66).toFixed(2) }) as CSSProperties

/** The invisible joiners stop an address breaking across two lines. */
export const short = (a: string) => `${a.slice(0, 4)}\u2060…\u2060${a.slice(-4)}`
export const txUrl = (s: string) => `https://solscan.io/tx/${s}`

/** The coin people pay with unless they pick another, like a default card. */
const COIN_KEY = 'jellypay.coin'
export const savedCoin = (): TokenId => TOKENS.find((t) => t.id === localStorage.getItem(COIN_KEY))?.id ?? 'jelly'
export const saveCoin = (id: TokenId) => localStorage.setItem(COIN_KEY, id)

/** Sends the form it is in, unless it is given something else to do. */
export function PayWithJelly({ disabled, onClick, children = 'Pay with Jelly' }: { disabled?: boolean; onClick?: () => void; children?: ReactNode }) {
  return (
    <button type={onClick ? 'button' : 'submit'} className="button jelly-button" disabled={disabled} onClick={onClick}>
      <svg width="26" height="24" viewBox="8 10 48 40" aria-hidden="true"><path fill="#ff5c93" d="M10 43C10 22 19 12 32 12s22 10 22 31c0 5-7.300 5-7.300 0 0 5-7.300 5-7.300 0 0 5-7.400 5-7.400 0 0 5-7.300 5-7.300 0 0 5-7.400 5-7.400 0 0 5-7.300 5-7.300 0Z" /></svg>
      {children}
    </button>
  )
}

export function Mark({ id }: { id: TokenId | 'any' }) {
  return (
    <svg className={`mark mark-${id}`} viewBox="0 0 32 32" aria-hidden="true">
      <circle cx="16" cy="16" r="16" />
      {(id === 'jelly' || (COIN && id === 'jellypay')) && <path fill={id === 'jelly' ? undefined : '#ff5c93'} d="M7 21C7 12 11 8 16 8s9 4 9 13c0 3-4.500 3-4.500 0 0 3-4.500 3-4.500 0 0 3-4.500 3-4.500 0 0 3-4.500 3-4.500 0Z" />}
      {id === 'jellyt' && <path fillRule="evenodd" d="M8 8h16v12H8Zm3 3v6h10v-6ZM7 22h18v3H7Z" />}
      {id === 'sol' && <path d="M11 9h13l-3 3H8Zm-3 5.500h13l3 3H11Zm3 5.500h13l-3 3H8Z" />}
      {id === 'usdc' && <text x="16" y="22.500" textAnchor="middle">$</text>}
      {id === 'any' && <path d="M9 14.500a1.500 1.500 0 1 1 0 3 1.500 1.500 0 0 1 0-3Zm7 0a1.500 1.500 0 1 1 0 3 1.500 1.500 0 0 1 0-3Zm7 0a1.500 1.500 0 1 1 0 3 1.500 1.500 0 0 1 0-3Z" />}
    </svg>
  )
}

export function CopyButton({ text, label = 'Copy', className = 'quiet' }: { text: string; label?: string; className?: string }) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle')
  return (
    <button type="button" className={className} onClick={async () => {
      try { await navigator.clipboard.writeText(text); setState('done') } catch { setState('failed') }
      setTimeout(() => setState('idle'), 1800)
    }}>{state === 'done' ? 'Copied' : state === 'failed' ? 'Couldn’t copy' : label}</button>
  )
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal() }, [])
  return (
    <dialog ref={ref} aria-labelledby="dialog-title" onClose={onClose} onClick={(e) => e.target === ref.current && ref.current?.close()}>
      <div className="dialog-body">
        <header><h2 id="dialog-title">{title}</h2><button type="button" className="quiet" onClick={() => ref.current?.close()}>Close</button></header>
        {children}
      </div>
    </dialog>
  )
}

export function TokenPicker({ value, onChange, balances, prices, allowAny }: {
  value: TokenId | 'any'; onChange: (t: TokenId | 'any') => void; balances: Balances | null; prices: Prices; allowAny?: boolean
}) {
  const options = [...(allowAny ? (['any'] as const) : []), ...TOKENS.map((t) => t.id)]
  return (
    <fieldset className="tokens">
      <legend>{allowAny ? 'Get paid in' : 'Pay with'}</legend>
      <div>{options.map((id) => (
        <label key={id} className={value === id ? 'on' : ''}>
          <input type="radio" name="token" checked={value === id} onChange={() => onChange(id)}
            onClick={() => { if (value === id) onChange(id) /* Tapping the current coin keeps it and closes the list. */ }} />
          <Mark id={id} />
          <span><b>{id === 'any' ? 'Any of these' : symbolOf(id)}</b>
            <small>{id === 'any' ? 'They choose' : balances && !allowAny ? `${showUnits(balances[id], getToken(id).decimals)} available` : prices[id] ? showPrice(prices[id]) : getToken(id).name}</small></span>
        </label>
      ))}</div>
    </fieldset>
  )
}

/** Runs now, on a timer while the page is visible, and as soon as someone comes back to it. */
export function useWhileVisible(run: () => void, ms: number, on = true) {
  const latest = useRef(run)
  latest.current = run
  useEffect(() => {
    if (!on) return
    const f = () => { if (!document.hidden) latest.current() }
    f()
    const id = setInterval(f, ms)
    document.addEventListener('visibilitychange', f)
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', f) }
  }, [ms, on])
}
