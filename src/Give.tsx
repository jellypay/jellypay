import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useConnection, useWallet } from '@solana/wallet-adapter-react'
import Jelly from './Jelly'
import { COIN_SYMBOL } from './launch'
import { cleanInput, showUnits, showUsd, usdToUnits } from './lib/amount'
import { buildCardPayment, getQuote, jumped, roomFor, type Quote } from './lib/cardpay'
import { CHARITIES, GIFT_MAX, GIFT_MIN, GIFT_MIN_LAMPORTS, OUR_GIFTS, type Charity } from './lib/charities'
import { PayError, waitForPayment, type Balances } from './lib/pay'
import { getToken, type Prices, type TokenId } from './lib/tokens'
import { fit, Mark, PayWithJelly, saveCoin, savedCoin, short, TokenPicker, txUrl, useWhileVisible } from './ui'

const SOL = getToken('sol')
const FEES = 5_000_000n

export function CauseIcon({ id }: { id: Charity['id'] }) {
  return (
    <svg className={`cause-icon cause-${id}`} viewBox="0 0 48 48" aria-hidden="true">
      <circle cx="24" cy="24" r="24" />
      {id === 'water' && <><path className="a" d="M24 9c6 8 11 13 11 19.500a11 11 0 0 1-22 0C13 22 18 17 24 9Z" /><path className="c" d="M18.500 29a6 6 0 0 0 5 5.500" /></>}
      {id === 'ocean' && <><path className="a" d="M24 14c2 0 3 1 4 2 5 1 10 5 13 11-5-2-9-1-12 2-2 2-3 3-5 3s-3-1-5-3c-3-3-7-4-12-2 3-6 8-10 13-11 1-1 2-2 4-2Z" /><path className="c" d="M24 32v8M21 20h.1M27 20h.1" /></>}
      {id === 'forest' && <><path className="a" d="M24 8c6 0 10 4 10 9 3 1 5 4 5 7 0 5-4 8-8 8H17c-4 0-8-3-8-8 0-3 2-6 5-7 0-5 4-9 10-9Z" /><path className="c" d="M24 41V22M24 31l6-5M24 28l-5-4" /></>}
      {id === 'dogs' && <><path className="a" d="M15 14c-4-1-8 3-8 10 0 4 2 6 4 6 1 0 2 0 2-1 1 7 5 11 11 11s10-4 11-11c0 1 1 1 2 1 2 0 4-2 4-6 0-7-4-11-8-10-3-2-6-3-9-3s-6 1-9 3Z" /><path className="c" d="M19 23h.1M29 23h.1M24 29v3M20 34c2 1.500 6 1.500 8 0" /></>}
    </svg>
  )
}

/** Who the money can go to, and how to check each one. */
export function CauseList({ details, children }: { details?: boolean; children?: ReactNode }) {
  return (
    <ul className="cause-list">
      {CHARITIES.map((c) => (
        <li key={c.id}><CauseIcon id={c.id} /><div><b>{c.name}</b><p>{c.does}</p>
          {details && <p className="cause-links"><span>{c.registered}</span><a href={c.page} target="_blank" rel="noreferrer">Address on their site</a><a href={`https://solscan.io/account/${c.sol}`} target="_blank" rel="noreferrer" aria-label={`${c.name} wallet on Solscan`}>{short(c.sol)}</a></p>}</div></li>
      ))}
      {children}
    </ul>
  )
}

interface Shared { prices: Prices; balances: Balances | null; openWallet: () => void; onGiven: (g: { charity: Charity; units: bigint; signature: string; state: 'confirmed' | 'unknown' }) => void }
interface Given { charity: Charity; dollars: string; units: bigint; signature: string; state: 'confirmed' | 'unknown' }

