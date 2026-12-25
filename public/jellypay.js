/* JellyPay button. Usage:
   <script src="https://YOUR-JELLYPAY/jellypay.js" async></script>
   <jelly-pay to="WALLET" amount="9.00" store="Taco Stand" order="1001"></jelly-pay>
   Fires "paid" with { signature, reference, token, units, order } and "cancel". */
(() => {
  const home = new URL('.', document.currentScript.src)
  const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
  const newReference = () => {
    const bytes = crypto.getRandomValues(new Uint8Array(32))
    bytes[0] |= 128 // Keeps the encoded length in the normal range.
    let n = bytes.reduce((a, b) => a * 256n + BigInt(b), 0n), s = ''
    while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n }
    return s
  }
  class JellyPay extends HTMLElement {
    connectedCallback() {
      if (this.shadowRoot) return
      this.attachShadow({ mode: 'open' }).innerHTML = `<style>
        :host{display:inline-block;min-width:220px}
        button{all:unset;box-sizing:border-box;width:100%;min-height:52px;padding:0 24px;border-radius:26px;background:#10114a;color:#fff;font:600 17px/1 system-ui,sans-serif;display:flex;align-items:center;justify-content:center;gap:10px;cursor:pointer;transition:transform .12s ease-out}
        button:hover{background:#1c1e6b}button:active{transform:scale(.98)}button:focus-visible{outline:3px solid #ff5c93;outline-offset:3px}
        :host([theme=light]) button{background:#fff;color:#10114a}
        @media (prefers-reduced-motion:reduce){button{transition:none}}
      </style><button type="button"><svg width="26" height="24" viewBox="8 10 48 40" aria-hidden="true"><path d="M10 43C10 22 19 12 32 12s22 10 22 31c0 5-7.300 5-7.300 0 0 5-7.300 5-7.300 0 0 5-7.400 5-7.400 0 0 5-7.300 5-7.300 0 0 5-7.400 5-7.400 0 0 5-7.300 5-7.300 0Z" fill="#ff5c93"/></svg>Pay with Jelly</button>`
      this.shadowRoot.querySelector('button').addEventListener('click', () => this.open())
    }
    open() {
      const reference = this.getAttribute('reference') || newReference()
      const q = new URLSearchParams({ to: this.getAttribute('to') || '', token: 'any', unit: 'usd', amount: this.getAttribute('amount') || '', ref: reference, origin: location.origin })
      for (const [attr, key] of [['store', 'name'], ['order', 'order']]) if (this.getAttribute(attr)) q.set(key, this.getAttribute(attr))
      const w = 460, h = 860
      const win = window.open(`${home}#checkout?${q}`, 'jellypay', `popup,width=${w},height=${h},left=${Math.max(0, screenX + (outerWidth - w) / 2)},top=${Math.max(0, screenY + (outerHeight - h) / 2)}`)
      if (!win) return this.dispatchEvent(new CustomEvent('blocked', { bubbles: true }))
      let paid = false
      const onMessage = (e) => {
        if (e.origin !== home.origin || e.source !== win) return
        if (e.data?.type === 'jellypay:ready') win.postMessage({ type: 'jellypay:hello' }, home.origin)
        if (e.data?.type === 'jellypay:paid' && e.data.reference === reference && !paid) {
          paid = true
          const { signature, token, units } = e.data
          this.dispatchEvent(new CustomEvent('paid', { bubbles: true, detail: { signature, reference, token, units, order: this.getAttribute('order') } }))
        }
      }
      addEventListener('message', onMessage)
      const watch = setInterval(() => {
        if (!win.closed) return
        clearInterval(watch); removeEventListener('message', onMessage)
        if (!paid) this.dispatchEvent(new CustomEvent('cancel', { bubbles: true }))
      }, 500)
    }
  }
  if (!customElements.get('jelly-pay')) customElements.define('jelly-pay', JellyPay)
})()
