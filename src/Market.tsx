import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useConnection, useWallet } from '@solana/wallet-adapter-react'
import { PublicKey } from '@solana/web3.js'
import Jelly from './Jelly'
import { COIN_SYMBOL, X_HANDLE } from './launch'
import { cleanInput, showUnits, showUsd, unitsToNumber, usdToUnits } from './lib/amount'
import {
  claimFile, coverUrl, decide, fetchListings, fetchMine, fileFits, getMarketQuote, hideListing, listingLink, makeCover, MarketError, openAsWallet,
  openDesk, reloadDesk, reportListing, sendListing, showSize, usePurchases, type Desk, type DeskItem, type Listing, type Mine, type Purchase, type Signer, type Status,
} from './lib/market'
import { ABOUT_MAX, FILE_MAX, HOLD_TO_REPORT, HOLD_TO_SELL, KINDS, MARKET_COINS, PRICE_MAX, PRICE_MIN, readItem, REASONS, TITLE_MAX, TYPES, type Field, type Kind, type MarketCoin, type Reason } from './lib/market-rules'
import { PayError, preparePayment, waitForPayment, type Balances } from './lib/pay'
import { getToken, type Prices } from './lib/tokens'
import { CopyButton, Dialog, Mark, PayWithJelly, saveCoin, savedCoin, short, txUrl, useWhileVisible } from './ui'

export interface Paid { listing: Listing; coin: MarketCoin; units: bigint; signature: string; state: 'confirmed' | 'unknown' }
interface Shared { prices: Prices; balances: Balances | null; openWallet: () => void; go: (hash: string) => void; onPaid: (p: Paid) => void }

const ACCEPT = Object.entries(TYPES).flatMap(([ext, t]) => [`.${ext}`, t.mime]).join(',') + ',.jpeg'
const money = (n: number) => showUsd(n).replace(/\.00$/, '')
const said = (e: unknown, other: string) => (e instanceof MarketError || e instanceof PayError ? e.message : /reject|denied|cancel/i.test(e instanceof Error ? e.message : '') ? 'You declined in your wallet. Nothing happened.' : other)
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The connected wallet, if it can sign messages. Some hardware wallets can't. */
function useSigner(): Signer | null {
  const { publicKey, signMessage } = useWallet()
  return useMemo(() => (publicKey && signMessage ? { wallet: publicKey, sign: signMessage } : null), [publicKey, signMessage])
}
const CANT_SIGN = 'This wallet can’t sign messages, which the market needs. Try Phantom or Solflare.'

function PriceTag({ price }: { price: number }) {
  const text = money(price)
  return (
    <span className="price-tag" data-long={text.length > 4 || undefined}>
      <svg viewBox="9 11 46 37" aria-hidden="true"><path d="M10 43C10 22 19 12 32 12s22 10 22 31c0 5-7.300 5-7.300 0 0 5-7.300 5-7.300 0 0 5-7.400 5-7.400 0 0 5-7.300 5-7.300 0 0 5-7.400 5-7.400 0 0 5-7.300 5-7.300 0Z" /></svg>
      <b>{text}</b>
    </span>
  )
}

export default function Market({ page, ...shared }: Shared & { page?: string }) {
  const [items, setItems] = useState<Listing[] | null>(null)
  const [down, setDown] = useState<string | null>(null)
  const { files, change } = usePurchases()
  const load = useCallback(() => fetchListings().then((x) => { setItems(x); setDown(null) }).catch((e) => setDown(said(e, 'The market didn’t load.'))), [])
  useWhileVisible(() => void load(), 45_000)

  if (page === 'desk') return <DeskPage {...shared} />
  if (page === 'sell') return <Sell {...shared} onListed={load} />
  if (page) return <Piece key={page} id={page} listing={items?.find((i) => i.id === page)} loading={!items && !down} down={down} files={files} change={change} {...shared} />
  return <Shelf items={items} down={down} retry={load} files={files} go={shared.go} />
}

