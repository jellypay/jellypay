import { useEffect, useState } from 'react'
import Jelly from './Jelly'
import { CardArt } from './Spend'
import { Mark, PayWithJelly } from './ui'
import { CARDS } from './lib/cards'
import { showUnits, usdToUnits } from './lib/amount'
import type { Prices } from './lib/tokens'

/** A pretend order in the hero, so people see the whole checkout before connecting anything. */
export function Demo({ prices }: { prices: Prices }) {
  const [step, setStep] = useState<'ready' | 'paying' | 'paid'>('ready')
  useEffect(() => {
    if (step !== 'paying') return
    const id = setTimeout(() => setStep('paid'), 900)
    return () => clearTimeout(id)
  }, [step])
  const units = prices.jelly ? usdToUnits('9.00', prices.jelly, 6) : null
  return (
    <div className="stage sheet">
      <Jelly nudge={step}><p className="amount-text"><span>{step === 'paid' ? 'Paid' : '$9.00'}</span></p></Jelly>
      <div className="panel">
        <dl className="rows"><div><dt>Shop</dt><dd>Taco stand</dd></div><div><dt>Order</dt><dd>Two al pastor</dd></div></dl>
        <div className="coin-row"><Mark id="jelly" /><span><b>{units ? `${showUnits(units, 6)} JELLYJELLY` : 'JELLYJELLY'}</b><small>At the live price</small></span></div>
        {step === 'paid' ? <button type="button" className="button ghost" onClick={() => setStep('ready')}>Try it again</button>
          : <PayWithJelly disabled={step === 'paying'} onClick={() => setStep('paying')}>{step === 'paying' ? 'Paying…' : undefined}</PayWithJelly>}
        <p className="hint" role="status">{step === 'paid' ? 'That’s the whole checkout.' : 'An example order.'} <a href="#send">Pay for real</a></p>
      </div>
    </div>
  )
}

export function ForShops({ onOpen }: { onOpen: () => void }) {
  return (
    <section className="ways" id="shops">
      <h2>Take jelly anywhere you sell</h2>
      <div>
        <article><h3>On your site</h3><p>Paste one tag. Customers get a Pay with Jelly button, and your page hears back when they pay.</p><pre><code>{'<jelly-pay\n  to="your wallet"\n  amount="9.00">\n</jelly-pay>'}</code></pre></article>
        <article><h3>At the till</h3><p>Type the total and turn your phone around. The customer scans, pays, and your screen says so.</p></article>
        <article><h3>On the counter</h3><p>Print a sign, or put your link on an NFC sticker so people can tap their phone to pay.</p></article>
      </div>
      <button type="button" className="button" onClick={onOpen}>Set up your shop</button>
    </section>
  )
}

export function RealShops({ onOpen }: { onOpen: () => void }) {
  return (
    <section className="real" id="real">
      <div><h2>Lunch, paid in jelly</h2><p>Pick a shop, pay from your wallet, and get a gift card code you can use right away. US cards only for now.</p>
        <button type="button" className="button" onClick={onOpen}>Buy a card with jelly</button></div>
      <ul>{CARDS.map((c) => <li key={c.id}><CardArt card={c} value={`From $${c.min}`} /></li>)}</ul>
    </section>
  )
}
