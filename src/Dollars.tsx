import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useConnection, useWallet } from '@solana/wallet-adapter-react'
import Jelly from './Jelly'
import { X_HANDLE } from './launch'
import { cleanInput, showUnits, showUsd } from './lib/amount'
import { buildSwap, getQuote, jumped, quoteDollars, roomFor, type Quote } from './lib/cardpay'
import {
  buildDollarPayment, checkTerms, costUnits, DollarError, emailOk, feeCents, getTerms, LASO, LASO_HELP, LASO_TERMS, LIMITS, nameOk, payLaso, phoneOk,
  readAccount, readCard, readIdCheck, readPayout, sealPayment, settled, signIn, takeBack, toCents, type Kind, type Paid, type PayoutState, type Person, type StoreCard,
} from './lib/dollars'
import { PayError, waitForPayment, type Balances } from './lib/pay'
import { getToken, type Prices, type TokenId } from './lib/tokens'
import { useDollars, type DollarOrder } from './store'
import { CopyButton, fit, Mark, PayWithJelly, saveCoin, savedCoin, TokenPicker, txUrl, useWhileVisible } from './ui'

const money = (cents: number) => showUsd(cents / 100)
const messageOf = (e: unknown, fallback: string) => (e instanceof PayError ? e.message : fallback)
const declined = (e: unknown) => /reject|denied|cancel|declin/i.test(e instanceof Error ? e.message : '')

/** Sign-ins last an hour. They stay in memory, so closing the page signs out. */
const sessions = new Map<string, { token: string; until: number }>()
const keep = (owner: string, token?: string) => { if (token) sessions.set(owner, { token, until: Date.now() + 55 * 60_000 }) }
const sessionOf = (owner?: string) => { const s = owner ? sessions.get(owner) : undefined; return s && s.until > Date.now() ? s.token : undefined }

function useSignIn() {
  const { publicKey, signMessage } = useWallet()
  return useCallback(async () => {
    const owner = publicKey?.toBase58()
    if (!owner) throw new PayError('Connect your wallet first.')
    const now = sessionOf(owner)
    if (now) return now
    if (!signMessage) throw new PayError('This wallet can’t sign in. Try Phantom, Solflare or Backpack.')
    try {
      const token = await signIn(owner, signMessage)
      keep(owner, token)
      return token
    } catch (e) { throw e instanceof PayError ? e : new PayError(declined(e) ? 'You declined the sign-in in your wallet.' : 'Your wallet couldn’t sign in. Try again.') }
  }, [publicKey, signMessage])
}

interface Shared { prices: Prices; balances: Balances | null; openWallet: () => void; onPaid: () => void }
interface Asked { kind: Kind; cents: number; person?: Person }

