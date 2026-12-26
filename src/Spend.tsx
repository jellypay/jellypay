import { useCallback, useEffect, useRef, useState } from 'react'
import { useConnection, useWallet } from '@solana/wallet-adapter-react'
import Jelly from './Jelly'
import { cleanInput, showUnits, showUsd } from './lib/amount'
import { buildCardPayment, getQuote, jumped, quoteDollars, roomFor, type Quote } from './lib/cardpay'
import { cardById, CARDS, placeOrder, readOrder, type Card, type CardStatus, type Order } from './lib/cards'
import { PayError, waitForPayment, type Balances } from './lib/pay'
import { getToken, type Prices, type TokenId } from './lib/tokens'
import { useCards, type Bought } from './store'
import { CopyButton, fit, Mark, PayWithJelly, saveCoin, savedCoin, TokenPicker, txUrl, useWhileVisible } from './ui'

const TERMS = 'https://www.bitrefill.com/terms/'
const MINUTE = 60_000
const messageOf = (e: unknown, fallback: string) => (e instanceof PayError ? e.message : fallback)

export function CardArt({ card, value }: { card: Card; value?: string }) {
  return (
    <span className={`card-art art-${card.icon}`}>
      <svg viewBox="0 0 64 64" aria-hidden="true">
        {card.icon === 'taco' && <><path className="a" d="M10 38c2-6 5-7 8-5 2-5 7-6 10-2 3-5 9-4 11 1 4-3 8-1 9 3 4-1 6 1 7 5v6H10Z" /><path className="b" d="M4 50C4 32 16 20 32 20s28 12 28 30c0 3-2 4-5 4H9c-3 0-5-1-5-4Z" /><path className="c" d="M19 40h.1M31 33h.1M43 41h.1M27 46h.1M37 47h.1" /></>}
        {card.icon === 'bag' && <><path className="c line" d="M23 22v-5a9 9 0 0 1 18 0v5" /><path className="b" d="M11 21h42l4 33c0 3-2 5-5 5H12c-3 0-5-2-5-5Z" /><path className="a" d="M22 37a10 10 0 0 0 20 0Z" /></>}
        {card.icon === 'cup' && <><path className="b" d="M15 20h34l-4 35c0 3-2 4-5 4H24c-3 0-5-1-5-4Z" /><path className="a" d="M17 31h30l-1.700 15H18.700Z" /><path className="c" d="M11 14c0-2 1-3 3-3h3l2-5h26l2 5h3c2 0 3 1 3 3v5H11Z" /></>}
      </svg>
      <b>{card.name}</b>{value && <i>{value}</i>}
    </span>
  )
}

const LINES: Record<Exclude<CardStatus['state'], 'ready'>, [string, string]> = {
  unpaid: ['Payment sent', 'Waiting for the store to see it. This usually takes under a minute.'],
  working: ['Getting your code', 'The store has your payment and is making the card.'],
  review: ['The store is checking this order', 'Bitrefill holds some orders for review. It may email you, or you can ask on the order page.'],
  retrying: ['The card is delayed', 'The store will keep trying for up to 4 days. You can ask for a refund on the order page instead.'],
  problem: ['The store couldn’t make this card', 'Open the order page to ask Bitrefill for your money back.'],
  refunded: ['Refunded', 'The store sent your money back.'],
}
const FINAL = ['ready', 'refunded', 'problem', 'review']

