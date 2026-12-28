/* Personal branding. Reuses the existing encrypted profile picture; stores nothing of its own. */
import './brand.css'

const OWNER = 'Ashraful'
const change = () => document.querySelector<HTMLButtonElement>('[aria-label="Change profile picture"]')

function setText(node: Element | null, text: string) {
  if (node && node.textContent !== text) node.textContent = text
}
function paint(holder: HTMLElement, src: string) {
  if (holder.dataset.src === src) return
  holder.dataset.src = src
  const face = holder.querySelector('.me-face')!
  if (!src) { face.replaceChildren(OWNER[0]); return }
  const image = document.createElement('img')
  image.src = src
  image.alt = ''
  face.replaceChildren(image)
}
function avatar(className: string) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = `me ${className}`
  button.title = 'Change your photo'
  button.setAttribute('aria-label', 'Change your profile photo')
  const face = document.createElement('span')
  face.className = 'me-face'
  face.textContent = OWNER[0]
  button.dataset.src = ''
  button.append(face)
  button.addEventListener('click', () => change()?.click())
  return button
}

function enhance() {
  const workspace = document.querySelector('.cloud-workspace')
  if (!workspace) return
  setText(workspace.querySelector('.cloud-brand strong'), `${OWNER}’s Vault`)
  setText(workspace.querySelector('.cloud-brand small'), 'Safe, private, yours')
  const existing = workspace.querySelector('.cloud-sidebar .avatar-image')
  const src = (existing instanceof HTMLImageElement ? existing : existing?.querySelector('img'))?.getAttribute('src') ?? ''

  const brand = workspace.querySelector('.cloud-brand')
  if (brand) {
    let corner = brand.querySelector<HTMLElement>(':scope > .me-brand')
    if (!corner) { corner = avatar('me-brand'); brand.prepend(corner) }
    paint(corner, src)
  }
  for (const name of workspace.querySelectorAll('.cloud-sidebar strong')) if (name.textContent === 'Private Cloud') setText(name, OWNER)
  const header = workspace.querySelector('header')
  if (header) {
    let chip = header.querySelector<HTMLElement>(':scope > .me-top')
    if (!chip) { chip = avatar('me-top'); header.prepend(chip) }
    paint(chip, src)
  }
  const hero = workspace.querySelector('.wow-copy')
  if (hero) {
    let big = hero.querySelector<HTMLElement>(':scope > .me-hero')
    if (!big) { big = avatar('me-hero'); hero.prepend(big) }
    paint(big, src)
    const hello = hero.querySelector('.wow-hello')
    const greeting = hello?.textContent?.split(',')[0] ?? ''
    setText(hello, `${greeting}, ${OWNER}`)
    setText(hero.querySelector('.wow-title'), 'Welcome home.')
  }
}

let queued = false
new MutationObserver(() => {
  if (queued) return
  queued = true
  requestAnimationFrame(() => { queued = false; enhance() })
}).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] })