function Shelf({ items, down, retry, files, go }: { items: Listing[] | null; down: string | null; retry: () => void; files: Purchase[]; go: Shared['go'] }) {
  const [kind, setKind] = useState<Kind | 'all'>('all')
  const shown = items?.filter((i) => kind === 'all' || i.kind === kind) ?? []
  const mine = files.filter((f) => f.open)
  return (
    <>
      <main className="market">
        <header className="market-head">
          <div><h1>Jelly Market</h1><p>Art, music, templates and guides, sold by {COIN_SYMBOL} holders. Pay in jelly and the file opens right away.</p></div>
          <button type="button" className="button light" onClick={() => go('#market/sell')}>Sell a file</button>
        </header>
        {!!items?.length && (
          <div className="kinds" role="group" aria-label="Show">
            {(['all', ...Object.keys(KINDS)] as (Kind | 'all')[]).map((k) => <button type="button" key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>{k === 'all' ? 'Everything' : KINDS[k]}</button>)}
          </div>
        )}
        {shown.length > 0 ? (
          <ul className="shelf">{shown.map((i) => (
            <li key={i.id}><a href={`#market/${i.id}`} onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); go(`#market/${i.id}`) }}>
              <span className="cover"><img src={coverUrl(i.id)} alt="" width="500" height="500" loading="lazy" /><PriceTag price={i.price} /></span>
              <b>{i.title}</b><small>{i.file.ext.toUpperCase()} from {short(i.seller)}</small>
            </a></li>
          ))}</ul>
        ) : (
          <div className="shelf-empty" role="status">
            {down ? <><p>{down}</p><button type="button" className="button light" onClick={retry}>Try again</button></>
              : !items ? <p className="wait" aria-label="Loading the market"><i /><i /><i /></p>
              : items.length ? <p>No {KINDS[kind as Kind].toLowerCase()} yet. Got some? List the first one.</p>
              : <p>The shelves are empty. List the first file and it goes right here.</p>}
          </div>
        )}
      </main>
      {mine.length > 0 && (
        <div className="sheet-white"><section className="activity your-files">
          <h2>Your files</h2>
          <ul>{mine.map((f) => <li key={f.key}><div><b>{f.title}</b><span>{new Date(f.at).toLocaleDateString()}</span></div><div className="end"><a href={`#market/${f.id}`}>Open</a></div></li>)}</ul>
          <p className="hint">Saved in this browser. On another device, connect the wallet you paid with and open the same listing.</p>
        </section></div>
      )}
      <div className="sheet-white"><section className="how market-how">
        <h2>How the market works</h2>
        <ol>
          <li><h3>You pay the seller</h3><p>The jelly goes from your wallet to theirs. JellyPay takes nothing and never holds it.</p></li>
          <li><h3>Solana is the receipt</h3><p>Once the payment shows up there, the file opens for the wallet that paid.</p></li>
          <li><h3>It stays yours</h3><p>Come back with the same wallet to open it again, even if the seller stops selling it.</p></li>
        </ol>
      </section></div>
    </>
  )
}