/** Picks a coin, swaps it to dollars, and pays. Two approvals, or one when paying in USDC. */
function PayBox({ children, order, ok, onCheck, before, onSave, onDrop, onDone, prices, balances, openWallet, onPaid }: Shared & {
  children: ReactNode; order: Asked; ok: boolean; onCheck: () => boolean; before?: () => Promise<boolean>
  onSave: (o: DollarOrder) => void; onDrop: (id: string) => void; onDone: (o: DollarOrder) => void
}) {
  const { connection } = useConnection()
  const { publicKey, sendTransaction, signTransaction } = useWallet()
  const [token, setToken] = useState<TokenId>(savedCoin)
  const [choosing, setChoosing] = useState(false)
  const [quote, setQuote] = useState<Quote | null>(null)
  const [quoteError, setQuoteError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [step, setStep] = useState(0)
  /** Dollars already swapped for this order and still in the wallet, if the second approval didn't happen. */
  const [ready, setReady] = useState(0n)
  const lock = useRef(false), wanted = useRef(0)
  const owner = publicKey?.toBase58()
  const t = getToken(token), price = prices[token], hasPrice = !!price || token === 'usdc'
  const cost = ok ? costUnits(order.kind, order.cents) : 0n, need = token === 'usdc' ? cost : cost > ready ? cost - ready : 0n

  const refresh = useCallback(async () => {
    const turn = ++wanted.current
    if (!need) return setQuote(null)
    try {
      const q = await getQuote(getToken(token), need, price)
      if (turn === wanted.current) { setQuote(q); setQuoteError(null) }
    } catch (e) { if (turn === wanted.current) { setQuote(null); setQuoteError(messageOf(e, 'Couldn’t get a price. Try again in a moment.')) } }
  }, [token, need, price])
  useEffect(() => {
    wanted.current++; setQuote(null); setQuoteError(null)
    if (!need || !hasPrice) return
    const id = setTimeout(() => { if (!lock.current) void refresh() }, token === 'usdc' ? 0 : 450) // Wait for a pause in the typing.
    return () => clearTimeout(id)
  }, [token, need, hasPrice]) // eslint-disable-line
  useWhileVisible(() => { if (quote && !lock.current) void refresh() }, 15_000)
  useEffect(() => setReady(0n), [owner])

  const lacking = !!balances && !!quote && balances[token] < quote.spend + (token === 'sol' ? 5_000_000n : 0n)
  const swapping = token !== 'usdc' && need > 0n

  const pay = async () => {
    if (!publicKey || !owner) return openWallet()
    if (lock.current || !onCheck()) return
    if (!signTransaction) return setError('This wallet can’t approve this payment. Try Phantom, Solflare or Backpack.')
    if (need > 0n && (!quote || lacking)) return
    lock.current = true
    setError(null)
    let asked: 'swap' | 'pay' | null = null, inWallet = ready
    try {
      setBusy(`Checking with ${LASO}…`)
      if (before && !(await before())) return
      const terms = await getTerms(order)
      checkTerms(terms, order.kind, order.cents, publicKey) // Before the swap, so nobody swaps for something that can't be bought.
      if (swapping) {
        setStep(1)
        const fresh = await getQuote(t, need, price)
        if (jumped(fresh, quote!)) { setQuote(fresh); throw new PayError('The price just went up. Check the new amount, then pay.') }
        const { tx, lastValidBlockHeight, quote: used } = await buildSwap(connection, { from: publicKey, units: need, quote: fresh, price })
        if (jumped(used, quote!)) { setQuote(used); throw new PayError('The price just went up. Check the new amount, then pay.') }
        setBusy('Approve the swap in your wallet…')
        asked = 'swap'
        const signature = await sendTransaction(tx, connection)
        setBusy('Swapping to dollars…')
        const result = await waitForPayment(connection, signature, lastValidBlockHeight)
        if (result === 'failed') throw new PayError('The price moved during the swap, so Solana cancelled it. Your coins are still in your wallet. Try again.')
        if (result === 'unknown') throw new PayError('Couldn’t tell if the swap went through. If your wallet shows new USDC, pick USDC and pay with that.')
        asked = null; inWallet = cost
        setReady(cost); onPaid()
      }
      setStep(2)
      setBusy('Getting the payment ready…')
      let built: Awaited<ReturnType<typeof buildDollarPayment>> | undefined
      // Solana's servers can be a moment behind the swap that just landed.
      for (let i = 0; !built; i++) try { built = await buildDollarPayment(connection, publicKey, terms, order.kind, order.cents) } catch (e) { if (!swapping || i >= 4) throw e; await new Promise((r) => setTimeout(r, 1500)) }
      setBusy('Approve the payment in your wallet…')
      asked = 'pay'
      const signed = await signTransaction(built.tx)
      const record: DollarOrder = {
        id: crypto.randomUUID(), kind: order.kind, cents: order.cents, at: Date.now(), owner, nonce: built.nonce, until: built.lastValidBlockHeight, state: 'paying',
        ...(order.person && { to: `${order.person.first} ${order.person.last}` }),
      }
      onSave(record) // Kept before the money moves, so closing the page can't lose it.
      setBusy('Paying…')
      let paid: Paid
      try { paid = await payLaso(order, sealPayment(terms, signed)) } catch (e) {
        if (e instanceof DollarError && e.code === 'refused') { onDrop(record.id); throw e }
        setBusy('Checking that your money is safe…')
        const found = await settled(connection, publicKey, built.nonce, built.lastValidBlockHeight)
        if (found === 'no') { onDrop(record.id); throw new PayError(`${e instanceof DollarError && e.code !== 'lost' && e.code !== 'down' ? e.message : `${LASO} didn’t answer.`} We checked on Solana, and you weren’t charged.`) }
        paid = found === 'unknown' ? {} : found
      }
      keep(owner, paid.token)
      const { signature, card, link, payout } = paid, arrived = !!(card || link || payout)
      const done: DollarOrder = { ...record, signature, card, link, payout, state: arrived ? 'paid' : signature || paid.token ? 'stuck' : 'paying' }
      setReady(0n)
      onSave(done); onPaid(); onDone(done)
    } catch (e) {
      const kept = inWallet > 0n ? ' Your dollars are in your wallet as USDC, so you only need to approve the payment.' : ''
      if (e instanceof PayError) setError(e.message + (asked === 'swap' ? '' : kept))
      else if (declined(e)) setError(asked === 'pay' ? `You declined the payment in your wallet.${kept || ' Nothing was sent.'}` : 'You declined the swap in your wallet. Nothing was sent.')
      else setError(asked === 'swap' ? 'Couldn’t tell if the swap went through. Check your wallet’s recent activity before you try again.' : `Couldn’t set up the payment, so nothing was paid.${kept || ' Try again.'}`)
    } finally { lock.current = false; setBusy(null); setStep(0) }
  }

  const dollars = quote && quoteDollars(quote, price)
  const tracking = token !== 'usdc' && (step > 0 || ready > 0n), swapped = step === 2 || (step === 0 && cost > 0n && ready >= cost)
  return (
    <>
      {tracking ? (
        <ol className="steps" aria-label="Progress">
          <li data-state={swapped ? 'done' : 'now'}><b>Swap to dollars</b><span>{swapped ? `${showUsd(Number(cost) / 1e6)} is in your wallet as USDC` : `${quote ? `${showUnits(quote.spend, t.decimals)} ` : ''}${t.symbol}`}</span></li>
          <li data-state={swapped ? 'now' : 'next'}><b>Pay {LASO}</b><span>{showUsd(Number(cost) / 1e6)}, and they cover Solana’s fee</span></li>
        </ol>
      ) : choosing ? <TokenPicker value={token} onChange={(x) => { setToken(x as TokenId); if (x !== token) setQuote(null); saveCoin(x as TokenId); setChoosing(false); setError(null) }} balances={balances} prices={prices} /> : (
        <button type="button" className="coin-row" disabled={!!busy} onClick={() => setChoosing(true)}>
          <Mark id={token} /><span><b>{quote ? `${showUnits(quote.spend, t.decimals)} ${t.symbol}` : t.symbol}</b>
            <small>{!ok ? balances ? `${showUnits(balances[token], t.decimals)} available` : 'Pay with this coin' : !quote ? quoteError ? 'No price' : 'Getting the price…' : `${dollars ? `About ${showUsd(dollars)}` : 'At the live price'}${balances ? `, ${showUnits(balances[token], t.decimals)} available` : ''}`}</small></span><u>Change</u>
        </button>
      )}
      {quoteError && !quote && <p className="alert" role="alert">{quoteError}</p>}
      {lacking && <p className="alert">{token === 'sol' ? 'You need this much SOL plus about 0.005 for Solana’s fees.' : `You don’t have enough ${t.symbol} for this.`} Pick another coin.</p>}
      {children}
      {error && <p className="alert" role="alert">{error}</p>}
      <PayWithJelly disabled={!!busy || (!!publicKey && ok && need > 0n && (!quote || lacking))} onClick={() => void pay()}>{busy ?? (tracking && swapped ? 'Finish paying' : undefined)}</PayWithJelly>
      <p className="hint">{token === 'usdc' ? 'One approval in your wallet.' : `You approve twice: a swap, then the payment. We swap about ${roomFor(t)}% extra, and the change stays with you as USDC.`}</p>
    </>
  )
}

function Agree({ agreed, tried, onChange, children }: { agreed: boolean; tried: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <>
      <label className="agree"><input id="agree" type="checkbox" checked={agreed} aria-invalid={tried && !agreed} onChange={(e) => onChange(e.target.checked)} />
        <span>{children} I agree to <a href={LASO_TERMS} target="_blank" rel="noreferrer">{LASO}’s terms</a>.</span></label>
      {tried && !agreed && <p className="field-error" role="alert">Tick this to go on.</p>}
    </>
  )
}

/** People are about to spend real money on something new, so this sits above the pay button. */
const Beta = ({ children }: { children: ReactNode }) => (
  <p className="beta"><b>This is a beta.</b> We’ve tested it without real money, and the first real payments are starting now. {children} {X_HANDLE ? <a href={`https://x.com/${X_HANDLE}`} target="_blank" rel="noreferrer">message us on X</a> : `email ${LASO_HELP}`}.</p>
)

function AmountInput({ value, onChange, label, invalid, inputRef, nudge }: { value: string; onChange: (v: string) => void; label: string; invalid: boolean; inputRef: React.RefObject<HTMLInputElement | null>; nudge: string }) {
  return (
    <Jelly nudge={value + nudge}>
      <label className="amount" data-long={value.length > 5 ? 1 : 0} style={fit(value)}><span className="sr">{label}</span><i>$</i>
        <span className="grow" data-value={value || '0'}><input ref={inputRef} inputMode="decimal" autoComplete="off" placeholder="0" size={1} value={value} aria-invalid={invalid} aria-describedby="amount-help" onChange={(e) => onChange(cleanInput(e.target.value, 2).slice(0, 6))} /></span></label>
    </Jelly>
  )
}

const amountError = (kind: Kind, cents: number, what: string) => {
  const [min, max] = LIMITS[kind]
  return !cents ? 'Enter an amount.' : cents < min * 100 ? `${what} start at $${min}.` : cents > max * 100 ? `${what} go up to $${max} for now.` : null
}

/** Tap any part of the card to copy it. */
function Tap({ text, label, children }: { text: string; label: string; children: ReactNode }) {
  const [done, setDone] = useState(false)
  return <button type="button" className="tap" aria-label={`Copy ${label}`} onClick={async () => { try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1400) } catch { /* The number is on screen to type in. */ } }}>{children}<small aria-live="polite">{done ? 'Copied' : label}</small></button>
}

