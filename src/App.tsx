import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useConnection, useWallet } from '@solana/wallet-adapter-react'
import { WalletReadyState } from '@solana/wallet-adapter-base'
import { Keypair, PublicKey } from '@solana/web3.js'
import QRCode from 'qrcode'
import Jelly from './Jelly'
import { ForShops, RealShops } from './Home'
import Shop from './Shop'
import Spend from './Spend'
import Give, { CauseList } from './Give'
import { CashPage, OrderPage } from './Dollars'
import Market from './Market'
import { CopyButton, Dialog, Mark, PayWithJelly, saveCoin, savedCoin, short, TokenPicker, txUrl, useWhileVisible } from './ui'
import { cleanInput, parseUnits, showPrice, showUnits, showUsd, unitsToNumber, usdToUnits } from './lib/amount'
import { fetchBalances, findPayment, PayError, preparePayment, symbolOf, waitForPayment, type Balances, type Payment } from './lib/pay'
import { checkGap } from './lib/rpc'
import { CARDS_ON, CODE_URL, COIN, COIN_SYMBOL, DOLLARS_ON, MARKET_ON, PAYMENTS_URL, X_HANDLE } from './launch'
import { isAddress, NAME_MAX, NOTE_MAX, parseRequest, requestLink, type PayRequest } from './lib/request'
import { fetchPrices, getToken, TOKENS, type Prices, type TokenId } from './lib/tokens'
import { useActivity, type Entry, type Settled } from './store'

const isPhone = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
const requestAmount = (r: PayRequest) =>
  r.unit === 'usd' ? showUsd(Number(r.amount)) : `${Number(r.amount).toLocaleString('en-US', { maximumFractionDigits: 9 })} ${symbolOf(r.token as TokenId)}`

type Result = { state: 'confirmed' | 'unknown'; signature: string; token: TokenId; units: bigint; to: string }
type Unit = 'usd' | 'token'

function WalletDialog({ onClose }: { onClose: () => void }) {
  const { wallets, select, connected } = useWallet()
  const ready = wallets.filter((w) => w.readyState === WalletReadyState.Installed || w.readyState === WalletReadyState.Loadable)
  useEffect(() => { if (connected) onClose() }, [connected, onClose])
  const here = encodeURIComponent(location.href), site = encodeURIComponent(location.origin)
  return (
    <Dialog title="Connect a wallet" onClose={onClose}>
      {ready.length > 0 ? (
        <>
          <p>JellyPay can see your address and balance. Every payment still needs your approval in the wallet.</p>
          <ul className="wallets">{ready.map((w) => (
            <li key={w.adapter.name}><button type="button" onClick={() => { select(w.adapter.name); onClose() }}><img src={w.adapter.icon} alt="" width="32" height="32" />{w.adapter.name}</button></li>
          ))}</ul>
        </>
      ) : isPhone() ? (
        <>
          <p>Open this page inside your wallet app to pay.</p>
          <ul className="wallets">
            <li><a href={`https://phantom.app/ul/browse/${here}?ref=${site}`}>Open in Phantom</a></li>
            <li><a href={`https://solflare.com/ul/v1/browse/${here}?ref=${site}`}>Open in Solflare</a></li>
          </ul>
        </>
      ) : (
        <>
          <p>No Solana wallet found in this browser. Install one, then reload this page.</p>
          <ul className="wallets">
            <li><a href="https://phantom.com/download" target="_blank" rel="noreferrer">Get Phantom</a></li>
            <li><a href="https://solflare.com/download" target="_blank" rel="noreferrer">Get Solflare</a></li>
          </ul>
        </>
      )}
    </Dialog>
  )
}

function usePay(onSent: (r: Result, note?: string) => void) {
  const { connection } = useConnection()
  const { publicKey, sendTransaction } = useWallet()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const lock = useRef(false)

  const pay = async (p: { to: string; token: TokenId; units: bigint; note?: string; reference?: string }) => {
    if (!publicKey || lock.current) return
    lock.current = true
    setError(null)
    let signature = ''
    try {
      setBusy('Checking payment…')
      const { tx, lastValidBlockHeight } = await preparePayment(connection, {
        from: publicKey, to: new PublicKey(p.to), token: getToken(p.token), units: p.units, note: p.note,
        reference: p.reference ? new PublicKey(p.reference) : undefined,
      })
      setBusy('Approve in your wallet…')
      signature = await sendTransaction(tx, connection)
      setBusy('Confirming…')
      const state = await waitForPayment(connection, signature, lastValidBlockHeight)
      if (state === 'failed') setError('Solana rejected this payment. The money is still in your wallet.')
      else onSent({ state, signature, token: p.token, units: p.units, to: p.to }, p.note)
    } catch (e) {
      const msg = e instanceof Error ? e.message : ''
      if (e instanceof PayError) setError(msg)
      else if (/reject|denied|cancel/i.test(msg)) setError('You declined the payment in your wallet. Nothing was sent.')
      else setError('Couldn’t complete the payment. Check your wallet’s recent activity before trying again.')
    } finally {
      lock.current = false
      setBusy(null)
    }
  }
  return { pay, busy, error, clearError: () => setError(null) }
}