/** One listing: look, pay, open. */
function Piece({ id, listing, loading, down, files, change, prices, balances, openWallet, go, onPaid }: Shared & {
  id: string; listing?: Listing; loading: boolean; down: string | null; files: Purchase[]; change: ReturnType<typeof usePurchases>['change']
}) {
  const { connection } = useConnection()
  const { publicKey, sendTransaction } = useWallet()
  const signer = useSigner(), me = publicKey?.toBase58()
  const kept = files.find((f) => f.id === id)
  const [picked, setPicked] = useState<MarketCoin | null>(null)
  const [quoted, setQuoted] = useState<{ coin: MarketCoin; units: bigint; at: number } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [bought, setBought] = useState(false)
  const [file, setFile] = useState<{ url: string; name: string } | null>(null)
  const [slow, setSlow] = useState(false)
  const [reporting, setReporting] = useState(false)
  const lock = useRef(false)

  const cost = (c: MarketCoin) => (!listing ? null : quoted?.coin === c && Date.now() - quoted.at < 30_000 ? quoted.units : prices[c] ? usdToUnits(String(listing.price), prices[c]!, getToken(c).decimals) : null)
  const enough = (c: MarketCoin) => { const n = cost(c); return !!balances && !!n && balances[c] >= n }
  const saved = savedCoin() as MarketCoin
  // Their usual coin, or the first one that covers it.
  const usual = MARKET_COINS.includes(saved) ? saved : 'jellypay'
  const coin = picked ?? (balances && !enough(usual) ? MARKET_COINS.find(enough) : undefined) ?? usual
  const t = getToken(coin), units = cost(coin), own = !!me && listing?.seller === me

  // Someone may have paid with this wallet on another device.
  useEffect(() => {
    setBought(false)
    if (!publicKey || !listing || own || kept) return
    let on = true
    getMarketQuote(id, publicKey, 'jellypay', true).then((q) => { if (on && q.bought) setBought(true) }).catch(() => {})
    return () => { on = false }
  }, [id, me, !listing, own, !kept])

  const collect = useCallback(async (p: Purchase) => {
    const got = await claimFile({ id: p.id, key: p.key, claim: p.claim, signature: p.signature })
    if (!('url' in got)) return false
    setFile(got); setSlow(false)
    if (!p.open) change((all) => all.map((f) => (f.key === p.key ? { ...f, open: true } : f)))
    return true
  }, [change])
  // Links to the file only last two minutes, so keep a fresh one ready. This also picks up a payment that was still on its way.
  const [refused, setRefused] = useState<string | null>(null)
  useWhileVisible(() => { if (kept && !busy) collect(kept).then((ok) => { if (!ok) setSlow(true) }).catch((e) => { if (e instanceof MarketError && [403, 404, 410].includes(e.status)) setRefused(e.message) }) }, file ? 80_000 : 6000, !!kept && !refused)

  const buy = async () => {
    setError(null)
    if (!publicKey) return openWallet()
    if (!listing || !units || lock.current) return
    lock.current = true
    let key = '', sent = false
    try {
      setBusy('Checking the price…')
      const q = await getMarketQuote(id, publicKey, coin, false)
      if (q.bought) return
      const exact = BigInt(q.units)
      setQuoted({ coin, units: exact, at: Date.now() })
      if (q.to !== listing.seller || exact > (units * 103n) / 100n) throw new PayError('The price just moved. Check the new amount, then pay.')
      const { tx, lastValidBlockHeight } = await preparePayment(connection, { from: publicKey, to: new PublicKey(q.to), token: t, units: exact, receipt: new PublicKey(q.receipt), reference: new PublicKey(q.key) })
      key = q.key
      // Kept before the money moves, so a closed tab can't lose it.
      const p: Purchase = { id, title: listing.title, key, claim: q.claim, buyer: publicKey.toBase58(), at: Date.now() }
      setBusy('Approve in your wallet…')
      change((all) => [p, ...all.filter((f) => f.id !== id)])
      const signature = await sendTransaction(tx, connection)
      sent = true
      change((all) => all.map((f) => (f.key === key ? { ...f, signature } : f)))
      setBusy('Confirming…')
      const state = await waitForPayment(connection, signature, lastValidBlockHeight)
      if (state === 'failed') { change((all) => all.filter((f) => f.key !== key)); throw new PayError('Solana rejected this payment. Your jelly is still in your wallet.') }
      onPaid({ listing, coin, units: exact, signature, state })
      setBusy('Opening your file…')
      for (let i = 0; i < 12; i++) {
        if (await collect({ ...p, signature }).catch(() => false)) return
        await pause(2000)
      }
      setSlow(true)
    } catch (e) {
      const no = /reject|denied|cancel/i.test(e instanceof Error ? e.message : '')
      if (key && !sent && no) change((all) => all.filter((f) => f.key !== key))
      setError(key && !no && !(e instanceof PayError) ? 'Couldn’t tell if the payment went through. Check your wallet’s recent activity before you try again.' : said(e, 'Couldn’t set up the payment. Nothing was sent. Try again.'))
    } finally { lock.current = false; setBusy(null) }
  }
  const openAgain = async () => {
    setError(null)
    if (!signer) return setError(CANT_SIGN)
    try { setBusy('Approve in your wallet…'); setFile(await openAsWallet(id, signer)) } catch (e) { setError(said(e, 'Couldn’t open it. Try again.')) } finally { setBusy(null) }
  }

  const title = listing?.title ?? kept?.title ?? (file ? 'Your file' : undefined)
  if (!title) return (
    <main className="hero compact"><div className="pitch"><h1>{loading ? 'One moment' : 'This listing is gone'}</h1><p>{loading ? 'Getting this listing.' : down ?? 'It isn’t for sale any more. If you already paid for it, you can still open the file with the wallet you used.'}</p></div>
      <div className="stage">{!loading && <div className="panel gone">
        {error && <p className="alert" role="alert">{error}</p>}
        {!down && <button type="button" className="button" disabled={!!busy} onClick={() => (publicKey ? void openAgain() : openWallet())}>{busy ?? (publicKey ? 'Open a file I paid for' : 'Connect the wallet I used')}</button>}
        <button type="button" className={down ? 'button' : 'button ghost'} onClick={() => go('#market')}>Back to the market</button></div>}</div></main>
  )
  const paying = !!busy && busy !== 'Approve in your wallet…'
  return (
    <main className="hero compact piece">
      <div className="piece-look">
        <a className="back" href="#market" onClick={(e) => { e.preventDefault(); go('#market') }}>All listings</a>
        {listing && <img className="piece-cover" src={coverUrl(id)} alt={`Preview of ${title}`} width="1000" height="1000" />}
        <h1>{title}</h1>
        {listing && <p className="piece-about">{listing.about}</p>}
        {listing && <dl className="piece-facts"><div><dt>You get</dt><dd>One {listing.file.ext.toUpperCase()} file, {showSize(listing.file.size)}</dd></div><div><dt>Seller</dt><dd><a href={`https://solscan.io/account/${listing.seller}`} target="_blank" rel="noreferrer">{short(listing.seller)}</a></dd></div></dl>}
        {listing && !own && <button type="button" className="quiet" onClick={() => setReporting(true)}>Report this listing</button>}
      </div>
      <div className="stage">
        <Jelly nudge={file ? 'open' : coin}><p className="amount-text"><span>{listing ? money(listing.price) : 'Yours'}</span>{file && listing && <small>Paid</small>}</p></Jelly>
        {file ? (
          <div className="panel done" role="status"><h2>It’s yours</h2><p>Your file is ready. Save a copy somewhere safe.</p>
            <a className="button" href={file.url} target="_blank" rel="noreferrer">Open {file.name}</a>
            {kept?.signature && <a className="quiet as-link" href={txUrl(kept.signature)} target="_blank" rel="noreferrer">View payment</a>}
          </div>
        ) : refused ? <div className="panel done" role="status"><h2>This can’t be opened</h2><p>{refused}</p></div>
        : kept && !busy && !error ? (
          <div className="panel done" role="status"><h2>{slow ? 'Waiting for Solana' : 'Opening your file'}</h2><p className="wait" aria-hidden="true"><i /><i /><i /></p>
            <p>{slow ? 'Your payment hasn’t shown up yet. This page keeps checking and opens the file when it does. Don’t pay again.' : 'This takes a few seconds.'}</p>
            {kept.signature ? <a className="quiet as-link" href={txUrl(kept.signature)} target="_blank" rel="noreferrer">View payment</a>
              : slow && <button type="button" className="quiet" onClick={() => { change((all) => all.filter((f) => f.key !== kept.key)); setSlow(false) }}>I didn’t pay</button>}
          </div>
        ) : bought ? (
          <div className="panel done"><h2>You already own this</h2><p>This wallet paid for it before. Sign to prove it’s yours, and the file opens. Signing is free.</p>
            {error && <p className="alert" role="alert">{error}</p>}<button type="button" className="button" disabled={!!busy} onClick={() => void openAgain()}>{busy ?? 'Open my file'}</button></div>
        ) : own ? (
          <div className="panel done"><h2>This is your listing</h2><p>Share the link. Payments land straight in your wallet.</p><CopyButton text={listingLink(id)} label="Copy link" className="button" /><button type="button" className="quiet" onClick={() => go('#market/sell')}>Manage my listings</button></div>
        ) : (
          <form className="panel" onSubmit={(e) => { e.preventDefault(); void buy() }}>
            <fieldset className="coin-list" disabled={!!busy}><legend>Pay with</legend>
              {MARKET_COINS.map((c) => { const n = cost(c), x = getToken(c); return (
                <label key={c} className={c === coin ? 'on' : ''}><input type="radio" name="coin" checked={c === coin} onChange={() => { setPicked(c); saveCoin(c); setError(null) }} /><Mark id={c} />
                  <span><b>{n ? `${showUnits(n, x.decimals)} ${x.symbol}` : x.symbol}</b><small>{balances ? `${showUnits(balances[c], x.decimals)} available` : n ? 'At the live price' : 'Getting the price…'}</small></span></label>
              ) })}
            </fieldset>
            {balances && units && !enough(coin) && !busy && <p className="alert">You don’t have enough {t.symbol} for this. Pick another coin or top up your wallet.</p>}
            {error && <p className="alert" role="alert">{error}</p>}
            <PayWithJelly disabled={!!busy || (!!publicKey && (!units || !balances || !enough(coin)))}>{busy ?? undefined}</PayWithJelly>
            <p className="hint">{paying ? 'Keep this page open.' : 'You’re paying the seller directly, and it can’t be reversed. Look closely before you pay.'}</p>
          </form>
        )}
      </div>
      {reporting && listing && <ReportDialog listing={listing} balances={balances} prices={prices} openWallet={openWallet} onClose={() => setReporting(false)} />}
    </main>
  )
}