const CardJelly = () => <svg viewBox="8 10 48 40" aria-hidden="true"><path d="M10 43C10 22 19 12 32 12s22 10 22 31c0 5-7.300 5-7.300 0 0 5-7.300 5-7.300 0 0 5-7.400 5-7.400 0 0 5-7.300 5-7.300 0 0 5-7.400 5-7.400 0 0 5-7.300 5-7.300 0Z" /></svg>

function PayCard({ card }: { card: StoreCard }) {
  const d = card.details!
  return (
    <div className="pay-card">
      <CardJelly />
      <b>{showUsd(d.balance ?? card.dollars)}</b>
      <Tap text={d.number} label="card number"><span className="digits">{d.number.replace(/(\d{4})(?=\d)/g, '$1 ')}</span></Tap>
      <div><Tap text={`${d.month}/${d.year}`} label="expiry"><span>{d.month}/{d.year}</span></Tap><Tap text={d.cvv} label="CVV"><span>{d.cvv}</span></Tap></div>
    </div>
  )
}

const Dots = () => <div className="wait" aria-hidden="true"><i /><i /><i /></div>

/** Money that was paid in but not turned into anything yet, with the way to get it back. */
function Stuck({ balance }: { balance: number }) {
  const { publicKey } = useWallet()
  const signIn = useSignIn()
  const [state, setState] = useState<'idle' | 'busy' | 'sent'>('idle')
  const [error, setError] = useState<string | null>(null)
  const key = useRef(crypto.randomUUID())
  if (state === 'sent') return <p className="hint">On its way to your wallet as USDC. It takes a few minutes.</p>
  return (
    <>
      <p className="alert">{showUsd(balance)} is waiting in your {LASO} balance. You can take it back.</p>
      {error && <p className="alert" role="alert">{error}</p>}
      <button type="button" className="button" disabled={state === 'busy'} onClick={async () => {
        setState('busy'); setError(null)
        try { await takeBack(await signIn(), balance, publicKey!.toBase58(), key.current); setState('sent') } catch (e) { setState('idle'); setError(messageOf(e, 'That didn’t work. Try again.')) }
      }}>{state === 'busy' ? 'Sending it back…' : `Send ${showUsd(balance)} back to my wallet`}</button>
    </>
  )
}

