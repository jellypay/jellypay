import { useEffect, useRef, useState } from 'react'
import { useConnection, useWallet } from '@solana/wallet-adapter-react'
import { Keypair } from '@solana/web3.js'
import QRCode from 'qrcode'
import Jelly from './Jelly'
import { showUnits, usdToUnits } from './lib/amount'
import { symbolOf, type Balances, type Payment } from './lib/pay'
import { NAME_MAX } from './lib/request'
import { dollars, list, MAX_CENTS, MAX_PEOPLE, readLine, readTab, shareKey, shares, tabLink, type Seen, type Tab } from './lib/split'
import { getToken, type Prices, type TokenId } from './lib/tokens'
import type { SavedTab, Settled } from './store'
import { CopyButton, Mark, PayWithJelly, saveCoin, savedCoin, short, TokenPicker, txUrl, useWhileVisible } from './ui'
import { usePay, type Result } from './usePay'

const NAME_KEY = 'jellypay.name'
const what = (t: Tab) => t.note ?? 'The bill'
/** "Dinner" reads better as "dinner" mid-sentence, but "NYC trip" must stay as it is. */
const inside = (s: string) => (/^\p{Lu}\p{Ll}/u.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s)

/** JellyPay's half of the chat: the sums, or the one thing that's still missing. */
function answer(line: string, mine: boolean) {
  const { cents, who, note } = readLine(line)
  if (!line.trim()) return { say: 'What did it cost, and who was there?' }
  if (!cents) return { say: 'How much was it? Add the total, like 84.' }
  if (cents > MAX_CENTS) return { say: `That’s over the limit. Keep it to ${dollars(MAX_CENTS)} or less.` }
  if (!who.length) return { say: `${dollars(cents)}${note ? ` for ${inside(note)}` : ''}. Who was there? Add “with” and their names.`, cents }
  if (who.length > MAX_PEOPLE) return { say: `That’s ${who.length} people. One link can hold ${MAX_PEOPLE}.` }
  const owed = shares({ cents, who, mine })
  if (!owed.every(Boolean)) return { say: 'That’s less than a cent each. Try a bigger total.' }
  const even = owed.every((c) => c === owed[0])
  return { say: `${list(who)} ${who.length > 1 ? `owe you ${even ? '' : 'about '}${dollars(owed.at(-1)!)} each` : `owes you ${dollars(owed[0])}`}.`, cents, each: owed.at(-1)!, ready: { cents, who, note } }
}

