import { useEffect, useRef, type ReactNode } from 'react'

const W = 480, BASE = 262, TOP = 18, CX = W / 2, SCALLOPS = 8
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/** The bell as a path, bent by squash (s), lean (k) and hem ripple (w). */
function shape(s: number, k: number, w: number, t: number) {
  const p = (x: number, y: number) => {
    const h = BASE - y
    return `${(CX + (x - CX) * (1 - s * 0.55) + (k * h * h) / 260).toFixed(1)} ${(BASE - h * (1 + s)).toFixed(1)}`
  }
  const L = 26, R = W - 26, step = (R - L) / SCALLOPS
  let d = `M${p(L, BASE)}C${p(18, 120)} ${p(98, TOP)} ${p(CX, TOP)}S${p(W - 18, 120)} ${p(R, BASE)}`
  for (let i = 0; i < SCALLOPS; i++) {
    const x = R - i * step
    const drop = BASE + 30 + w * Math.sin(t * 9 + i * 1.3) * 16
    d += `C${p(x - 2, drop)} ${p(x - step + 2, drop)} ${p(x - step, BASE)}`
  }
  const ribs = [0.2, 0.36, 0.5, 0.64, 0.8].map((f) => {
    const x = L + (R - L) * f
    return `M${p(CX + (x - CX) * 0.35, TOP + 26)}Q${p(CX + (x - CX) * 0.95, 110)} ${p(x, BASE + 2)}`
  }).join('')
  return { body: `${d}Z`, ribs, gloss: `M${p(88, 158)}C${p(98, 98)} ${p(128, 66)} ${p(168, 50)}` }
}
const rest = shape(0, 0, 0, 0)

/** Any change to `nudge` pokes the jelly; springs do the rest and then stop. With a `level` from 0 to 1 it is only filled that far up. */
export default function Jelly({ nudge, level, children }: { nudge: string | number; level?: number; children: ReactNode }) {
  const body = useRef<SVGPathElement>(null), shell = useRef<SVGPathElement>(null), ribs = useRef<SVGPathElement>(null), gloss = useRef<SVGPathElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const sim = useRef({ s: 0, vs: 0, k: 0, vk: 0, w: 0, raf: 0, last: 0, side: 1 })

  const poke = (squash: number, lean: number) => {
    if (calm()) return
    const m = sim.current
    m.vs += squash; m.vk += lean; m.w = Math.min(1, m.w + 0.5)
    if (m.raf) return
    m.last = performance.now()
    const tick = (now: number) => {
      const dt = Math.min(0.032, (now - m.last) / 1000)
      m.last = now
      for (let i = 0; i < 2; i++) {
        const h = dt / 2
        m.vs += (-210 * m.s - 5.5 * m.vs) * h; m.s += m.vs * h
        m.vk += (-150 * m.k - 4.5 * m.vk) * h; m.k += m.vk * h
      }
      m.s = Math.max(-0.2, Math.min(0.14, m.s)); m.k = Math.max(-0.3, Math.min(0.3, m.k))
      m.w *= Math.exp(-1.8 * dt)
      const still = Math.abs(m.s) + Math.abs(m.k) + Math.abs(m.vs) * 0.05 + Math.abs(m.vk) * 0.05 + m.w * 0.1 < 0.004
      const p = still ? rest : shape(m.s, m.k, m.w, now / 1000)
      body.current?.setAttribute('d', p.body); shell.current?.setAttribute('d', p.body); ribs.current?.setAttribute('d', p.ribs); gloss.current?.setAttribute('d', p.gloss)
      if (inner.current) inner.current.style.transform = still ? '' : `translateY(${-m.s * 60}px) skewX(${-m.k * 26}deg) scale(${1 - m.s * 0.5}, ${1 + m.s})`
      m.raf = still ? 0 : requestAnimationFrame(tick)
    }
    m.raf = requestAnimationFrame(tick)
  }

  useEffect(() => {
    const m = sim.current
    m.side *= -1
    poke(-1.5, m.side * 0.9)
  }, [nudge])
  useEffect(() => () => { cancelAnimationFrame(sim.current.raf); sim.current.raf = 0 }, [])

  return (
    <div className="jelly" onPointerDown={(e) => {
      const r = e.currentTarget.getBoundingClientRect()
      poke(-1.8, ((r.left + r.width / 2 - e.clientX) / r.width) * 5)
    }}>
      <svg viewBox="0 0 480 300" aria-hidden="true">
        <defs>
          <linearGradient id="gel" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#ff86b0" /><stop offset=".55" stopColor="#ff4f8b" /><stop offset="1" stopColor="#e02a78" /></linearGradient>
          {level !== undefined && <clipPath id="level"><path className="level" transform={`translate(0 ${300 - level * 296})`} style={{ transform: `translateY(${300 - level * 296}px)` }} d="M-60 6q45-16 90 0t90 0 90 0 90 0 90 0 90 0 90 0V420H-60Z" /></clipPath>}
        </defs>
        {level !== undefined && <path ref={shell} d={rest.body} fill="#ffc6da" />}
        <path ref={body} d={rest.body} fill="url(#gel)" clipPath={level === undefined ? undefined : 'url(#level)'} />
        <path ref={ribs} d={rest.ribs} fill="none" stroke="#fff" strokeOpacity=".16" strokeWidth="9" strokeLinecap="round" />
        <path ref={gloss} d={rest.gloss} fill="none" stroke="#fff" strokeOpacity=".85" strokeWidth="13" strokeLinecap="round" />
      </svg>
      <div className="jelly-inner" ref={inner}>{children}</div>
    </div>
  )
}