/** One order after paying: the card, the cash link, or how a payout is doing. */
function Receipt({ order, onSave, onDrop, onAgain }: { order: DollarOrder; onSave: (o: DollarOrder) => void; onDrop: (id: string) => void; onAgain: () => void }) {
  const { connection } = useConnection()
  const { publicKey } = useWallet()
  const signIn = useSignIn()
  const [token, setToken] = useState(() => sessionOf(order.owner))
  const [card, setCard] = useState<StoreCard | null>(null)
  const [payout, setPayout] = useState<PayoutState>('moving')
  const [balance, setBalance] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [gone, setGone] = useState(false)
  const asking = useRef(false), since = useRef(Date.now())
  const store = order.kind === 'card', mine = publicKey?.toBase58() === order.owner

  const look = async () => {
    if (asking.current) return
    asking.current = true
    try {
      if (order.state === 'paying') { // The page closed, or the answer got lost. Solana knows.
        const found = mine ? await settled(connection, publicKey!, order.nonce, order.until) : 'unknown'
        if (found === 'no') { setGone(true); onDrop(order.id) } else if (found !== 'unknown') onSave({ ...order, state: 'stuck', signature: found.signature })
      } else if (token && store && order.card) { setCard(await readCard(token, order.card)); setError(null) }
      else if (token && order.payout) {
        const { state } = await readPayout(token, order.payout)
        if (state === 'failed') setBalance((await readAccount(token)).balance)
        setPayout(state); setError(null)
      }
      else if (token && order.state === 'stuck') { // Paid, but no answer came back. It may have worked all the same.
        const { cards, balance: left } = await readAccount(token)
        const match = store && cards.find((c) => Math.round(c.dollars * 100) === order.cents && c.at > order.at - 60_000)
        if (match) onSave({ ...order, state: 'paid', card: match.id }); else setBalance(left)
        setError(null)
      }
    } catch (e) {
      if (e instanceof DollarError && e.code === 'signin') { sessions.delete(order.owner); setToken(undefined) } else setError(messageOf(e, 'Couldn’t check on this.'))
    } finally { asking.current = false }
  }
  const waiting = !gone && (order.state === 'paying' || (!!token && (store && order.card ? !card?.ready : order.payout ? payout === 'moving' || payout === 'delayed' : order.state === 'stuck' && balance === null)))
  useWhileVisible(look, order.payout ? 10_000 : 2500, waiting)
  const slow = waiting && Date.now() - since.current > 45_000

  const locked = !token && order.state !== 'paying' && !order.link
  const [title, line] = gone ? ['You weren’t charged', 'This payment never went through. Your dollars are still in your wallet as USDC.']
    : order.state === 'paying' ? ['Checking your payment', 'Asking Solana if it went through. Don’t pay again yet.']
    : locked ? order.state === 'stuck' ? ['Your payment went through', `The answer from ${LASO} got lost. Sign in with your wallet to see what happened. It’s free and moves nothing.`]
      : [store ? 'Your card is saved' : 'Your payment is saved', 'Sign in with your wallet to see it. Signing in is free and moves nothing.']
    : order.state === 'stuck' ? [balance === null ? 'Finding your order' : balance >= 1 ? `${LASO} couldn’t finish this` : 'We need to ask about this one', balance === null ? 'Your payment went through. We’re looking for what it bought.' : balance >= 1 ? 'Your payment went through, but nothing was sent.' : `Your payment went through, but we can’t see what it bought. Email ${LASO_HELP} with the payment link below.`]
    : order.link ? ['Your cash link is ready', 'Send it to one person. They open it and type in their US debit card.']
    : order.payout ? payout === 'complete' ? ['The money arrived', `${order.to} has it in ${order.kind === 'venmo' ? 'Venmo' : 'PayPal'}.`] : payout === 'failed' ? ['It couldn’t be delivered', balance !== null && balance >= 1 ? `${LASO} put the money back in your balance there.` : `${LASO} puts the money back in your balance there. Open this again in a while to take it out.`] : payout === 'delayed' ? ['It’s delayed', `${LASO} has the money and usually sends it by the next business day.`] : ['The money is on its way', `It usually reaches ${order.to} within minutes.`]
    : card?.ready ? ['Pay the store with this', 'Pick credit or debit card at the store’s checkout, then copy these in.'] : ['Making your card', 'This usually takes about 10 seconds.']

  return (
    <div className="stage sheet">
      <Jelly nudge={title}><p className="amount-text"><span>{money(order.cents)}</span><small>{store ? 'for your order' : order.to ? `to ${order.to}` : 'in cash'}</small></p></Jelly>
      <div className="panel done" role="status">
        <h2>{title}</h2>
        <p>{line}</p>
        {card?.ready && <>
          <PayCard card={card} />
          <CopyButton text={card.details!.number} label="Copy card number" className="button" />
          <dl className="rows"><div><dt>Name</dt><dd>{card.details!.billing.name}</dd></div><div><dt>Address</dt><dd>{card.details!.billing.street}, {card.details!.billing.city}, {card.details!.billing.state}</dd></div><div><dt>ZIP</dt><dd>{card.details!.billing.zip}</dd></div></dl>
          <p className="hint">Use this for billing only, and your own address for shipping. If the store turns it down, check that the total isn’t higher than the card.</p>
        </>}
        {order.link && <>
          <CopyButton text={order.link} label="Copy the link" className="button" />
          {typeof navigator.share === 'function' && <button type="button" className="button ghost" onClick={() => navigator.share({ text: `Here’s ${money(order.cents)}. Open this and put in your debit card.`, url: order.link }).catch(() => {})}>Share it</button>}
          <p className="alert">Whoever opens it first can take the money, so only send it privately. It’s saved in this browser and can’t be looked up anywhere else.</p>
        </>}
        {locked && (mine ? <button type="button" className="button" onClick={async () => { setError(null); try { setToken(await signIn()) } catch (e) { setError(messageOf(e, 'Couldn’t sign in. Try again.')) } }}>Sign in with my wallet</button> : <p className="alert">Connect the wallet that paid for this.</p>)}
        {(order.state === 'stuck' || payout === 'failed') && balance !== null && balance >= 1 && <Stuck balance={balance} />}
        {waiting && payout !== 'delayed' && <Dots />}
        {slow && store && order.card && <p className="alert">This is taking longer than usual. Your card is paid for, so don’t order again. If it isn’t here in a few minutes, email {LASO_HELP}.</p>}
        {error && <p className="alert" role="alert">{error}{waiting && ' We’ll keep checking.'}</p>}
        <p className="hint">{order.signature && <a href={txUrl(order.signature)} target="_blank" rel="noreferrer">View your payment on Solana</a>}</p>
        <button type="button" className="quiet" onClick={onAgain}>{store ? 'Pay another order' : 'Send more cash'}</button>
      </div>
    </div>
  )
}