function Done({ result, onAgain, again }: { result: Result; onAgain: () => void; again: string }) {
  const t = getToken(result.token)
  return (
    <div className="stage">
      <Jelly nudge={result.signature}><p className="amount-text"><span>{showUnits(result.units, t.decimals)}</span><small>{t.symbol}</small></p></Jelly>
      <div className="panel done" role="status">
        <h2>{result.state === 'confirmed' ? 'Paid' : 'Still confirming'}</h2>
        <p>{result.state === 'confirmed'
          ? `${showUnits(result.units, t.decimals)} ${t.symbol} is now in ${short(result.to)}.`
          : 'Your wallet sent this, but Solana hasn’t confirmed it yet. Check the transaction before paying again.'}</p>
        <a className="button" href={txUrl(result.signature)} target="_blank" rel="noreferrer">View transaction</a>
        <button type="button" className="quiet" onClick={onAgain}>{again}</button>
      </div>
    </div>
  )
}

interface Shared { prices: Prices; balances: Balances | null; openWallet: () => void; onSent: (r: Result, note?: string) => void }

/** `quick` is the shorter one on the front page: the same real payment, without requests or notes. */
function Composer({ prices, balances, openWallet, onSent, onRequest, recents, quick }: Shared & { onRequest: (r: PayRequest) => void; recents: string[]; quick?: boolean }) {
  const { publicKey } = useWallet()
  const [mode, setMode] = useState<'send' | 'request'>('send')
  const [token, setToken] = useState<TokenId | 'any'>(savedCoin)
  const [unit, setUnit] = useState<Unit>('usd')
  const [value, setValue] = useState(quick ? '5' : '')
  const [choosing, setChoosing] = useState(!quick)
  const [to, setTo] = useState('')
  const [name, setName] = useState('')
  const [note, setNote] = useState('')
  const [tried, setTried] = useState(false)
  const [result, setResult] = useState<Result | null>(null)
  const amountRef = useRef<HTMLInputElement>(null)
  const { pay, busy, error, clearError } = usePay((r, n) => { setResult(r); onSent(r, n) })

  const t = token === 'any' ? null : getToken(token)
  const price = t ? prices[t.id] : undefined
  const units = !t ? null : unit === 'usd' ? (price ? usdToUnits(value, price, t.decimals) : null) : parseUnits(value, t.decimals)
  const validAmount = mode === 'request' ? parseUnits(value, unit === 'usd' ? 2 : t!.decimals) !== null : units !== null
  const short_ = mode === 'send' && t && units !== null && balances ? balances[t.id] < units : false

  const amountError = !value || Number(value) === 0 ? 'Enter an amount.'
    : mode === 'send' && unit === 'usd' && !price ? 'Live prices aren’t loading. Switch to an amount in coins.'
    : !validAmount ? 'Enter a valid amount.' : short_ ? `You have ${showUnits(balances![t!.id], t!.decimals)} ${t!.symbol}.` : null
  const toError = !to ? 'Enter who you’re paying.' : !isAddress(to) ? 'That isn’t a Solana wallet address.' : null

  const switchMode = (m: 'send' | 'request') => {
    setMode(m); setTried(false); clearError()
    if (m === 'send' && token === 'any') setToken('jelly')
  }
  const pickToken = (id: TokenId | 'any') => {
    setToken(id); clearError(); setChoosing(!quick)
    if (id !== 'any') saveCoin(id)
    if (id === 'any' && unit === 'token') { setUnit('usd'); setValue('') }
    else if (unit === 'token' && id !== 'any') setValue((v) => cleanInput(v, getToken(id).decimals))
  }
  const flip = () => {
    if (!t) return
    const next: Unit = unit === 'usd' ? 'token' : 'usd'
    if (price && Number(value) > 0) {
      const n = unit === 'usd' ? Number(value) / price : Number(value) * price
      setValue(cleanInput(next === 'usd' ? n.toFixed(2) : n.toFixed(n >= 1000 ? 0 : n >= 1 ? 3 : t.decimals), next === 'usd' ? 2 : t.decimals))
    } else setValue('')
    setUnit(next)
  }
  const submit = () => {
    if (!publicKey) return openWallet()
    setTried(true)
    if (amountError) return amountRef.current?.focus()
    if (mode === 'request') {
      onRequest({ to: publicKey.toBase58(), token, unit, amount: value.replace(/\.$/, ''), reference: Keypair.generate().publicKey.toBase58(), name: name.trim() || undefined, note: note.trim() || undefined })
      setValue(''); setNote(''); setTried(false)
      return
    }
    if (toError) return document.getElementById('to')?.focus()
    void pay({ to, token: token as TokenId, units: units!, note: note.trim() || undefined })
  }

  if (result) return <Done result={result} again="Make another payment" onAgain={() => { setResult(null); setValue(''); setNote(''); setTried(false) }} />

  const converted = !t ? 'They pick the coin at today’s price'
    : unit === 'usd' ? (units ? `${showUnits(units, t.decimals)} ${t.symbol}` : `Pay in ${t.symbol}`)
    : price && Number(value) ? `About ${showUsd(Number(value) * price)}` : 'Switch to dollars'
  const label = busy ?? (!publicKey ? 'Connect wallet' : mode === 'request' ? 'Create request link' : validAmount && t && units ? `Pay ${showUnits(units, t.decimals)} ${t.symbol}` : 'Pay')

  return (
    <form className="stage" noValidate onSubmit={(e) => { e.preventDefault(); submit() }}>
      <Jelly nudge={value + unit + mode + token}>
        <label className="amount" data-long={value.length > 8 ? 2 : value.length > 5 ? 1 : 0}>
          <span className="sr">Amount in {unit === 'usd' ? 'dollars' : t?.symbol}</span>
          {unit === 'usd' && <i>$</i>}
          <span className="grow" data-value={value || '0'}>
            <input ref={amountRef} inputMode="decimal" autoComplete="off" placeholder="0" value={value} disabled={!!busy} size={1}
              aria-invalid={tried && !!amountError} aria-describedby="amount-help"
              onChange={(e) => { clearError(); setValue(cleanInput(e.target.value, unit === 'usd' ? 2 : t!.decimals)) }} />
          </span>
        </label>
        <button type="button" className="flip" onClick={flip} disabled={!t || !!busy}>{converted}</button>
      </Jelly>
      <div className="panel">
        {!quick && <div className="modes" role="group" aria-label="What do you want to do?">
          <button type="button" aria-pressed={mode === 'send'} disabled={!!busy} onClick={() => switchMode('send')}>Send</button>
          <button type="button" aria-pressed={mode === 'request'} disabled={!!busy} onClick={() => switchMode('request')}>Request</button>
        </div>}
        <p id="amount-help" className="field-error" role="alert">{(tried || short_) && amountError}</p>
        <fieldset disabled={!!busy} className="bare">
          {choosing || !t ? <TokenPicker value={token} onChange={pickToken} balances={balances} prices={prices} allowAny={mode === 'request'} /> : (
            <button type="button" className="coin-row" onClick={() => setChoosing(true)}>
              <Mark id={t.id} /><span><b>{t.symbol}</b><small>{balances ? `${showUnits(balances[t.id], t.decimals)} available` : price ? showPrice(price) : t.name}</small></span><u>Change</u>
            </button>
          )}
          {mode === 'send' ? (
            <div className="field">
              <label htmlFor="to">To</label>
              <input id="to" value={to} placeholder="Solana wallet address" autoComplete="off" autoCapitalize="off" spellCheck={false} aria-invalid={(tried || to.length > 31) && !!toError} aria-describedby="to-help" onChange={(e) => { clearError(); setTo(e.target.value.trim()) }} />
              {!to && recents.length > 0 && <div className="recents"><span>Recent</span>{recents.map((r) => <button type="button" className="quiet" key={r} onClick={() => setTo(r)}>{short(r)}</button>)}</div>}
              <p id="to-help" className="field-error" role="alert">{(tried || to.length > 31) && toError}</p>
            </div>
          ) : (
            <div className="field"><label htmlFor="name">Your name <small>optional</small></label><input id="name" value={name} maxLength={NAME_MAX} autoComplete="given-name" onChange={(e) => setName(e.target.value)} /></div>
          )}
          {!quick && <div className="field"><label htmlFor="note">What’s it for? <small>{mode === 'send' ? 'optional, public on Solana' : 'optional, public once paid'}</small></label><input id="note" value={note} maxLength={NOTE_MAX} autoComplete="off" onChange={(e) => setNote(e.target.value)} /></div>}
        </fieldset>
        {error && <p className="alert" role="alert">{error}</p>}
        {quick ? <PayWithJelly disabled={!!busy}>{publicKey && label !== 'Pay' ? label : undefined}</PayWithJelly> : <button className="button" disabled={!!busy}>{label}</button>}
        {mode === 'send' && <p className="hint">{quick && 'This is a real payment, straight to their wallet. '}Payments can’t be reversed. Check the address first.</p>}
      </div>
    </form>
  )
}