function ReportDialog({ listing, balances, prices, openWallet, onClose }: { listing: Listing; balances: Balances | null; prices: Prices; openWallet: () => void; onClose: () => void }) {
  const signer = useSigner(), { publicKey } = useWallet()
  const [why, setWhy] = useState<Reason>('stolen')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const worth = (c: MarketCoin) => (balances && prices[c] ? unitsToNumber(balances[c], getToken(c).decimals) * prices[c]! : 0)
  const best = [...MARKET_COINS].sort((a, b) => worth(b) - worth(a))[0]
  const send = async () => {
    setNote(null)
    if (!publicKey) { onClose(); return openWallet() }
    if (!signer) return setNote(CANT_SIGN)
    setBusy(true)
    try { await reportListing(listing.id, why, best, signer); setDone(true) } catch (e) { setNote(said(e, 'The report didn’t send. Try again.')) } finally { setBusy(false) }
  }
  return (
    <Dialog title={done ? 'Report sent' : 'Report this listing'} onClose={onClose}>
      {done ? <p role="status">Thanks. A person will look at it.</p> : <>
        <fieldset className="reasons" disabled={busy}><legend className="sr">Reason</legend>{Object.entries(REASONS).map(([k, text]) => <label key={k}><input type="radio" name="why" checked={why === k} onChange={() => setWhy(k as Reason)} />{text}</label>)}</fieldset>
        {note && <p className="alert" role="alert">{note}</p>}
        <button type="button" className="button" disabled={busy} onClick={() => void send()}>{busy ? 'Sending…' : publicKey ? 'Send report' : 'Connect wallet'}</button>
        <p className="hint">Your wallet needs ${HOLD_TO_REPORT} of any jelly coin, which keeps spam out. {X_HANDLE && <>Or <a href={`https://x.com/${X_HANDLE}`} target="_blank" rel="noreferrer">message us on X</a>.</>}</p>
      </>}
    </Dialog>
  )
}