function useOrders(prices: Shared) {
  const { orders, change } = useDollars()
  const [openId, setOpenId] = useState<string | null>(null)
  const save = useCallback((o: DollarOrder) => change((all) => [o, ...all.filter((x) => x.id !== o.id)]), [change])
  const drop = useCallback((id: string) => change((all) => all.filter((x) => x.id !== id)), [change])
  // A receipt stays on screen after its order is dropped, so it can say that nothing was charged.
  const last = useRef<DollarOrder | null>(null)
  const found = orders.find((o) => o.id === openId)
  if (found) last.current = found
  const open = openId ? found ?? (last.current?.id === openId ? last.current : null) : null
  const show = (id: string | null) => { setOpenId(id); scrollTo({ top: 0 }) }
  return { orders, open, show, box: { ...prices, onSave: save, onDrop: drop, onDone: (o: DollarOrder) => show(o.id) }, save, drop }
}

function CardList({ orders, onOpen }: { orders: DollarOrder[]; onOpen: (o: DollarOrder) => void }) {
  const { publicKey } = useWallet()
  const signIn = useSignIn()
  const owner = publicKey!.toBase58()
  const [got, setGot] = useState<{ cards: StoreCard[]; balance: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const load = async () => {
    setBusy(true); setError(null)
    try { setGot(await readAccount(await signIn())) } catch (e) { if (e instanceof DollarError && e.code === 'signin') sessions.delete(owner); setError(messageOf(e, 'Couldn’t get your cards. Try again.')) } finally { setBusy(false) }
  }
  const loose = orders.filter((o) => o.owner === owner && o.kind === 'card' && o.state !== 'paid')
  return (
    <div className="bought"><section className="activity"><h2>Your cards</h2>
      {loose.length > 0 && <ul>{loose.map((o) => <li key={o.id}><Mark id="usdc" /><div><b>{money(o.cents)} order</b><span>We lost track of this one while paying</span></div><div className="end"><button type="button" className="quiet" onClick={() => onOpen(o)}>Check it</button></div></li>)}</ul>}
      {got ? got.cards.length ? <ul>{got.cards.map((c) => (
        <li key={c.id}><Mark id="usdc" /><div><b>{c.details ? `Card ending ${c.details.number.slice(-4)}` : 'New card'}</b><span>{showUsd(c.dollars)}{c.at ? `, ${new Date(c.at).toLocaleDateString()}` : ''}</span></div>
          <div className="end"><b>{c.details?.balance != null ? `${showUsd(c.details.balance)} left` : ''}</b><button type="button" className="quiet" onClick={() => onOpen(orders.find((o) => o.card === c.id) ?? { id: c.id, kind: 'card', cents: Math.round(c.dollars * 100), at: c.at, owner, nonce: '', until: 0, state: 'paid', card: c.id })}>Show card</button></div></li>
      ))}</ul> : <p>No cards on this wallet yet.</p> : <button type="button" className="button ghost" disabled={busy} onClick={() => void load()}>{busy ? 'Opening…' : 'Show my cards'}</button>}
      {got && got.balance >= 1 && <Stuck balance={got.balance} />}
      {error && <p className="alert" role="alert">{error}</p>}
      <p className="hint">{LASO} keeps your cards. Your wallet is the key: signing in is free and moves nothing.</p></section></div>
  )
}

/** The front page's introduction: what you walk away with is a card. */
export function OrderIntro({ onOpen }: { onOpen: () => void }) {
  return (
    <section className="split-home" id="store-orders">
      <div><h2>Your cart, paid in jelly.</h2><p>Type your order total and pay from your wallet. You get a card for exactly that, to use at most US stores. It’s in beta, so orders go up to ${LIMITS.card[1]} for now.</p><button type="button" className="button" onClick={onOpen}>Pay for an order</button></div>
      <div className="pay-card" aria-hidden="true"><CardJelly /><b>$27.53</b><span>•••• •••• •••• ••••</span></div>
    </section>
  )
}

export function OrderPage(p: Shared) {
  const { publicKey } = useWallet()
  const { orders, open, show, box, save, drop } = useOrders(p)
  const [value, setValue] = useState('')
  const [tip, setTip] = useState(false)
  const [agreed, setAgreed] = useState(false)
  const [tried, setTried] = useState(false)
  const amountRef = useRef<HTMLInputElement>(null)
  const typed = toCents(value || '0'), cents = tip ? Math.ceil(typed * 1.2) : typed, wrong = amountError('card', cents, 'Orders'), over = cents > LIMITS.card[1] * 100, owner = publicKey?.toBase58()
  const check = () => {
    setTried(true)
    if (wrong) amountRef.current?.focus(); else if (!agreed) document.getElementById('agree')?.focus()
    return !wrong && agreed
  }
  return (
    <>
      <main className="hero compact tall">
        <div className="pitch"><h1>Pay for your order in jelly</h1><p>Type your total and pay with the jelly in your wallet. You get a card for that exact amount to use at the store’s checkout.</p></div>
        {open ? <Receipt key={open.id} order={open} onSave={save} onDrop={drop} onAgain={() => { setValue(''); setTried(false); show(null) }} /> : (
          <form className="stage" noValidate onSubmit={(e) => e.preventDefault()}>
            <AmountInput value={value} onChange={setValue} label="Order total in dollars" invalid={tried && !!wrong} inputRef={amountRef} nudge="" />
            <div className="panel">
              <p id="amount-help" className={(tried || over) && wrong ? 'field-error' : 'hint'} role="alert">{(tried || over) && wrong ? wrong : 'Use the final total, with tax and shipping.'}</p>
              <Beta>Start small. If your card doesn’t show up,</Beta>
              <label className="agree"><input type="checkbox" checked={tip} onChange={(e) => setTip(e.target.checked)} /><span>It’s a restaurant or delivery. Add 20%, because they hold extra for the tip.{tip && typed > 0 && <b> Card: {money(cents)}</b>}</span></label>
              <PayBox order={{ kind: 'card', cents }} ok={!wrong} onCheck={check} {...box}>
                <Agree agreed={agreed} tried={tried} onChange={setAgreed}>I’m 18 or older and this is a US store.</Agree>
              </PayBox>
            </div>
          </form>
        )}
      </main>
      <div className="bought"><section className="know">
        <div><h2>Works at most US stores</h2><p>It’s a prepaid card, so stores see a normal card payment. {LASO} makes it, and it costs exactly your total.</p></div>
        <dl>
          <div><dt>Ship to the US</dt><dd>The card only works in dollars, at US stores that ship to a US address.</dd></div>
          <div><dt>Often turned down</dt><dd>X Premium, Google Ads and most AI subscriptions.</dd></div>
          <div><dt>Not allowed</dt><dd>Topping up Venmo, PayPal or Cash App, buying crypto or gift cards, and gambling.</dd></div>
          <div><dt>Use it soon</dt><dd>Sales are final. The card runs out after 6 months, and anything left on it is lost.</dd></div>
        </dl>
      </section></div>
      {owner && !open && <CardList key={owner} orders={orders} onOpen={(o) => { if (!orders.some((x) => x.id === o.id)) save(o); show(o.id) }} />}
    </>
  )
}

const WAYS: { kind: Exclude<Kind, 'card'>; label: string }[] = [{ kind: 'venmo', label: 'Venmo' }, { kind: 'paypal', label: 'PayPal' }, { kind: 'link', label: 'Debit card' }]

/** The front page's introduction: what leaves your wallet, and what lands on their side. */
export function CashIntro({ onOpen }: { onOpen: () => void }) {
  return (
    <section className="split-home turned" id="send-cash">
      <div><h2>Jelly in. Venmo out.</h2><p>Pay a friend from your wallet, and dollars land in their Venmo, in their PayPal or on their debit card. It’s in beta, US only, and goes up to ${LIMITS.venmo[1]} for now.</p><button type="button" className="button" onClick={onOpen}>Send cash</button></div>
      <dl className="both-ends" aria-hidden="true"><div><dt>You send</dt><dd>Jelly <CardJelly /></dd></div><div><dt>Jane gets</dt><dd>$25 in Venmo</dd></div></dl>
    </section>
  )
}

export function CashPage(p: Shared) {
  const { publicKey } = useWallet()
  const signIn = useSignIn()
  const { orders, open, show, box, save, drop } = useOrders(p)
  const [kind, setKind] = useState<Exclude<Kind, 'card'>>('venmo')
  const [value, setValue] = useState('')
  const [id, setId] = useState(''), [first, setFirst] = useState(''), [last, setLast] = useState('')
  const [agreed, setAgreed] = useState(false)
  const [tried, setTried] = useState(false)
  const [idCheck, setIdCheck] = useState<{ url?: string; review?: string } | null>(null)
  const amountRef = useRef<HTMLInputElement>(null)
  const cents = toCents(value || '0'), wrong = amountError(kind, cents, kind === 'link' ? 'Debit card payments' : 'Payments'), over = cents > LIMITS[kind][1] * 100, owner = publicKey?.toBase58()
  const cleanId = kind === 'venmo' ? phoneOk(id) : emailOk(id), a = nameOk(first), b = nameOk(last), named = kind === 'link' || !!(cleanId && a && b)
  useEffect(() => setIdCheck(null), [owner, kind])
  const check = () => {
    setTried(true)
    if (wrong) amountRef.current?.focus()
    else if (!named) document.getElementById(!cleanId ? 'person' : !a ? 'first' : 'last')?.focus()
    else if (!agreed) document.getElementById('agree')?.focus()
    return !wrong && named && agreed
  }
  /** Venmo and PayPal need the sender's ID once. It's checked before paying, because paying first would leave the money stuck. */
  const before = async () => {
    try {
      const s = await readIdCheck(await signIn())
      setIdCheck(s.done ? null : s)
      return s.done
    } catch (e) { if (e instanceof DollarError && e.code === 'signin') sessions.delete(owner!); throw e }
  }
  const mine = orders.filter((o) => o.owner === owner && o.kind !== 'card')
  return (
    <>
      <main className="hero compact tall">
        <div className="pitch"><h1>You send jelly, they get cash</h1><p>Real dollars in their Venmo, in their PayPal or on their debit card. They don’t need a wallet or any coins. US only for now.</p></div>
        {open ? <Receipt key={open.id} order={open} onSave={save} onDrop={drop} onAgain={() => { setValue(''); setTried(false); show(null) }} /> : (
          <form className="stage" noValidate onSubmit={(e) => e.preventDefault()}>
            <AmountInput value={value} onChange={setValue} label="Amount they get, in dollars" invalid={tried && !!wrong} inputRef={amountRef} nudge={kind} />
            <div className="panel">
              <div className="modes thirds" role="group" aria-label="Where the money goes">{WAYS.map((w) => <button type="button" key={w.kind} aria-pressed={kind === w.kind} onClick={() => { setKind(w.kind); setId(''); setTried(false) }}>{w.label}</button>)}</div>
              <p id="amount-help" className={(tried || over) && wrong ? 'field-error' : 'hint'} role="alert">{(tried || over) && wrong ? wrong : kind === 'link' ? 'You get a link to send them. They type in their own card, so you never see it.' : 'You need a one-time ID check. They don’t.'}</p>
              {kind !== 'link' && <>
                <div className="field"><label htmlFor="person">{kind === 'venmo' ? 'Their Venmo phone number' : 'Their PayPal email'}</label>
                  <input id="person" type={kind === 'venmo' ? 'tel' : 'email'} autoComplete="off" value={id} aria-invalid={tried && !cleanId} aria-describedby="person-help" onChange={(e) => setId(e.target.value)} />
                  <p id="person-help" className="field-error" role="alert">{tried && !cleanId && (kind === 'venmo' ? 'Enter a 10-digit US phone number.' : 'Enter a full email address.')}</p></div>
                <div className="pair">
                  <div className="field"><label htmlFor="first">First name</label><input id="first" autoComplete="off" value={first} aria-invalid={tried && !a} aria-describedby="name-help" onChange={(e) => setFirst(e.target.value)} /></div>
                  <div className="field"><label htmlFor="last">Last name</label><input id="last" autoComplete="off" value={last} aria-invalid={tried && !b} aria-describedby="name-help" onChange={(e) => setLast(e.target.value)} /></div>
                </div>
                <p id="name-help" className="field-error" role="alert">{tried && (!a || !b) && 'Enter both names using only the letters A to Z.'}</p>
              </>}
              <Beta>{kind === 'link' ? 'Start small. If the link doesn’t work,' : `Start small, and check ${kind === 'venmo' ? 'the phone number' : 'the email'} twice. If the money doesn’t arrive,`}</Beta>
              {!wrong && <dl className="rows">{kind !== 'link' && named && <div><dt>To</dt><dd>{a} {b}, {kind === 'venmo' ? cleanId!.replace(/(...)(...)(....)/, '($1) $2-$3') : cleanId}</dd></div>}<div><dt>They get</dt><dd>{money(cents)}</dd></div><div><dt>{LASO}’s fee</dt><dd>{money(feeCents(kind, cents))}</dd></div><div><dt>You pay</dt><dd>{money(cents + feeCents(kind, cents))}</dd></div></dl>}
              {idCheck && <div className="id-check" role="status"><b>{idCheck.review === 'pending' ? 'Your ID is being checked' : 'One quick ID check first'}</b><p>{LASO} has to check who is sending. You do it once, on their page, and we never see it. Nothing has been paid.</p>
                {idCheck.url && <a className="button" href={idCheck.url} target="_blank" rel="noreferrer">Open the ID check</a>}<p className="hint">When it’s done, come back and pay.</p></div>}
              <PayBox key={kind} order={{ kind, cents, ...(kind !== 'link' && named && { person: { id: cleanId!, first: a!, last: b! } }) }} ok={!wrong} onCheck={check} before={kind === 'link' ? undefined : before} {...box}>
                <Agree agreed={agreed} tried={tried} onChange={setAgreed}>I’m 18 or older and I know who I’m paying. Sent cash can’t be called back.</Agree>
              </PayBox>
            </div>
          </form>
        )}
      </main>
      {mine.length > 0 && !open && (
        <div className="bought"><section className="activity"><h2>Cash you sent</h2>
          <ul>{mine.map((o) => <li key={o.id}><Mark id="usdc" /><div><b>{money(o.cents)}{o.to ? ` to ${o.to}` : ' link'}</b><span>{new Date(o.at).toLocaleDateString()}</span></div><div className="end">{o.link ? <CopyButton text={o.link} label="Copy link" /> : <button type="button" className="quiet" onClick={() => show(o.id)}>Open</button>}</div></li>)}</ul>
          <p className="hint">Kept in this browser only. We can’t see when a link has been used, so ask them.</p></section></div>
      )}
    </>
  )
}