export function SplitPage({ tabs, openWallet, onMade }: { tabs: SavedTab[]; openWallet: () => void; onMade: (t: Tab) => void }) {
  const { publicKey } = useWallet()
  const [line, setLine] = useState('')
  const [mine, setMine] = useState(true)
  const [name, setName] = useState(() => localStorage.getItem(NAME_KEY) ?? '')
  const [tried, setTried] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null), nameBox = useRef<HTMLInputElement>(null)
  const { say, each, ready } = answer(line, mine), me = name.replace(/,/g, '').trim(), owner = publicKey?.toBase58()
  const yours = tabs.filter((t) => t.tab.to === owner)

  const make = () => {
    setTried(true)
    if (!ready) return box.current?.focus()
    if (!me) return nameBox.current?.focus()
    if (!owner) return openWallet()
    localStorage.setItem(NAME_KEY, me)
    onMade({ to: owner, reference: Keypair.generate().publicKey.toBase58(), mine, name: me, ...ready })
  }

  return (
    <>
      <main className="hero compact">
        <div className="pitch"><h1>Split it in one text</h1><p>Type what it cost and who was there. Everyone gets the same link, and pays you back in jelly.</p></div>
        <form className="stage" noValidate onSubmit={(e) => { e.preventDefault(); make() }}>
          <Jelly nudge={String(each) + mine}><p className="amount-text" data-empty={each ? undefined : ''}><span>{dollars(each ?? 0)}</span><small>each</small></p></Jelly>
          <div className="panel">
            <div className="chat">
              <label className="sent"><span className="sr">What did it cost, and who was there?</span>
                <span className="grow-tall" data-value={line || 'dinner 84 with sam jo kim'}><textarea ref={box} rows={1} value={line} maxLength={400} placeholder="dinner 84 with sam jo kim" enterKeyHint="done" autoComplete="off" spellCheck={false} aria-describedby="answer"
                  onChange={(e) => setLine(e.target.value.replace(/\n/g, ' '))} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); make() } }} /></span></label>
              <p className="got" id="answer" role="status" data-bad={tried && !ready ? '' : undefined}>{say}</p>
            </div>
            <label className="agree"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /><span>Part of it was mine, so count me in</span></label>
            <div className="field"><label htmlFor="payee">Your name</label>
              <input ref={nameBox} id="payee" value={name} maxLength={NAME_MAX} autoComplete="given-name" aria-invalid={tried && !me} aria-describedby="payee-help" onChange={(e) => setName(e.target.value)} />
              <p id="payee-help" className="field-error" role="alert">{tried && !me && 'Add your name, so they know who they’re paying.'}</p></div>
            <button className="button">{owner || !ready ? 'Get the link' : 'Connect wallet'}</button>
            <p className="hint">Free, and it goes straight to your wallet. What it was for is public on Solana once someone pays. Names aren’t.</p>
          </div>
        </form>
      </main>
      {yours.length > 0 && <div className="sheet-white"><section className="activity tabs">
        <h2>Your bills</h2>
        <ul>{yours.map(({ tab, at, paid }) => {
          const n = Object.values(paid).filter((p) => p.verdict !== 'short').length, all = n === tab.who.length
          return <li key={tab.reference}><Bit on={all} /><div><b>{what(tab)}, {dollars(tab.cents)}</b><span>{list(tab.who)}, {new Date(at).toLocaleDateString()}</span></div>
            <div className="end"><b className={all ? 'is-paid' : ''}>{all ? 'All paid' : `${n} of ${tab.who.length} paid`}</b><a href={tabLink(tab, '')}>Open</a></div></li>
        })}</ul>
        <p className="hint">Saved in this browser only. The payments themselves are on Solana.</p>
      </section></div>}
    </>
  )
}

/** One person's little jelly. It fills in when they pay. */
const Bit = ({ on }: { on: boolean }) => (
  <svg className="bit" data-on={on ? '' : undefined} viewBox="8 10 48 40" aria-hidden="true"><path className="b" d="M10 43C10 22 19 12 32 12s22 10 22 31c0 5-7.300 5-7.300 0 0 5-7.300 5-7.300 0 0 5-7.400 5-7.400 0 0 5-7.300 5-7.300 0 0 5-7.400 5-7.400 0 0 5-7.300 5-7.300 0Z" />{on && <path className="c" d="m24 30 6 6 11-12" />}</svg>
)

const amountOf = (p: { units: bigint | string; token: TokenId }) => `${showUnits(BigInt(p.units), getToken(p.token).decimals)} ${symbolOf(p.token)}`
const good = (p?: { verdict?: string }) => !!p && p.verdict !== 'short'

