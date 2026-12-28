/* "Living Vault" dashboard hero. Reads the figures already on screen; stores and sends nothing. */
import './wow.css'

const COLORS = ['#2ee6c9', '#7c6cff', '#ff6fb5', '#ffc466', '#58b8ff', '#9be870', '#c3c8e8']
const CONSISTENCY_NOTES = [
  'Small steps, every day. That is enough.',
  'Namaz first. Then the work.',
  '25 minutes of focus beats a perfect plan.',
  'Sleep early tonight. Tomorrow gets easier.',
  'German a little, IELTS a little. Daily.',
  'Phone down. One task, finish it.',
  'Consistency over intensity.',
  'You do not need motivation. Start small.',
  'Protect your morning. Protect your mind.',
  'Slow is fine. Stopping is not.',
  'One page, one lesson, one workout.',
  'Calm mind, clear next step.',
  'Do the next right thing.',
  'Your future self is watching today.',
]
const UNIT: Record<string, number> = { B: 1, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 }
const SVG = 'http://www.w3.org/2000/svg'
const still = window.matchMedia('(prefers-reduced-motion: reduce)')

function el(tag: string, className: string, text = '') {
  const node = document.createElement(tag)
  node.className = className
  node.textContent = text // file-derived text is never parsed as HTML
  return node
}
function circle(className: string, radius: number) {
  const node = document.createElementNS(SVG, 'circle')
  for (const [k, v] of Object.entries({ class: className, cx: '120', cy: '120', r: String(radius), pathLength: '100' })) node.setAttribute(k, v)
  return node
}
function countUp(node: HTMLElement, value: string) {
  const match = /^([\d.]+)(.*)$/.exec(value)
  if (!match || still.matches) { node.textContent = value; return }
  const end = Number(match[1]), digits = match[1].split('.')[1]?.length ?? 0, start = performance.now()
  const step = (now: number) => {
    const t = Math.max(0, Math.min(1, (now - start) / 900))
    node.textContent = (end * (1 - (1 - t) ** 3)).toFixed(digits) + match[2]
    if (t < 1) requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
}

function build(stats: [string, string][], parts: { name: string; detail: string; bytes: number }[]) {
  const hero = el('section', 'wow')
  for (let i = 1; i <= 3; i++) hero.append(el('i', `wow-orb wow-orb${i}`))
  const copy = el('div', 'wow-copy')
  const hour = new Date().getHours()
  const used = stats.find(([, label]) => /storage/i.test(label))?.[0] ?? '0 B'
  const files = stats.find(([, label]) => /^files$/i.test(label))?.[0] ?? '0'
  const note = CONSISTENCY_NOTES[Math.floor(Date.now() / 86400000) % CONSISTENCY_NOTES.length]
  copy.append(el('p', 'wow-hello', hour < 12 ? 'Good morning, Ashraful' : hour < 18 ? 'Good afternoon, Ashraful' : 'Good evening, Ashraful'), el('p', 'wow-note', note), el('h1', 'wow-title', 'Your vault is alive.'), el('p', 'wow-sub', `${files} file(s), encrypted on this device before they leave it.`))
  const legend = el('div', 'wow-legend')
  copy.append(legend)

  const dial = el('div', 'wow-dial')
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('viewBox', '0 0 240 240')
  svg.setAttribute('aria-hidden', 'true')
  svg.append(circle('wow-ticks', 114), circle('wow-track', 92))
  const total = parts.reduce((sum, p) => sum + p.bytes, 0)
  let offset = 0
  parts.forEach((part, i) => {
    const share = total ? (part.bytes / total) * 100 : 0
    const arc = circle('wow-arc', 92)
    arc.style.stroke = COLORS[i % COLORS.length]
    arc.style.strokeDasharray = `${Math.max(share - 1.2, 0.4)} 100`
    arc.style.strokeDashoffset = String(-offset)
    offset += share
    svg.append(arc)
    const chip = el('button', 'wow-chip', `${part.name}  ${part.detail}`) as HTMLButtonElement
    chip.type = 'button'
    chip.style.setProperty('--c', COLORS[i % COLORS.length])
    const focus = (on: boolean) => { svg.classList.toggle('wow-focus', on); arc.classList.toggle('on', on) }
    for (const [type, on] of [['pointerenter', true], ['pointerleave', false], ['focus', true], ['blur', false]] as const) chip.addEventListener(type, () => focus(on))
    legend.append(chip)
  })
  const core = el('div', 'wow-core')
  const figure = el('strong', '')
  countUp(figure, used)
  core.append(figure, el('span', '', total ? 'encrypted' : 'ready for files'))
  dial.append(svg, core)
  hero.append(copy, dial)
  hero.addEventListener('pointermove', (e) => {
    if (still.matches || e.pointerType !== 'mouse') return
    const box = hero.getBoundingClientRect()
    dial.style.transform = `translate(${((e.clientX - box.left) / box.width - 0.5) * 16}px, ${((e.clientY - box.top) / box.height - 0.5) * 16}px)`
  })
  hero.addEventListener('pointerleave', () => { dial.style.transform = '' })
  return hero
}

function enhance() {
  const dash = document.querySelector('.vault-dashboard')
  if (!dash) return
  const text = (root: Element, selector: string) => root.querySelector(selector)?.textContent?.trim() ?? ''
  const stats = [...dash.querySelectorAll('.vault-dashboard-card')].map((c): [string, string] => [text(c, 'strong'), text(c, 'small')])
  const parts = [...dash.querySelectorAll('.vault-dashboard-category')].map((c) => {
    const detail = text(c, 'small')
    const size = /([\d.]+)\s*([KMG]i?B|B)\s*$/.exec(detail)
    return { name: text(c, 'strong'), detail, bytes: size ? Number(size[1]) * UNIT[size[2]] : 0 }
  })
  const signature = JSON.stringify([stats, parts])
  const old = dash.querySelector<HTMLElement>(':scope > .wow')
  if (old?.dataset.signature === signature) return
  const hero = build(stats, parts)
  hero.dataset.signature = signature
  if (old) old.replaceWith(hero)
  else dash.prepend(hero)
}

let queued = false
new MutationObserver(() => {
  if (queued) return
  queued = true
  requestAnimationFrame(() => { queued = false; enhance() })
}).observe(document.body, { subtree: true, childList: true, characterData: true })