function Drop({ id, label, help, accept, name, invalid, disabled, onPick, children }: { id: string; label: string; help: string; accept: string; name?: string; invalid?: string | false; disabled?: boolean; onPick: (f: File) => void; children?: ReactNode }) {
  return (
    <div className="field drop-field">
      <label htmlFor={id}>{label}</label>
      <div className="drop" data-on={!!name || undefined} data-bad={!!invalid || undefined}>
        {children}<span><b>{name ?? 'Choose a file'}</b><small>{help}</small></span>
        <input id={id} type="file" accept={accept} disabled={disabled} aria-invalid={!!invalid} aria-describedby={`${id}-help`} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onPick(f) }} />
      </div>
      <p id={`${id}-help`} className="field-error" role="alert">{invalid}</p>
    </div>
  )
}

const STATUS: Record<Status, string> = { waiting: 'Being checked', live: 'On the market', hidden: 'Taken down', removed: 'Removed by JellyPay' }

function Sell({ prices, balances, openWallet, go, onListed }: Shared & { onListed: () => void }) {
  const { publicKey } = useWallet(), signer = useSigner(), me = publicKey?.toBase58()
  const [title, setTitle] = useState(''), [about, setAbout] = useState(''), [kind, setKind] = useState<Kind>('art'), [price, setPrice] = useState('')
  const [file, setFile] = useState<File | null>(null), [cover, setCover] = useState<{ blob: Blob; url: string } | null>(null)
  const [agreed, setAgreed] = useState(false), [tried, setTried] = useState(false)
  const [bad, setBad] = useState<{ field?: string; text: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [done, setDone] = useState<{ id: string; status: Status } | null>(null)
  const [mine, setMine] = useState<Mine[]>([])
  const [sure, setSure] = useState<string | null>(null)
  const top = useRef<HTMLDivElement>(null)

  const refresh = useCallback(() => { if (me) fetchMine(me).then(setMine).catch(() => {}); else setMine([]) }, [me])
  useEffect(refresh, [refresh])
  useWhileVisible(refresh, 30_000, !!me)

  const checked = readItem({ title, about, kind, price, file: file && { name: file.name, size: file.size } })
  /** Changing one field shouldn't hide what's wrong with another. */
  const clear = (f: string) => setBad((b) => (b?.field && b.field !== f ? b : null))
  const wrong = (f: string) => (bad?.field === f && bad.text) || (tried && (f === 'cover' ? !cover && 'Add a picture.' : checked.errors[f as Field]))
  const worth = balances && prices.jellypay ? unitsToNumber(balances.jellypay, getToken('jellypay').decimals) * prices.jellypay : null
  const short_ = worth !== null && worth < HOLD_TO_SELL

  const submit = async () => {
    setBad(null)
    if (!publicKey) return openWallet()
    setTried(true)
    if (checked.error || !cover) { const f = !cover ? 'cover' : checked.field; return document.getElementById(`sell-${f}`)?.focus() }
    if (!agreed) return setBad({ text: 'Confirm it’s yours to sell first.' })
    if (!signer) return setBad({ text: CANT_SIGN })
    try {
      const out = await sendListing(checked.item!, file!, cover.blob, signer, setBusy)
      setDone(out); setTitle(''); setAbout(''); setPrice(''); setFile(null); setCover(null); setTried(false); setAgreed(false)
      onListed(); refresh(); top.current?.scrollIntoView({ block: 'center' })
    } catch (e) { setBad({ field: e instanceof MarketError ? e.field : undefined, text: said(e, 'Couldn’t list it. Try again.') }) } finally { setBusy(null) }
  }
  const pickFile = async (f: File) => { clear('file'); setFile(f); if (f.size && !(await fileFits(f).catch(() => true))) { setFile(null); setBad({ field: 'file', text: `That isn’t a file we can sell. Use ${Object.keys(TYPES).join(', ').toUpperCase()}.` }) } }
  const pickCover = async (f: File) => { clear('cover'); try { const blob = await makeCover(f); setCover({ blob, url: URL.createObjectURL(blob) }) } catch (e) { setBad({ field: 'cover', text: said(e, 'That picture didn’t open. Try another.') }) } }
  const hide = async (id: string) => {
    if (sure !== id) return setSure(id)
    setSure(null); setBad(null)
    if (!signer) return setBad({ field: 'mine', text: CANT_SIGN })
    try { await hideListing(id, signer); refresh(); onListed() } catch (e) { setBad({ field: 'mine', text: said(e, 'Couldn’t take it down. Try again.') }) }
  }
  const lost = bad && !['title', 'about', 'price', 'file', 'cover', 'mine'].includes(bad.field ?? '')

  return (
    <main className="shop sell">
      <a className="back" href="#market" onClick={(e) => { e.preventDefault(); go('#market') }}>All listings</a>
      <h1>Sell a file</h1>
      <p className="sell-lead">Buyers pay your wallet directly, and JellyPay takes nothing.</p>
      <div className="tool" ref={top}>
        {done ? (
          <div className="done sold" role="status"><h2>{done.status === 'live' ? 'It’s on the market' : 'Got it. We’re checking it'}</h2>
            <p>{done.status === 'live' ? 'Share the link and get paid in jelly.' : 'A person looks at every new file before it goes up. You’ll see it change below when it’s live.'}</p>
            {done.status === 'live' && <CopyButton text={listingLink(done.id)} label="Copy link" className="button" />}
            <button type="button" className="quiet" onClick={() => setDone(null)}>List another file</button></div>
        ) : (
          <form className="sell-form" noValidate onSubmit={(e) => { e.preventDefault(); void submit() }}>
            <Drop id="sell-cover" label="Picture" help="PNG, JPG or WEBP. Everyone can see it, so don’t use the full file." accept="image/png,image/jpeg,image/webp" name={cover ? 'Change picture' : undefined} invalid={wrong('cover')} disabled={!!busy} onPick={(f) => void pickCover(f)}>{cover && <img src={cover.url} alt="" width="56" height="56" />}</Drop>
            <Drop id="sell-file" label="What you’re selling" help={file ? showSize(file.size) : `${Object.keys(TYPES).join(', ').toUpperCase()}, up to ${FILE_MAX / 1024 / 1024} MB. Only buyers get it.`} accept={ACCEPT} name={file?.name} invalid={wrong('file')} disabled={!!busy} onPick={(f) => void pickFile(f)} />
            <div className="field"><label htmlFor="sell-title">Name</label><input id="sell-title" value={title} maxLength={TITLE_MAX} disabled={!!busy} autoComplete="off" aria-invalid={!!wrong('title')} aria-describedby="sell-title-help" onChange={(e) => { clear('title'); setTitle(e.target.value) }} /><p id="sell-title-help" className="field-error" role="alert">{wrong('title')}</p></div>
            <div className="field"><label htmlFor="sell-about">What the buyer gets</label><textarea id="sell-about" rows={3} value={about} maxLength={ABOUT_MAX} disabled={!!busy} aria-invalid={!!wrong('about')} aria-describedby="sell-about-help" onChange={(e) => { clear('about'); setAbout(e.target.value) }} /><p id="sell-about-help" className="field-error" role="alert">{wrong('about')}</p></div>
            <fieldset className="field" disabled={!!busy}><legend>Kind</legend><div className="modes fourths">{(Object.keys(KINDS) as Kind[]).map((k) => <button type="button" key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>{KINDS[k]}</button>)}</div></fieldset>
            <div className="field"><label htmlFor="sell-price">Price in dollars <small>${PRICE_MIN} to ${PRICE_MAX}</small></label><input id="sell-price" inputMode="decimal" value={price} placeholder="5" disabled={!!busy} autoComplete="off" aria-invalid={!!wrong('price')} aria-describedby="sell-price-help" onChange={(e) => { clear('price'); setPrice(cleanInput(e.target.value, 2).slice(0, 6)) }} /><p id="sell-price-help" className="field-error" role="alert">{wrong('price')}</p></div>
            <label className="agree"><input type="checkbox" checked={agreed} disabled={!!busy} onChange={(e) => { setAgreed(e.target.checked); clear('agree') }} /><span>I made this or have the right to sell it. It isn’t a gift card, account or key, and nothing in it is adult or illegal.</span></label>
            {short_ && <p className="alert">Selling here takes ${HOLD_TO_SELL} of {COIN_SYMBOL} in your wallet. You have about {showUsd(worth!)}.</p>}
            {lost && <p className="alert" role="alert">{bad.text}</p>}
            <button className="button" disabled={!!busy || short_}>{busy ?? (publicKey ? 'List it' : 'Connect wallet')}</button>
            <p className="hint">You keep ${HOLD_TO_SELL} of {COIN_SYMBOL} in your wallet to sell. We only look at the balance. Your wallet will ask you to sign, which is free.</p>
          </form>
        )}
        <div className="sell-side">
          <div className="sample" aria-hidden="true"><span className="cover">{cover ? <img src={cover.url} alt="" /> : <i />}<PriceTag price={Number(price) || 5} /></span><b>{title || 'Your file'}</b><small>{(checked.item && file ? file.name.split('.').pop()! : 'pdf').toUpperCase()} from {me ? short(me) : 'you'}</small></div>
          {mine.length > 0 && <div className="mine"><h2>Your listings</h2>
            <ul>{mine.map((m) => <li key={m.id}><div><b>{m.title}</b><span>{money(m.price)}, {STATUS[m.status].toLowerCase()}</span></div>
              <div className="end">{m.status === 'live' && <CopyButton text={listingLink(m.id)} label="Copy link" />}{(m.status === 'live' || m.status === 'waiting') && <button type="button" className="quiet" onClick={() => void hide(m.id)}>{sure === m.id ? 'Yes, take it down' : 'Take down'}</button>}</div></li>)}</ul>
            {bad?.field === 'mine' && <p className="alert" role="alert">{bad.text}</p>}</div>}
        </div>
      </div>
    </main>
  )
}

/** For the wallets that run the market. Everyone else is turned away by the server, not by this page. */
function DeskPage({ openWallet }: Shared) {
  const { publicKey } = useWallet(), signer = useSigner(), me = publicKey?.toBase58()
  const [desk, setDesk] = useState<Desk | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sure, setSure] = useState<string | null>(null)
  useEffect(() => setDesk(null), [me])
  const run = async (f: () => Promise<unknown>) => { setBusy(true); setError(null); try { await f() } catch (e) { setError(said(e, 'That didn’t work. Try again.')); if (e instanceof MarketError && e.status === 403) setDesk(null) } finally { setBusy(false) } }
  const enter = () => { if (!publicKey) return openWallet(); if (!signer) return setError(CANT_SIGN); void run(async () => setDesk(await openDesk(signer))) }
  const move = (i: DeskItem, m: 'approve' | 'remove' | 'block' | 'keep') => {
    if ((m === 'remove' || m === 'block') && sure !== i.id + m) return setSure(i.id + m)
    setSure(null)
    void run(async () => { await decide(i.id, m, me!, desk!.pass); setDesk(await reloadDesk(me!, desk!.pass)) })
  }
  const groups: [string, DeskItem[]][] = desk ? [
    ['Waiting for you', desk.items.filter((i) => i.status === 'waiting')], ['Reported', desk.items.filter((i) => i.status !== 'waiting' && i.reports.length)],
    ['On the market', desk.items.filter((i) => i.status === 'live' && !i.reports.length)], ['Taken down by the seller', desk.items.filter((i) => i.status === 'hidden' && !i.reports.length)],
  ] : []
  return (
    <main className="shop desk">
      <h1>Market desk</h1>
      {error && <p className="alert" role="alert">{error}</p>}
      {!desk ? <div className="shop-empty"><p>Sign in with the wallet that runs the market.</p><button type="button" className="button light" disabled={busy} onClick={enter}>{busy ? 'Approve in your wallet…' : publicKey ? 'Sign in' : 'Connect wallet'}</button></div> : <>
        <p className="sell-lead">Open each file before you approve it. Storage used: {showSize(desk.used)} of 900 MB.</p>
        {!desk.items.length && <p className="sell-lead">Nothing here yet.</p>}
        {groups.map(([name, list]) => list.length > 0 && <section key={name} className="tool desk-group"><h2>{name}</h2><ul>{list.map((i) => (
          <li key={i.id}><img src={i.cover} alt={`Picture for ${i.title}`} width="140" height="140" />
            <div><h3>{i.title}</h3><p>{i.about}</p><p className="hint">{money(i.price)}, {KINDS[i.kind].toLowerCase()}, from <a href={`https://solscan.io/account/${i.seller}`} target="_blank" rel="noreferrer">{short(i.seller)}</a></p>
              {i.reports.map((r) => <p key={r.by} className="alert">{REASONS[r.why]}, says {short(r.by)}</p>)}
              <div className="desk-moves"><a className="quiet as-link" href={i.url} target="_blank" rel="noreferrer">Open {i.name} ({showSize(i.file.size)})</a>
                {i.status === 'waiting' && <button type="button" className="button" disabled={busy} onClick={() => move(i, 'approve')}>Approve</button>}
                {i.status !== 'waiting' && i.reports.length > 0 && <button type="button" className="button ghost" disabled={busy} onClick={() => move(i, 'keep')}>It’s fine</button>}
                <button type="button" className="button ghost" disabled={busy} onClick={() => move(i, 'remove')}>{sure === `${i.id}remove` ? 'Yes, delete it' : i.status === 'waiting' ? 'Reject' : 'Remove'}</button>
                <button type="button" className="quiet" disabled={busy} onClick={() => move(i, 'block')}>{sure === `${i.id}block` ? 'Yes, block and delete all' : 'Block seller'}</button></div></div></li>))}</ul></section>)}
        <button type="button" className="button light" disabled={busy} onClick={() => void run(async () => setDesk(await reloadDesk(me!, desk.pass)))}>Refresh</button>
      </>}
    </main>
  )
}