export function TabPage({ tab, saved, prices, balances, openWallet, onSent, onPaid, go }: {
  tab: Tab; saved?: SavedTab; prices: Prices; balances: Balances | null; openWallet: () => void
  onSent: (r: Result, note?: string) => void; onPaid: (paid: Record<number, Settled>) => void; go: (hash: string) => void
}) {
  const { connection } = useConnection()
  const { publicKey } = useWallet()
  const [paid, setPaid] = useState<Record<number, Settled>>(saved?.paid ?? {})
  const [check, setCheck] = useState<'checking' | 'clear' | 'failed'>('checking')
  const [picked, setPicked] = useState<number | null>(tab.who.length === 1 ? 0 : null)
  const [token, setToken] = useState<TokenId>(savedCoin)
  const [choosing, setChoosing] = useState(false)
  const [result, setResult] = useState<(Result & { person: number }) | null>(null)
  const [taken, setTaken] = useState(false)
  const paying = useRef(0), seen = useRef<Seen>(new Map()), looking = useRef<Promise<Record<number, Settled>> | null>(null)
  const { pay, busy, error } = usePay((r, n) => { setResult({ ...r, person: paying.current }); onSent(r, n) })

  const owed = shares(tab), due = owed.reduce((a, b) => a + b, 0), own = publicKey ? publicKey.toBase58() === tab.to : !!saved
  const isIn = (i: number) => good(paid[i]) || (result?.person === i && result.state === 'confirmed')
  const left = owed.reduce((n, c, i) => n + (isIn(i) ? 0 : c), 0), done = left === 0

  /** Two looks never run at once, and whoever asks second gets the first one's answer. */
  const look = () => looking.current ??= readTab(connection, tab, seen.current).then((found) => {
    const next: Record<number, Settled> = {}
    found.forEach((p: Payment, i) => { next[i] = { ...p, units: p.units.toString() } })
    setPaid((old) => {
      const all = { ...next, ...Object.fromEntries(Object.entries(old).filter(([i, p]) => good(p) || !next[+i])) }
      return JSON.stringify(all) === JSON.stringify(old) ? old : all
    })
    setCheck('clear')
    return next
  }).finally(() => { looking.current = null })

  const opened = useRef(Date.now()), looked = useRef(0)
  useWhileVisible(() => {
    if (busy || (Date.now() - opened.current > 180_000 && Date.now() - looked.current < 20_000)) return
    looked.current = Date.now()
    look().catch(() => setCheck((c) => (c === 'checking' ? 'failed' : c)))
  }, 6000, !Object.keys(owed).every((i) => good(paid[+i])))
  useEffect(() => { if (saved && JSON.stringify(saved.paid) !== JSON.stringify(paid)) onPaid(paid) }, [paid]) // eslint-disable-line
  // Someone else paid this share while it was being looked at.
  useEffect(() => { if (picked !== null && good(paid[picked]) && result?.person !== picked && !busy) setPicked(null) }, [paid, picked, result, busy])

  const t = getToken(token), price = prices[token], share = picked === null ? 0 : owed[picked]
  const units = share && price ? usdToUnits((share / 100).toFixed(2), price, t.decimals) : null
  const lacking = !!balances && !!units && balances[token] < units

  const send = async () => {
    if (!publicKey) return openWallet()
    if (picked === null || !units || busy) return
    setTaken(false)
    try { if (good((await look())[picked])) return setTaken(true) } catch { return setCheck('failed') }
    paying.current = picked
    await pay({ to: tab.to, token, units, note: tab.note, reference: tab.reference, receipt: shareKey(tab.reference, picked) })
  }

  const from = tab.name ?? 'Someone', thing = tab.note ? inside(tab.note) : 'the bill'
  return (
    <main className="hero compact tall">
      <div className="pitch">
        {own ? <><h1 data-long={what(tab).length > 24 ? '' : undefined}>{what(tab)}, {dollars(tab.cents)}</h1><p>{done ? 'Everyone paid you back.' : 'Send everyone the same link. It fills up as they pay.'}</p></>
          : <><h1 data-long={(from + thing).length > 24 ? '' : undefined}>{done ? `${what(tab)} is settled` : result?.state === 'confirmed' ? `You paid ${from} back` : `Pay ${from} back for ${thing}`}</h1><p>{done ? 'Everyone paid their share.' : result?.state === 'confirmed' ? 'The rest shows up here as the others pay.' : `It was ${dollars(tab.cents)}. Your share goes straight from your wallet to theirs.`}</p></>}
      </div>
      <div className="stage">
        <Jelly nudge={left} level={1 - left / due}><p className="amount-text"><span>{done ? 'Settled' : dollars(left)}</span><small>{done ? `${dollars(due)} paid back` : left < due ? `of ${dollars(due)} to go` : 'to go'}</small></p></Jelly>
        <div className="panel">
          {own && !done && <Invite tab={tab} />}
          {result && <div className="done" role="status">
            <h2>{result.state === 'confirmed' ? 'You’re square' : 'Still confirming'}</h2>
            <p>{result.state === 'confirmed' ? `${amountOf(result)} is now with ${from}.` : 'Your wallet sent this, but Solana hasn’t confirmed it yet. Check the transaction before paying again.'}</p>
            <a className="button" href={txUrl(result.signature)} target="_blank" rel="noreferrer">View transaction</a>
          </div>}
          <fieldset className="who" disabled={!!busy}>
            <legend className={own || done || result ? 'sr' : undefined}>{own || done || result ? 'Who has paid' : 'Which one are you?'}</legend>
            {tab.who.map((n, i) => {
              const p = paid[i] ?? (result?.person === i && result.state === 'confirmed' ? { ...result, verdict: 'paid' as const } : undefined), on = isIn(i), open = !on && !own && !result
              const body = <><Bit on={on} /><span><b>{n}</b><small>{on ? `Paid ${amountOf(p!)}` : p ? `Only ${amountOf(p)} arrived` : check === 'checking' ? 'Checking…' : 'Not yet'}</small></span></>
              return open
                ? <label key={n} className={picked === i ? 'on' : ''}><input type="radio" name="who" checked={picked === i} onChange={() => { setPicked(i); setTaken(false) }} />{body}<em>{dollars(owed[i])}</em></label>
                : <div key={n}>{body}{p ? <a href={txUrl(p.signature)} target="_blank" rel="noreferrer">Receipt</a> : <em>{dollars(owed[i])}</em>}</div>
            })}
          </fieldset>
          {check === 'failed' && <p className="alert" role="alert">Couldn’t check who has paid. <button type="button" className="quiet" onClick={() => { setCheck('checking'); look().catch(() => setCheck('failed')) }}>Check again</button></p>}
          {taken && <p className="alert" role="alert">Someone just paid that share, so you weren’t charged.</p>}
          {!own && !done && !result && <>
            {picked !== null && (choosing ? <TokenPicker value={token} onChange={(x) => { setToken(x as TokenId); saveCoin(x as TokenId); setChoosing(false) }} balances={balances} prices={prices} /> : (
              <button type="button" className="coin-row" disabled={!!busy} onClick={() => setChoosing(true)}>
                <Mark id={token} /><span><b>{units ? `${showUnits(units, t.decimals)} ${t.symbol}` : t.symbol}</b><small>{!price ? 'No price yet' : balances ? `${showUnits(balances[token], t.decimals)} available` : 'At the live price'}</small></span><u>Change</u>
              </button>
            ))}
            {lacking && <p className="alert">You don’t have enough {t.symbol} for this. Pick another coin.</p>}
            {error && <p className="alert" role="alert">{error}</p>}
            <PayWithJelly disabled={!!busy || picked === null || (!!publicKey && (check !== 'clear' || !units || lacking))} onClick={() => void send()}>{busy ?? (picked === null ? 'Pick your name' : undefined)}</PayWithJelly>
            <p className="hint">Goes to {short(tab.to)}. Anyone can type any name on a bill, so only pay one you were expecting. Payments can’t be reversed.</p>
          </>}
          {(done || result) && <button type="button" className="quiet" onClick={() => go('#split')}>Split another bill</button>}
        </div>
      </div>
    </main>
  )
}

