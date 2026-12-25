import { CardArt } from './Spend'
import { CARDS } from './lib/cards'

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
