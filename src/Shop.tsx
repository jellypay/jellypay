import { useEffect, useState } from 'react'
import { useConnection, useWallet } from '@solana/wallet-adapter-react'
import { Keypair, PublicKey } from '@solana/web3.js'
import QRCode from 'qrcode'
import Jelly from './Jelly'
import { cleanInput, parseUnits, showUnits } from './lib/amount'
import { getTransaction, receivedIn, symbolOf, type Received } from './lib/pay'
import { NAME_MAX, requestLink, type PayRequest } from './lib/request'
import { getToken } from './lib/tokens'
import { CopyButton, fit, txUrl } from './ui'

const NAME_KEY = 'jellypay.shop'
const signKey = (owner: string) => `jellypay.sign.${owner}`
const signReference = (owner: string) => {
  const old = localStorage.getItem(signKey(owner))
  if (old) return old
  const made = Keypair.generate().publicKey.toBase58()
  localStorage.setItem(signKey(owner), made)
  return made
}

interface TagWriter { write(m: { records: { recordType: 'url'; data: string }[] }): Promise<void> }
const tagWriter = (window as unknown as { NDEFReader?: new () => TagWriter }).NDEFReader

function Sign({ owner, name }: { owner: string; name: string }) {
  const { connection } = useConnection()
  const [reference] = useState(() => signReference(owner))
  const link = requestLink({ to: owner, token: 'any', unit: 'usd', amount: '', reference, name: name || undefined, shop: {} }, location.origin + location.pathname)
  const [qr, setQr] = useState('')
  const [tag, setTag] = useState<string | null>(null)
  const [latest, setLatest] = useState<Received[] | null>(null)
  useEffect(() => { QRCode.toString(link, { type: 'svg', margin: 0, errorCorrectionLevel: 'M', color: { dark: '#10114a', light: '#0000' } }).then(setQr) }, [link])
  useEffect(() => {
    let live = true
    const seen = new Map<string, Received | null>()
    const look = async () => {
      if (document.hidden) return
      try {
        const sigs = (await connection.getSignaturesForAddress(new PublicKey(reference), { limit: 5 }, 'confirmed')).filter((s) => !s.err)
        for (const s of sigs) if (!seen.has(s.signature)) {
          const tx = await getTransaction(connection, s.signature)
          if (tx) seen.set(s.signature, receivedIn(tx, owner, s.signature))
        }
        if (live) setLatest(sigs.flatMap((s) => seen.get(s.signature) ?? []))
      } catch { /* Try again on the next pass. */ }
    }
    void look()
    const id = setInterval(look, 10_000)
    return () => { live = false; clearInterval(id) }
  }, [connection, owner, reference])

  const writeTag = async () => {
    setTag('Hold a blank NFC sticker to the back of your phone…')
    try {
      await new tagWriter!().write({ records: [{ recordType: 'url', data: link }] })
      setTag('Sticker ready. Tap a phone on it to try it.')
    } catch { setTag('Couldn’t write to that sticker. Check that NFC is on and try again.') }
  }
  return (
    <div className="tool">
      <div className="sign"><h3>{name || 'Pay here'}</h3><div className="qr" role="img" aria-label="QR code that opens your checkout" dangerouslySetInnerHTML={{ __html: qr }} /><p>Scan to pay with Jelly</p></div>
      <div className="tool-side">
        <h2>Counter sign</h2>
        <p>Customers scan it, type the total and pay. It works for every sale, so you only print it once.</p>
        <div className="row"><button type="button" className="button" onClick={() => print()}>Print sign</button><CopyButton text={link} label="Copy link" className="button ghost" /></div>
        <h3>Tap to pay</h3>
        {tagWriter ? <button type="button" className="button ghost" onClick={writeTag}>Write to an NFC sticker</button> : <p>To write an NFC sticker, open this page in Chrome on Android. Or copy the link into any NFC writer app.</p>}
        {tag && <p role="status">{tag}</p>}
        <h3>Latest payments here</h3>
        {latest?.length ? <ul className="latest" aria-live="polite">{latest.map((r) => <li key={r.signature}><b>{showUnits(r.units, getToken(r.token).decimals)} {symbolOf(r.token)}</b><a href={txUrl(r.signature)} target="_blank" rel="noreferrer">Receipt</a></li>)}</ul>
          : <p>{latest ? 'None yet. Payments from this sign show up here.' : 'Checking Solana…'}</p>}
      </div>
    </div>
  )
}