function Invite({ tab }: { tab: Tab }) {
  const link = tabLink(tab, location.origin + location.pathname), owed = shares(tab)
  const [qr, setQr] = useState('')
  useEffect(() => { QRCode.toString(link, { type: 'svg', margin: 0, errorCorrectionLevel: 'L', color: { dark: '#10114a', light: '#0000' } }).then(setQr) }, [link])
  return (
    <div className="invite">
      <div className="qr" role="img" aria-label="QR code for this bill" dangerouslySetInnerHTML={{ __html: qr }} />
      <div className="row">
        <CopyButton text={link} label="Copy the link" className="button" />
        {'share' in navigator && <button type="button" className="button ghost" onClick={() => navigator.share({ title: what(tab), text: `${what(tab)} was ${dollars(tab.cents)}, so it’s ${dollars(owed.at(-1)!)} each. Pay me back here:`, url: link }).catch(() => {})}>Share</button>}
      </div>
    </div>
  )
}

/** The front page's introduction, as the chat it really is. */
export function SplitIntro({ onOpen }: { onOpen: () => void }) {
  return (
    <section className="split-home" id="split-a-bill">
      <div><h2>Dinner’s on you. For now.</h2><p>Type the bill like a text. Your friends open one link, pick their name and pay you back in jelly.</p><button type="button" className="button" onClick={onOpen}>Split a bill</button></div>
      <div className="chat" aria-hidden="true"><p className="sent">dinner 84 with sam jo kim</p><p className="got">Sam, Jo and Kim owe you $21 each.</p></div>
    </section>
  )
}