export default function Give({ prices, balances, openWallet, onGiven }: Shared) {
  const { connection } = useConnection()
  const { publicKey, sendTransaction } = useWallet()
  const [charity, setCharity] = useState(CHARITIES[0])
  const [value, setValue] = useState('5')
  const [token, setToken] = useState<TokenId>(savedCoin)
  const [choosing, setChoosing] = useState(false)
  const [quote, setQuote] = useState<Quote | null>(null)
  const [quoteError, setQuoteError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [tried, setTried] = useState(false)
  const [given, setGiven] = useState<Given | null>(null)
  const lock = useRef(false), wanted = useRef(0), amountRef = useRef<HTMLInputElement>(null)
  const t = getToken(token), price = prices[token], solPrice = prices.sol, n = Number(value)
  const units = solPrice ? usdToUnits(value, solPrice, SOL.decimals) : null
  const amountError = !n ? 'Enter an amount.' : n < GIFT_MIN ? `The smallest gift is $${GIFT_MIN}.` : n > GIFT_MAX ? `The biggest gift is $${GIFT_MAX.toLocaleString('en-US')} at a time.`
    : units && units < GIFT_MIN_LAMPORTS ? 'That’s too small to reach them safely. Give a little more.' : null

  const ask = useCallback((lamports: bigint, sol: number) => getQuote(getToken(token), lamports, price, undefined, { token: SOL, price: sol }), [token, price])
  const refresh = async () => {
    if (lock.current || !publicKey || amountError || !units || !solPrice || !price) return
    const mine = ++wanted.current
    try { const q = await ask(units, solPrice); if (mine === wanted.current) { setQuote(q); setQuoteError(null) } }
    catch (e) { if (mine === wanted.current) { setQuote(null); setQuoteError(e instanceof PayError ? e.message : 'Couldn’t get a price. Try again in a moment.') } }
  }
  const latest = useRef(refresh)
  latest.current = refresh
  const priced = !!price && !!solPrice
  // Wait until they stop typing, then ask what it will take.
  useEffect(() => { wanted.current++; setQuote(null); setQuoteError(null); const id = setTimeout(() => void latest.current(), 400); return () => clearTimeout(id) }, [token, value, publicKey, priced])
  useWhileVisible(() => { if (quote || quoteError) void refresh() }, 15_000)

  const roughly = price ? usdToUnits(value, price, t.decimals) : null
  const spend = quote?.spend ?? roughly
  const lacking = !!publicKey && !!balances && !!spend && !amountError && balances[token] < spend + (token === 'sol' ? FEES : 0n)

  const give = async () => {
    setTried(true); setError(null)
    if (amountError) return amountRef.current?.focus()
    if (!publicKey) return openWallet()
    if (lock.current || !quote || !units || !solPrice) return
    lock.current = true
    let asked = false
    try {
      setBusy('Checking the price…')
      const goal = { token: SOL, price: solPrice }
      const fresh = await ask(units, solPrice)
      if (jumped(fresh, quote)) { setQuote(fresh); throw new PayError('The price just went up. Check the new amount, then give.') }
      const { tx, lastValidBlockHeight, quote: used } = await buildCardPayment(connection, { from: publicKey, to: charity.sol, units, quote: fresh, price, goal })
      if (jumped(used, quote)) { setQuote(used); throw new PayError('The price just went up. Check the new amount, then give.') }
      setBusy('Approve in your wallet…')
      asked = true
      const signature = await sendTransaction(tx, connection)
      setBusy('Confirming…')
      const state = await waitForPayment(connection, signature, lastValidBlockHeight)
      if (state === 'failed') setError('The price moved while you were paying, so Solana cancelled it. Your coins are still in your wallet. Try again.')
      else { setGiven({ charity, dollars: value, units, signature, state }); onGiven({ charity, units, signature, state }) }
    } catch (e) {
      const msg = e instanceof Error ? e.message : ''
      if (e instanceof PayError) setError(msg)
      else if (/reject|denied|cancel/i.test(msg)) setError('You declined the payment in your wallet. Nothing was sent.')
      else setError(asked ? 'Couldn’t tell if the payment went through. Check your wallet’s recent activity before you try again.' : 'Couldn’t set up the payment. Nothing was sent. Try again.')
    } finally { lock.current = false; setBusy(null) }
  }

  return (
    <>
      <main className="hero compact">
        <div className="pitch"><h1>Give some jelly</h1><p>Pay a charity with any coin in your wallet. It turns into SOL and goes straight to them. JellyPay takes nothing.</p></div>
        {given ? (
          <div className="stage">
            <Jelly nudge={given.signature}><p className="amount-text"><span>{showUsd(Number(given.dollars))}</span><small>{given.charity.name}</small></p></Jelly>
            <div className="panel done" role="status">
              <h2>{given.state === 'confirmed' ? 'Thank you' : 'Still confirming'}</h2>
              <p>{given.state === 'confirmed' ? `${showUnits(given.units, 9)} SOL is now with ${given.charity.name}.` : 'Your wallet sent this, but Solana hasn’t confirmed it yet. Check the transaction before giving again.'}</p>
              <a className="button" href={txUrl(given.signature)} target="_blank" rel="noreferrer">View transaction</a>
              <p className="hint">Need a tax receipt? Send <a href={given.charity.page} target="_blank" rel="noreferrer">the charity</a> your transaction link.</p>
              <button type="button" className="quiet" onClick={() => { setGiven(null); setTried(false) }}>Give again</button>
            </div>
          </div>
        ) : (
          <form className="stage" noValidate onSubmit={(e) => { e.preventDefault(); void give() }}>
            <Jelly nudge={value + charity.id}>
              <label className="amount" data-long={value.length > 6 ? 2 : value.length > 4 ? 1 : 0} style={fit(value)}><span className="sr">Gift in dollars</span><i>$</i>
                <span className="grow" data-value={value || '0'}><input ref={amountRef} inputMode="decimal" autoComplete="off" placeholder="0" size={1} value={value} disabled={!!busy} aria-invalid={tried && !!amountError} aria-describedby="gift-help" onChange={(e) => { setError(null); setValue(cleanInput(e.target.value, 2).slice(0, 8)) }} /></span></label>
            </Jelly>
            <div className="panel">
              <fieldset className="causes" disabled={!!busy}><legend className="sr">Charity</legend>
                {CHARITIES.map((c) => <label key={c.id} className={c.id === charity.id ? 'on' : ''}><input type="radio" name="charity" checked={c.id === charity.id} onChange={() => { setCharity(c); setError(null) }} /><CauseIcon id={c.id} /><span><b>{c.name}</b><small>{c.does}</small></span></label>)}
              </fieldset>
              <div className="modes thirds" role="group" aria-label="Gift amount">{['5', '10', '25'].map((v) => <button type="button" key={v} aria-pressed={value === v} disabled={!!busy} onClick={() => { setError(null); setValue(v) }}>${v}</button>)}</div>
              <p id="gift-help" className="field-error" role="alert">{(tried || n > GIFT_MAX) && amountError}</p>
              {choosing ? <TokenPicker value={token} onChange={(x) => { setToken(x as TokenId); saveCoin(x as TokenId); setChoosing(false); setError(null) }} balances={balances} prices={prices} /> : (
                <button type="button" className="coin-row" disabled={!!busy} onClick={() => setChoosing(true)}>
                  <Mark id={token} /><span><b>{spend && !amountError ? `${showUnits(spend, t.decimals)} ${t.symbol}` : t.symbol}</b>
                    <small>{!price ? 'No price yet' : balances ? `${showUnits(balances[token], t.decimals)} available` : 'At the live price'}</small></span><u>Change</u>
                </button>
              )}
              {quoteError && !lacking && <p className="alert" role="alert">{quoteError}</p>}
              {lacking && <p className="alert">{token === 'sol' ? 'You need this much SOL plus a little for Solana’s fees.' : `You don’t have enough ${t.symbol} for this.`} Pick another coin or a smaller gift.</p>}
              {error && <p className="alert" role="alert">{error}</p>}
              <PayWithJelly disabled={!!busy || (!!publicKey && !amountError && (!quote || lacking))}>{busy ?? undefined}</PayWithJelly>
              <p className="hint">{token === 'sol' ? 'This is a real payment and can’t be reversed.' : `We swap about ${roomFor(t)}% extra so the gift can’t fall short. Any change stays in your wallet as SOL. Payments can’t be reversed.`}</p>
            </div>
          </form>
        )}
      </main>
      <div className="sheet-white">
        <section className="cause-check">
          <div><h2>Check them yourself</h2><p>All four are registered charities, and we copied each address from the charity’s own website. They haven’t partnered with JellyPay or approved it.</p></div>
          <CauseList details />
        </section>
        <Pledge />
      </div>
    </>
  )
}

export function Pledge() {
  return (
    <section className="pledge" id="pledge">
      <div className="half" aria-hidden="true"><span>50%</span></div>
      <div><h2>Half our creator fees go to them too</h2>
        <p>The JellyPay team will give 50% of the creator fees it earns from {COIN_SYMBOL} to these charities. Every gift will be listed here with its receipt on Solana.</p>
        {OUR_GIFTS.length > 0 ? <ul>{OUR_GIFTS.map((g) => <li key={g.signature}><b>{g.sol} SOL</b><span>{CHARITIES.find((c) => c.id === g.charity)!.name}, {g.date}</span><a href={txUrl(g.signature)} target="_blank" rel="noreferrer">Receipt</a></li>)}</ul>
          : <p><b>The first gift will show up here.</b></p>}</div>
    </section>
  )
}