/** Proves which site opened this sheet. The origin in the link alone could be faked. */
function useOpener(origin?: string) {
  const [verified, setVerified] = useState(false)
  useEffect(() => {
    if (!origin || !window.opener) return
    const f = (e: MessageEvent) => {
      if (e.origin === origin && e.source === window.opener && e.data?.type === 'jellypay:hello') setVerified(true)
    }
    addEventListener('message', f)
    window.opener.postMessage({ type: 'jellypay:ready' }, origin)
    return () => removeEventListener('message', f)
  }, [origin])
  return verified
}

function PayLink({ request, prices, balances, openWallet, onSent, onLeave }: Shared & { request: PayRequest; onLeave: () => void }) {
  const { connection } = useConnection()
  const { publicKey } = useWallet()
  const { shop } = request
  const isOpen = request.amount === ''
  const [typed, setTyped] = useState('')
  const amount = isOpen ? typed : request.amount
  const [token, setToken] = useState<TokenId>(request.token === 'any' ? savedCoin() : request.token)
  const [choosing, setChoosing] = useState(false)
  const [paid, setPaid] = useState<Payment | null>(null)
  const [check, setCheck] = useState<'checking' | 'clear' | 'failed'>(isOpen ? 'clear' : 'checking')
  const [result, setResult] = useState<Result | null>(null)
  const verified = useOpener(shop?.origin)
  const { pay, busy, error } = usePay((r, n) => {
    setResult(r)
    onSent(r, n)
  })
  const t = getToken(token)
  const units = request.unit === 'usd' ? (prices[token] ? usdToUnits(amount, prices[token]!, t.decimals) : null) : parseUnits(amount, t.decimals)
  const own = publicKey?.toBase58() === request.to

  // Keep looking: people often finish in their wallet app, or on another device.
  const confirmed = result?.state === 'confirmed'
  const looking = useRef(false)
  const runCheck = async () => {
    if (looking.current || busy) return
    looking.current = true
    try {
      const got = await findPayment(connection, request)
      if (got && got.verdict !== 'short') {
        setPaid(got)
        setResult((r) => r && { ...r, state: 'confirmed' })
      }
      setCheck('clear')
    } catch {
      setCheck((c) => (c === 'checking' ? 'failed' : c))
    } finally {
      looking.current = false
    }
  }
  // A counter sign is paid many times, so an earlier payment says nothing about this one.
  // Most people pay within a few minutes. After that, look less often.
  const opened = useRef(Date.now()), looked = useRef(0)
  useWhileVisible(() => {
    if (Date.now() - opened.current > 180_000 && Date.now() - looked.current < 20_000) return
    looked.current = Date.now()
    void runCheck()
  }, 5000, !isOpen && !paid && !confirmed)

  const settled = confirmed ? result : paid
  useEffect(() => {
    if (settled && verified && shop?.origin)
      window.opener?.postMessage({ type: 'jellypay:paid', reference: request.reference, signature: settled.signature, token: settled.token, units: settled.units.toString() }, shop.origin)
  }, [settled, verified, shop, request.reference])

  const finish = () => (window.opener && shop?.origin ? window.close() : onLeave())
  const back = shop?.origin && window.opener ? 'Return to shop' : 'Go to JellyPay'
  if (result) return <Done result={result} again={back} onAgain={finish} />
  const lacking = !!balances && units !== null && balances[token] < units
  const ready = check === 'clear' && !!units && !lacking
  return (
    <div className="stage sheet">
      <Jelly nudge={token + typed}>
        {isOpen ? (
          <label className="amount" data-long={typed.length > 8 ? 2 : typed.length > 5 ? 1 : 0}><span className="sr">Amount in dollars</span><i>$</i>
            <span className="grow" data-value={typed || '0'}><input inputMode="decimal" autoComplete="off" placeholder="0" size={1} value={typed} disabled={!!busy} onChange={(e) => setTyped(cleanInput(e.target.value, 2))} /></span></label>
        ) : (
          <p className="amount-text"><span>{request.unit === 'usd' ? showUsd(Number(amount)) : showUnits(units!, t.decimals)}</span></p>
        )}
      </Jelly>
      <div className="panel">
        <dl className="rows">
          {request.name && <div><dt>{shop ? 'Shop' : 'From'}</dt><dd>{request.name}</dd></div>}
          {verified && shop?.origin && <div><dt>Site</dt><dd>{new URL(shop.origin).host}</dd></div>}
          {shop?.order && <div><dt>Order</dt><dd>{shop.order}</dd></div>}
          {request.note && <div><dt>For</dt><dd>{request.note}</dd></div>}
          <div><dt>Goes to</dt><dd><details><summary>{short(request.to)}</summary>{request.to}</details></dd></div>
        </dl>
        {paid ? (
          <div className="done" role="status"><h2>Paid</h2><p>{showUnits(paid.units, getToken(paid.token).decimals)} {symbolOf(paid.token)} arrived for this {shop ? 'order' : 'request'}.</p><a className="button" href={txUrl(paid.signature)} target="_blank" rel="noreferrer">View transaction</a>
            <button type="button" className="quiet" onClick={finish}>{back}</button></div>
        ) : (
          <>
            {choosing ? (
              <TokenPicker value={token} onChange={(x) => { setToken(x as TokenId); saveCoin(x as TokenId); setChoosing(false) }} balances={balances} prices={prices} />
            ) : (
              <button type="button" className="coin-row" disabled={request.token !== 'any' || !!busy} onClick={() => setChoosing(true)}>
                <Mark id={token} /><span><b>{units ? `${showUnits(units, t.decimals)} ${t.symbol}` : t.symbol}</b><small>{balances ? `${showUnits(balances[token], t.decimals)} available` : prices[token] ? 'At the live price' : 'Getting the price…'}</small></span>{request.token === 'any' && <u>Change</u>}
              </button>
            )}
            {check === 'failed' && <p className="alert" role="alert">Couldn’t check whether this was already paid. <button type="button" className="quiet" onClick={() => { setCheck('checking'); void runCheck() }}>Check again</button></p>}
            {lacking && <p className="alert">You don’t have enough {t.symbol} for this. {request.token === 'any' ? 'Pick another coin.' : ''}</p>}
            {error && <p className="alert" role="alert">{error}</p>}
            {own ? <p className="alert">This pays your own wallet. Share it with your customer instead.</p> : (
              <PayWithJelly disabled={!!busy || (!!publicKey && !ready)} onClick={() => publicKey ? void pay({ to: request.to, token, units: units!, note: request.note ?? (shop?.order && `Order ${shop.order}`), reference: request.reference }) : openWallet()}>
                {busy ?? (publicKey && check === 'checking' ? 'Checking…' : publicKey && isOpen && !typed ? 'Enter the amount' : 'Pay with Jelly')}
              </PayWithJelly>
            )}
            <p className="hint">{shop ? 'Payments can’t be reversed. For refunds, ask the shop.' : 'Anyone can type any name on a request. Only pay if you were expecting this one.'}</p>
          </>
        )}
      </div>
    </div>
  )
}