/** One card after paying: waiting for its code, then the code. */
function Receipt({ bought, onState, onAgain }: { bought: Bought; onState: (id: string, state: CardStatus['state']) => void; onAgain: () => void }) {
  const card = cardById(bought.card)!
  const [status, setStatus] = useState<CardStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const asking = useRef(false), asked = useRef(0)
  const state = status?.state ?? 'unpaid'
  const lost = state === 'unpaid' && Date.now() > bought.expires + 15 * MINUTE
  const look = async () => {
    // The store asks for at least ten seconds between checks. Slow orders are checked less often.
    if (asking.current || Date.now() - asked.current < (Date.now() - bought.at > 5 * MINUTE ? 30_000 : 9_500)) return
    asking.current = true; asked.current = Date.now()
    try {
      const s = await readOrder(bought)
      setStatus(s); setError(null); onState(bought.id, s.state)
    } catch (e) { setError(messageOf(e, 'Couldn’t check on your card.')) } finally { asking.current = false }
  }
  useWhileVisible(look, 2000, !status || (!FINAL.includes(state) && !lost))

  const [title, line] = state === 'ready' ? ['Your card is ready', card.how]
    : lost ? ['No payment arrived for this order', 'If your wallet shows one, open the order page and ask Bitrefill for a refund.'] : status || !error ? LINES[state] : ['Payment sent', 'Your order is saved in this browser.']
  return (
    <div className="stage sheet">
      <Jelly nudge={state}><p className="amount-text"><span>${bought.value}</span><small>{card.name}</small></p></Jelly>
      <div className="panel done" role="status">
        <h2>{title}</h2>
        <p>{line}</p>
        {state === 'ready' && <>
          {status!.code && <div className="code"><code>{status!.code}</code>{status!.pin && <p>PIN <b>{status!.pin}</b></p>}</div>}
          {status!.code ? <CopyButton text={status!.code} label="Copy code" className="button" /> : null}
          {status!.link && <a className={status!.code ? 'button ghost' : 'button'} href={status!.link} target="_blank" rel="noreferrer">Open your card</a>}
          {!status!.code && !status!.link && <p>Your code is on the order page.</p>}
        </>}
        {state !== 'ready' && !lost && !FINAL.includes(state) && <div className="wait" aria-hidden="true"><i /><i /><i /></div>}
        {error && <p className="alert">{error} We’ll keep checking.</p>}
        {status?.page && <a className={state === 'ready' ? 'quiet' : 'button ghost'} href={status.page} target="_blank" rel="noreferrer">Open the order page</a>}
        <p className="hint">{state === 'ready' ? 'Anyone who sees this code can spend it.' : bought.signature ? <a href={txUrl(bought.signature)} target="_blank" rel="noreferrer">View your payment on Solana</a> : null}</p>
        <button type="button" className="quiet" onClick={onAgain}>Buy another card</button>
      </div>
    </div>
  )
}

interface Shared { prices: Prices; balances: Balances | null; openWallet: () => void; onPaid: () => void }