function Till({ owner, name, onCharge }: { owner: string; name: string; onCharge: (r: PayRequest) => void }) {
  const [value, setValue] = useState('')
  const ok = parseUnits(value, 2) !== null
  return (
    <form className="till stage" onSubmit={(e) => {
      e.preventDefault()
      if (!ok) return
      onCharge({ to: owner, token: 'any', unit: 'usd', amount: value.replace(/\.$/, ''), reference: Keypair.generate().publicKey.toBase58(), name: name || undefined, shop: {} })
      setValue('')
    }}>
      <Jelly nudge={value}><label className="amount" data-long={value.length > 8 ? 2 : value.length > 5 ? 1 : 0} style={fit(value)}><span className="sr">Total in dollars</span><i>$</i><span className="grow" data-value={value || '0'}><input inputMode="decimal" autoComplete="off" placeholder="0" size={1} value={value} onChange={(e) => setValue(cleanInput(e.target.value, 2))} /></span></label></Jelly>
      <div className="panel"><button className="button" disabled={!ok}>{ok ? 'Show code to customer' : 'Enter the total'}</button><p className="hint">They choose the coin. You see it here when it lands.</p></div>
    </form>
  )
}

function SiteButton({ owner, name }: { owner: string; name: string }) {
  const base = new URL('.', location.href).href.split('#')[0]
  const [amount, setAmount] = useState('9.00')
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
  const code = `<script src="${base}jellypay.js" async></script>

<jelly-pay
  to="${owner}"
  amount="${amount}"${name ? `\n  store="${esc(name)}"` : ''}
  order="1001"></jelly-pay>

<script>
  document.querySelector('jelly-pay')
    .addEventListener('paid', (e) => {
      // Check e.detail on your server before you ship.
      console.log(e.detail)
    })
</script>`
  return (
    <div className="tool site">
      <pre tabIndex={0}><code>{code}</code></pre>
      <div className="tool-side">
        <h2>Button for your site</h2>
        <p>Paste this where your checkout button goes. Your page gets a <code>paid</code> event with the transaction.</p>
        <div className="field"><label htmlFor="price">Price in dollars</label><input id="price" inputMode="decimal" value={amount} onChange={(e) => setAmount(cleanInput(e.target.value, 2))} /></div>
        <CopyButton text={code} label="Copy code" className="button" />
        <h3>Before you ship anything</h3>
        <p>A browser event can be faked. Use <a href={`${base}jellypay-verify.mjs`} target="_blank" rel="noreferrer">this server check</a> to confirm the payment on Solana first.</p>
      </div>
    </div>
  )
}

export default function Shop({ openWallet, onCharge }: { openWallet: () => void; onCharge: (r: PayRequest) => void }) {
  const { publicKey } = useWallet()
  const owner = publicKey?.toBase58()
  const [tab, setTab] = useState<'till' | 'sign' | 'site'>('till')
  const [name, setName] = useState(() => localStorage.getItem(NAME_KEY) ?? '')
  return (
    <main className="shop">
      <h1>Your shop</h1>
      {!owner ? (
        <div className="shop-empty"><p>Connect the wallet you want to be paid into. That’s the whole sign-up.</p><button type="button" className="button light" onClick={openWallet}>Connect wallet</button></div>
      ) : (
        <>
          <div className="shop-bar">
            <div className="field"><label htmlFor="shop-name">Shop name</label><input id="shop-name" value={name} maxLength={NAME_MAX} placeholder="Shown to customers" onChange={(e) => { setName(e.target.value); localStorage.setItem(NAME_KEY, e.target.value) }} /></div>
            <div className="modes" role="group" aria-label="Shop tools">{([['till', 'Till'], ['sign', 'Sign'], ['site', 'Button']] as const).map(([id, label]) => <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>)}</div>
          </div>
          {tab === 'till' && <Till owner={owner} name={name.trim()} onCharge={onCharge} />}
          {tab === 'sign' && <Sign key={owner} owner={owner} name={name.trim()} />}
          {tab === 'site' && <SiteButton owner={owner} name={name.trim()} />}
        </>
      )}
    </main>
  )
}