const paidAmount = (p: Settled) => `${showUnits(BigInt(p.units), getToken(p.token).decimals)} ${symbolOf(p.token)}`

function ShareDialog({ request, paid, onClose }: { request: PayRequest; paid?: Settled; onClose: () => void }) {
  const link = requestLink(request, location.origin + location.pathname)
  const [qr, setQr] = useState('')
  useEffect(() => { QRCode.toString(link, { type: 'svg', margin: 0, errorCorrectionLevel: 'L', color: { dark: '#10114a', light: '#0000' } }).then(setQr) }, [link])
  return (
    <Dialog title={`${request.shop ? "Total" : "Request for"} ${requestAmount(request)}`} onClose={onClose}>
      {paid?.verdict === 'short' ? <p className="alert" role="alert">Not paid in full. Only {paidAmount(paid)} arrived. <a href={txUrl(paid.signature)} target="_blank" rel="noreferrer">View transaction</a></p>
        : paid ? <p className="paid" role="status">{paid.verdict === 'paid' ? 'Paid with' : 'Check the amount: you received'} {paidAmount(paid)}. <a href={txUrl(paid.signature)} target="_blank" rel="noreferrer">View transaction</a></p>
        : <p>{request.shop ? 'Let your customer scan this. It updates when they pay.' : 'Send this link, or let them scan the code. This updates when they pay.'}</p>}
      <div className="qr" role="img" aria-label="QR code for the request link" dangerouslySetInnerHTML={{ __html: qr }} />
      <div className="row">
        <CopyButton text={link} label="Copy link" className="button" />
        {'share' in navigator && <button type="button" className="button ghost" onClick={() => navigator.share({ title: 'JellyPay request', text: `${request.name ?? 'Someone'} requested ${requestAmount(request)}`, url: link }).catch(() => {})}>Share</button>}
      </div>
    </Dialog>
  )
}