/** The order is placed and its price is fixed. Pick a coin and approve. */
function Checkout({ order, card, value, email, prices, balances, openWallet, onBought, onBack }: Shared & { order: Order; card: Card; value: string; email: string; onBought: (b: Bought, before: boolean) => void; onBack: () => void }) {
  const { connection } = useConnection()
  const { publicKey, sendTransaction } = useWallet()
  const [token, setToken] = useState<TokenId>(savedCoin)
  const [choosing, setChoosing] = useState(false)
  const [quote, setQuote] = useState<Quote | null>(null)
  const [quoteError, setQuoteError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const lock = useRef(false), wanted = useRef(0)
  const t = getToken(token), units = BigInt(order.units), price = prices[token]
  const [late, setLate] = useState(false)

  const refresh = useCallback(async () => {
    const mine = ++wanted.current
    try {
      const q = await getQuote(getToken(token), units, price)
      if (mine === wanted.current) { setQuote(q); setQuoteError(null) }
    } catch (e) { if (mine === wanted.current) { setQuote(null); setQuoteError(messageOf(e, 'Couldn’t get a price. Try again in a moment.')) } }
  }, [token, units, price])
  const hasPrice = !!price
  useEffect(() => { setQuote(null); setQuoteError(null) }, [token])
  useWhileVisible(() => { setLate(Date.now() > order.expires); if (!lock.current && (hasPrice || token === 'usdc') && !late) void refresh() }, 15_000, true)
  useEffect(() => { if (hasPrice || token === 'usdc') void refresh() }, [token, hasPrice]) // eslint-disable-line

  const lacking = !!balances && !!quote && balances[token] < quote.spend + (token === 'sol' ? 5_000_000n : 0n)
  const pay = async () => {
    if (!publicKey || !quote || lock.current) return
    lock.current = true
    setError(null)
    const base: Bought = { id: order.id, secret: order.secret, expires: order.expires, card: card.id, value, at: Date.now(), owner: publicKey.toBase58() }
    let asked = false
    try {
      setBusy('Checking the price…')
      const fresh = await getQuote(t, units, price)
      if (jumped(fresh, quote)) { setQuote(fresh); throw new PayError('The price just went up. Check the new amount, then pay.') }
      const { tx, lastValidBlockHeight, quote: used } = await buildCardPayment(connection, { from: publicKey, to: order.to, units, quote: fresh, price })
      if (jumped(used, quote)) { setQuote(used); throw new PayError('The price just went up. Check the new amount, then pay.') }
      setBusy('Approve in your wallet…')
      onBought(base, true) // Kept before the money moves, so closing the page can't lose the card.
      asked = true
      const signature = await sendTransaction(tx, connection)
      const bought = { ...base, at: Date.now(), signature }
      onBought(bought, true)
      setBusy('Confirming…')
      if ((await waitForPayment(connection, signature, lastValidBlockHeight)) === 'failed') {
        onBought(base, true)
        setError('The price moved while you were paying, so Solana cancelled it. Your coins are still in your wallet. Try again.')
      } else onBought(bought, false)
    } catch (e) {
      const msg = e instanceof Error ? e.message : ''
      if (e instanceof PayError) setError(msg)
      else if (/reject|denied|cancel/i.test(msg)) setError('You declined the payment in your wallet. Nothing was sent.')
      else setError(asked ? 'Couldn’t tell if the payment went through. Check your wallet’s recent activity before you try again.' : 'Couldn’t set up the payment. Nothing was sent. Try again.')
    } finally { lock.current = false; setBusy(null) }
  }

  const dollars = quote && quoteDollars(quote, price)
  return (
    <div className="stage sheet">
      <Jelly nudge={token}><p className="amount-text"><span>${value}</span><small>{card.name}</small></p></Jelly>
      <div className="panel">
        <dl className="rows">
          <div><dt>Card</dt><dd>{card.name}, ${value}</dd></div>
          <div><dt>Price</dt><dd>{showUsd(Number(units) / 1e6)}</dd></div>
          <div><dt>Sold by</dt><dd>Bitrefill</dd></div>
          <div><dt>Receipt to</dt><dd>{email}</dd></div>
        </dl>
        {choosing ? <TokenPicker value={token} onChange={(x) => { setToken(x as TokenId); saveCoin(x as TokenId); setChoosing(false); setError(null) }} balances={balances} prices={prices} /> : (
          <button type="button" className="coin-row" disabled={!!busy} onClick={() => setChoosing(true)}>
            <Mark id={token} /><span><b>{quote ? `${showUnits(quote.spend, t.decimals)} ${t.symbol}` : t.symbol}</b>
              <small>{!quote ? quoteError ? 'No price' : 'Getting the price…' : `${dollars ? `About ${showUsd(dollars)}` : 'At the live price'}${balances ? `, ${showUnits(balances[token], t.decimals)} available` : ''}`}</small></span><u>Change</u>
          </button>
        )}
        {quoteError && !quote && <p className="alert" role="alert">{quoteError}</p>}
        {lacking && <p className="alert">{token === 'sol' ? 'You need this much SOL plus about 0.005 for Solana’s fees.' : `You don’t have enough ${t.symbol} for this.`} Pick another coin.</p>}
        {error && <p className="alert" role="alert">{error}</p>}
        {late ? <><p className="alert">This price ran out. Go back to get a new one.</p><button type="button" className="button" onClick={onBack}>Get a new price</button></> : (
          <PayWithJelly disabled={!!busy || (!!publicKey && (!quote || lacking))} onClick={() => (publicKey ? void pay() : openWallet())}>{busy ?? undefined}</PayWithJelly>
        )}
        <p className="hint">{token === 'usdc' ? 'Solana’s fees are about 0.002 SOL.' : `We swap about ${roomFor(t)}% extra so the payment can’t fall short. Any change stays in your wallet as USDC. Solana’s fees are about 0.002 SOL.`}</p>
        <button type="button" className="quiet" disabled={!!busy} onClick={onBack}>Change the card</button>
      </div>
    </div>
  )
}

export default function Spend(p: Shared) {
  const { publicKey } = useWallet()
  const { cards, change } = useCards()
  const [card, setCard] = useState<Card>(CARDS[0])
  const [value, setValue] = useState(String(CARDS[0].picks[0]))
  const [email, setEmail] = useState('')
  const [agreed, setAgreed] = useState(false)
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [order, setOrder] = useState<Order | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const amountRef = useRef<HTMLInputElement>(null)
  const owner = publicKey?.toBase58()
  const opened = cards.find((c) => c.id === openId)

  const setState = useCallback((id: string, state: CardStatus['state']) => change((all) => all.map((c) => (c.id === id ? { ...c, state } : c))), [change])
  // An order with no signature may still have been paid, if the page closed at the wrong moment. Ask once.
  const checked = useRef(new Set<string>())
  useEffect(() => {
    for (const c of cards) if (!c.signature && (!c.state || c.state === 'unpaid') && c.id !== order?.id && !checked.current.has(c.id)) {
      checked.current.add(c.id)
      if (checked.current.size <= 3) readOrder(c).then((s) => (s.state === 'unpaid' && Date.now() > c.expires + 15 * MINUTE ? change((all) => all.filter((x) => x.id !== c.id)) : setState(c.id, s.state))).catch(() => {})
    }
  }, [cards, order, change, setState])

  const n = Number(value), emailOk = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(email.trim())
  const amountError = !n ? 'Enter an amount.' : n < card.min ? `${card.name} cards start at $${card.min}.` : n > card.max ? `${card.name} cards go up to $${card.max}.` : null
  const pick = (c: Card) => { setCard(c); setError(null); if (!(n >= c.min && n <= c.max)) setValue(String(c.picks[0])) }
  const next = async () => {
    setTried(true); setError(null)
    if (amountError) return amountRef.current?.focus()
    if (!emailOk) return document.getElementById('email')?.focus()
    if (!agreed) return document.getElementById('agree')?.focus()
    setBusy(true)
    try { setOrder(await placeOrder(card.id, n, email.trim())); setTried(false) } catch (e) { setError(messageOf(e, 'Couldn’t start the order. Try again.')) } finally { setBusy(false) }
  }
  const again = () => { setOpenId(null); setOrder(null); setTried(false); scrollTo({ top: 0 }) }
  const shown = String(+n.toFixed(2)).replace(/(\.\d)$/, '$10')
  const mine = cards.filter((c) => c.owner === owner && (c.signature || (c.state && c.state !== 'unpaid')))

  return (
    <>
      <main className="hero compact">
        <div className="pitch"><h1>Lunch, paid in jelly</h1><p>Pick a shop, pay with the jelly in your wallet, and get the gift card code on this page. Cards work in the US only.</p></div>
        {opened ? <Receipt key={opened.id} bought={opened} onState={setState} onAgain={again} />
          : order ? <Checkout order={order} card={card} value={shown} email={email.trim()} {...p} onBack={() => setOrder(null)}
            onBought={(b, before) => {
              change((all) => [b, ...all.filter((c) => c.id !== b.id)])
              if (!before) { setOpenId(b.id); setOrder(null); p.onPaid() }
            }} />
          : (
            <form className="stage" noValidate onSubmit={(e) => { e.preventDefault(); void next() }}>
              <Jelly nudge={value + card.id}>
                <label className="amount" data-long={value.length > 5 ? 1 : 0} style={fit(value)}><span className="sr">Card value in dollars</span><i>$</i>
                  <span className="grow" data-value={value || '0'}><input ref={amountRef} inputMode="decimal" autoComplete="off" placeholder="0" size={1} value={value} disabled={busy} aria-invalid={tried && !!amountError} aria-describedby="card-help" onChange={(e) => { setError(null); setValue(cleanInput(e.target.value, 2).slice(0, 6)) }} /></span></label>
              </Jelly>
              <div className="panel">
                <fieldset className="shops" disabled={busy}><legend className="sr">Shop</legend>
                  {CARDS.map((c) => <label key={c.id} className={c.id === card.id ? 'on' : ''}><input type="radio" name="card" checked={c.id === card.id} onChange={() => pick(c)} /><CardArt card={c} /></label>)}
                </fieldset>
                <div className="modes thirds" role="group" aria-label="Card value">{card.picks.map((v) => <button type="button" key={v} aria-pressed={n === v} disabled={busy} onClick={() => { setError(null); setValue(String(v)) }}>${v}</button>)}</div>
                <p id="card-help" className="field-error" role="alert">{(tried || n > card.max) && amountError}</p>
                <div className="field"><label htmlFor="email">Email <small>for the store’s receipt</small></label>
                  <input id="email" type="email" autoComplete="email" value={email} disabled={busy} aria-invalid={tried && !emailOk} aria-describedby="email-help" onChange={(e) => { setError(null); setEmail(e.target.value) }} />
                  <p id="email-help" className="field-error" role="alert">{tried && !emailOk && 'Enter a full email address.'}</p></div>
                <label className="agree"><input id="agree" type="checkbox" checked={agreed} disabled={busy} aria-invalid={tried && !agreed} onChange={(e) => setAgreed(e.target.checked)} />
                  <span>I agree to <a href={TERMS} target="_blank" rel="noreferrer">Bitrefill’s terms</a>. It sells the card, and opened cards can’t be refunded.</span></label>
                {tried && !agreed && <p className="field-error" role="alert">Agree to the terms to go on.</p>}
                {error && <p className="alert" role="alert">{error}</p>}
                <button className="button" disabled={busy}>{busy ? 'Getting the price…' : `Get a ${amountError ? '' : `$${shown} `}${card.name} card`}</button>
              </div>
            </form>
          )}
      </main>
      {mine.length > 0 && !opened && (
        <div className="bought"><section className="activity"><h2>Your cards</h2>
          <ul>{mine.map((c) => { const k = cardById(c.card); return k && (
            <li key={c.id}><CardArt card={k} /><div><b>{k.name}, ${c.value}</b><span>{new Date(c.at).toLocaleDateString()}</span></div>
              <div className="end"><b className={c.state === 'ready' ? 'is-paid' : c.state === 'problem' ? 'is-short' : ''}>{c.state === 'ready' ? 'Ready' : c.state === 'refunded' ? 'Refunded' : c.state === 'problem' ? 'Problem' : c.state === 'review' ? 'In review' : 'On its way'}</b>
                <button type="button" className="quiet" onClick={() => { setOrder(null); setOpenId(c.id); scrollTo({ top: 0 }) }}>{c.state === 'ready' ? 'Show code' : 'Open'}</button></div></li>) })}</ul>
          <p className="hint">Kept in this browser only. Anyone who can use this browser can open them.</p></section></div>
      )}
    </>
  )
}