function Activity({ entries, onOpen }: { entries: Entry[]; onOpen: (ref: string) => void }) {
  return (
    <section className="activity" id="activity">
      <h2>Your activity</h2>
      <ul>{entries.map((e) => e.kind === 'sent' ? (
        <li key={e.signature}><Mark id={e.token} /><div><b>Paid {short(e.to)}</b><span>{e.note || new Date(e.at).toLocaleDateString()}</span></div>
          <div className="end"><b>{showUnits(BigInt(e.units), getToken(e.token).decimals)} {symbolOf(e.token)}</b><a href={txUrl(e.signature)} target="_blank" rel="noreferrer">{e.status === 'confirmed' ? 'Receipt' : 'Check status'}</a></div></li>
      ) : (
        <li key={e.request.reference}><Mark id={e.request.token} /><div><b>{e.request.shop ? 'Sale of' : 'Requested'} {requestAmount(e.request)}</b><span>{e.request.note || new Date(e.at).toLocaleDateString()}</span></div>
          <div className="end"><b className={!e.paid ? '' : e.paid.verdict === 'short' ? 'is-short' : 'is-paid'}>{e.paid ? `${e.paid.verdict === 'short' ? 'Only got' : 'Got'} ${paidAmount(e.paid)}` : 'Waiting'}</b><button type="button" className="quiet" onClick={() => onOpen(e.request.reference)}>{e.paid ? 'Details' : 'Share link'}</button></div></li>
      ))}</ul>
      <p className="hint">Saved in this browser only. The payments themselves are on Solana.</p>
    </section>
  )
}

export default function App() {
  const { connection } = useConnection()
  const { publicKey, disconnect } = useWallet()
  const { entries, change } = useActivity()
  const [prices, setPrices] = useState<Prices>({})
  const [balances, setBalances] = useState<Balances | null>(null)
  const [walletOpen, setWalletOpen] = useState(false)
  const [hash, setHash] = useState(location.hash)
  const [shareRef, setShareRef] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const owner = publicKey?.toBase58()
  const request = useMemo(() => parseRequest(hash), [hash])
  const mine = useMemo(() => entries.filter((e) => e.owner === owner), [entries, owner])

  useEffect(() => { const f = () => setHash(location.hash); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f) }, [])

  const pricedAt = useRef(0)
  useWhileVisible(() => {
    // These coins move fast. A price over a minute old is worse than none.
    if (Date.now() - pricedAt.current > 60_000) setPrices({})
    fetchPrices().then((p) => { pricedAt.current = Date.now(); setPrices(p) }).catch(() => {})
  }, 15_000)

  useEffect(() => {
    setBalances(null)
  }, [owner])
  useEffect(() => {
    if (!publicKey) return
    let live = true
    fetchBalances(connection, publicKey).then((b) => live && setBalances(b)).catch(() => {})
    return () => { live = false }
  }, [connection, publicKey, tick])

  // Look for payments against the newest open requests.
  const open = mine.flatMap((e) => (e.kind === 'request' && (!e.paid || e.paid.verdict === 'short') ? [e] : [])).slice(0, 5)
  const looking = useRef(false)
  const lastLook = useRef(new Map<string, number>())
  useWhileVisible(async () => {
    if (looking.current) return
    looking.current = true
    for (const { request: r, paid, at } of open) {
      const now = Date.now()
      // The code on screen is always checked, however old it is.
      if (r.reference !== shareRef && now - (lastLook.current.get(r.reference) ?? 0) < checkGap(now - at)) continue
      lastLook.current.set(r.reference, now)
      const got = await findPayment(connection, r).catch(() => null)
      if (!got || got.signature === paid?.signature) continue
      const settled: Settled = { signature: got.signature, token: got.token, units: got.units.toString(), verdict: got.verdict }
      change((all) => all.map((x) => (x.kind === 'request' && x.request.reference === r.reference ? { ...x, paid: settled } : x)))
      setTick((n) => n + 1)
    }
    looking.current = false
  }, 6000, open.length > 0)

  const onSent = (r: Result, note?: string) => {
    if (owner) change((all) => [{ kind: 'sent', at: Date.now(), owner, to: r.to, token: r.token, units: r.units.toString(), note, signature: r.signature, status: r.state }, ...all])
    setTick((n) => n + 1)
  }
  const leave = () => { history.pushState(null, '', location.pathname); setHash('') }
  const closeWallet = useCallback(() => setWalletOpen(false), [])
  const openWallet = () => setWalletOpen(true)
  const shared = { prices, balances, openWallet, onSent }
  const recents = [...new Set(mine.flatMap((e) => (e.kind === 'sent' ? [e.to] : [])))].slice(0, 3)
  const sharing = entries.find((e) => e.kind === 'request' && e.request.reference === shareRef)

  const stall = /^#market(?:\/(\w{1,20}))?$/.exec(hash)
  const view = request ? 'pay' : stall ? 'market' : hash === '#send' ? 'send' : hash === '#shop' ? 'shop' : hash === '#order' ? 'order' : hash === '#cash' ? 'cash' : hash === '#spend' ? 'spend' : hash === '#give' ? 'give' : 'home'
  const go = (to: string) => { history.pushState(null, '', to || location.pathname); setHash(to); scrollTo({ top: 0 }) }
  const track = (r: PayRequest) => { change((all) => [{ kind: 'request', at: Date.now(), owner: r.to, request: r }, ...all]); setShareRef(r.reference) }

  return (
    <>
      <div className="field-bg">
        <nav aria-label="Main">
          <a className="logo" href="./" onClick={(e) => { e.preventDefault(); go('') }}><img src="/icon.svg" alt="" width="36" height="36" />JellyPay</a>
          {view !== 'pay' && <div className="links">{DOLLARS_ON && <><a href="#order" aria-current={view === 'order' ? 'page' : undefined}>Pay</a><a href="#cash" aria-current={view === 'cash' ? 'page' : undefined}>Cash</a></>}{CARDS_ON && <a href="#spend" aria-current={view === 'spend' ? 'page' : undefined}>Spend</a>}<a href="#shop" className={CARDS_ON || DOLLARS_ON ? 'wide' : undefined} aria-current={view === 'shop' ? 'page' : undefined}>Shop</a><a href="#send" aria-current={view === 'send' ? 'page' : undefined}>Send</a><a href="#give" className={DOLLARS_ON ? 'wide' : undefined} aria-current={view === 'give' ? 'page' : undefined}>Give</a>{MARKET_ON && <a href="#market" aria-current={view === 'market' ? 'page' : undefined}>Market</a>}{COIN && view === 'home' && <a href="#coin">Coin</a>}</div>}
          {owner ? <button type="button" className="nav-cta" onClick={() => disconnect()} title="Disconnect wallet"><span className="wide">{owner.slice(0, 4)}</span>…{owner.slice(-4)}<span className="sr"> disconnect</span></button>
            : <button type="button" className="nav-cta" onClick={openWallet}>Connect<span className="wide"> wallet</span></button>}
        </nav>
        {view === 'shop' ? <Shop openWallet={openWallet} onCharge={track} /> : view === 'spend' ? <Spend prices={prices} balances={balances} openWallet={openWallet} onPaid={() => setTick((n) => n + 1)} />
          : view === 'order' ? <OrderPage prices={prices} balances={balances} openWallet={openWallet} onPaid={() => setTick((n) => n + 1)} />
          : view === 'cash' ? <CashPage prices={prices} balances={balances} openWallet={openWallet} onPaid={() => setTick((n) => n + 1)} />
          : view === 'market' ? <Market page={stall?.[1]} prices={prices} balances={balances} openWallet={openWallet} go={go} onPaid={(p) => onSent({ state: p.state, signature: p.signature, token: p.coin, units: p.units, to: p.listing.seller }, `Bought ${p.listing.title}`)} />
          : view === 'give' ? <Give prices={prices} balances={balances} openWallet={openWallet} onGiven={(g) => onSent({ state: g.state, signature: g.signature, token: 'sol', units: g.units, to: g.charity.sol }, `Gift to ${g.charity.name}`)} /> : (
          <main className={view === 'home' ? 'hero' : 'hero compact'}>
            <div className="pitch">
              {request === 'invalid' ? <><h1>This payment link is broken.</h1><p>Part of it is missing or was changed. Ask for a new one before you pay anything.</p></>
                : request ? <><h1>{request.shop ? `Pay ${request.name ?? 'the shop'}` : `${request.name ?? 'Someone'} is asking for ${requestAmount(request)}`}</h1><p>It goes straight from your wallet to theirs. JellyPay never holds it.</p></>
                : view === 'send' ? <><h1>Send some jelly</h1><p>Pay a friend, or share a link to get paid back.</p></>
                : <><h1>Pay with Jelly.</h1>{DOLLARS_ON ? <><p>Pay for online orders and send friends cash, using the jelly already in your wallet.</p><div className="row"><button type="button" className="button light" onClick={() => go('#order')}>Pay for an order</button><button type="button" className="button outline" onClick={() => go('#cash')}>Send cash</button></div></> : CARDS_ON ? <><p>Spend the jelly in your wallet at Taco Bell, Uber Eats and Starbucks, or take it at your own shop.</p><div className="row"><button type="button" className="button light" onClick={() => go('#spend')}>Spend jelly</button><button type="button" className="button outline" onClick={() => go('#shop')}>Take payments</button></div></>
                  : <><p>One button to check out online, at the counter or with a tap, using the jelly already in your wallet.</p><div className="row"><button type="button" className="button light" onClick={() => go('#shop')}>Take payments</button><button type="button" className="button outline" onClick={() => go('#send')}>Send jelly</button></div></>}</>}
            </div>
            {request === 'invalid' ? <div className="stage"><button type="button" className="button light" onClick={leave}>Go to JellyPay</button></div>
              : request ? <PayLink key={request.reference} request={request} {...shared} onLeave={leave} />
              : view === 'send' ? <Composer key="send" {...shared} recents={recents} onRequest={track} />
              : <Composer key="home" quick {...shared} recents={recents} onRequest={track} />}
          </main>
        )}
      </div>

      {mine.length > 0 && (view === 'send' || view === 'shop') && <Activity entries={mine} onOpen={setShareRef} />}

      {view === 'home' && <>
      {COIN && (
        <section className="notice" id="coin">
          <div><h2>The JellyPay coin</h2><p>Pay with {COIN_SYMBOL} at any JellyPay checkout. This is the only real one. Check the whole address, because copycats will use our name.</p><p>Don’t take our word for it. <a href={CODE_URL} target="_blank" rel="noreferrer">Read all of our code</a>, or <a href={PAYMENTS_URL} target="_blank" rel="noreferrer">see new JellyPay payments on Solana</a> as they come in.</p></div>
          <div className="address"><code>{COIN}</code><div className="row"><CopyButton text={COIN} label="Copy address" className="button" /><a className="button ghost" href={`https://solscan.io/token/${COIN}`} target="_blank" rel="noreferrer">See it on Solscan</a></div></div>
        </section>
      )}

      {CARDS_ON && <RealShops onOpen={() => go('#spend')} />}

      <section className="give-home" id="charities">
        <div><h2>Your jelly can do some good</h2><p>Pay a charity with any coin JellyPay takes. The team will give 50% of its {COIN_SYMBOL} creator fees to them too.</p>
          <button type="button" className="button" onClick={() => go('#give')}>Give some jelly</button></div>
        <CauseList />
      </section>

      <section className="how" id="how">
        <h2>Checkout in three taps</h2>
        <ol>
          <li><h3>Tap Pay with Jelly</h3><p>On a site, from a code at the till, or by touching your phone to a sticker.</p></li>
          <li><h3>Check the sheet</h3><p>See the shop, the total and the coin it will use. Switch coins if you like.</p></li>
          <li><h3>Approve it</h3><p>Confirm in your wallet with your face, finger or passcode. The shop knows in seconds.</p></li>
        </ol>
      </section>

      <ForShops onOpen={() => go('#shop')} />

      <section className="coins" id="coins">
        <div><h2>The right jelly, every time</h2><p>Copycat coins share the same names. JellyPay only sends these {COIN ? 'five' : 'four'}, matched by contract address, so a payment link can’t slip in a fake.</p></div>
        <ul>{TOKENS.map((t) => (
          <li key={t.id}><Mark id={t.id} /><div><b>{t.symbol}</b><span>{t.name}</span></div><span className="price">{prices[t.id] ? showPrice(prices[t.id]!) : 'No price'}</span>
            <a href={`https://solscan.io/token/${t.mint}`} target="_blank" rel="noreferrer" aria-label={`${t.symbol} contract on Solscan`}>{short(t.mint)}</a><CopyButton text={t.mint} /></li>
        ))}</ul>
      </section>

      <section className="costs" id="costs">
        <h2>JellyPay takes nothing</h2>
        <dl>
          <div><dt>JellyPay fee</dt><dd>$0</dd><p>On every payment, sent or received.</p></div>
          <div><dt>Solana network fee</dt><dd>About 0.000005 SOL</dd><p>Paid by the sender. Your wallet shows the exact amount.</p></div>
          <div><dt>First time they get a coin</dt><dd>About 0.002 SOL</dd><p>Solana charges the sender once to open an account for that coin.</p></div>
        </dl>
      </section>

      <section className="last"><h2>Open your till today.</h2><button type="button" className="button light" onClick={() => go('#shop')}>Take payments</button></section>
      </>}

      <footer>
        <p>JellyPay is an independent project. It is not run or approved by JellyJelly, Jelly Terminal, Venmo or Help Somebody{(CARDS_ON || view === 'spend') && ', or by Bitrefill or the shops whose cards it sells'}{(DOLLARS_ON || view === 'order' || view === 'cash') && ', or by Laso Finance, PayPal or any store you pay'}, or by the charities it lists. Coin prices can fall fast, and payments can’t be undone.</p>
        <p>{X_HANDLE && <a href={`https://x.com/${X_HANDLE}`} target="_blank" rel="noreferrer">JellyPay on X</a>} <a href={CODE_URL} target="_blank" rel="noreferrer">Our code</a> <a href={PAYMENTS_URL} target="_blank" rel="noreferrer">Payments on Solana</a> <a href="https://jellyterminal.fun" target="_blank" rel="noreferrer">Jelly Terminal</a> <a href="https://jup.ag" target="_blank" rel="noreferrer">Prices from Jupiter</a></p>
      </footer>

      {walletOpen && <WalletDialog onClose={closeWallet} />}
      {sharing?.kind === 'request' && <ShareDialog request={sharing.request} paid={sharing.paid} onClose={() => setShareRef(null)} />}
    </>
  )
}
