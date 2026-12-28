/* Adds "Filters" and "More" toggles without changing CloudVault's markup. */
import './simplify.css'

const EXTRA = new Set(['Duplicates', 'Versions', 'Import local', 'Import', 'Backup & restore', 'Backup'])

function toggleButton(id: string, className: string, flag: string, label: () => string) {
  const button = document.createElement('button')
  button.type = 'button'
  button.dataset.cvToggle = id
  button.className = className
  const paint = () => {
    const open = document.body.classList.contains(flag)
    const text = open ? 'Less' : label()
    if (button.textContent !== text) button.textContent = text
    button.setAttribute('aria-expanded', String(open))
  }
  button.addEventListener('click', () => { document.body.classList.toggle(flag); paint() })
  paint()
  return { button, paint }
}

const painters = new WeakMap<Element, () => void>()

function enhance() {
  const chips = document.querySelector('.cloud-filter-chips')
  if (chips?.parentElement) {
    let button = chips.parentElement.querySelector('[data-cv-toggle="filters"]')
    if (!button) {
      const made = toggleButton('filters', 'cv-toggle', 'cv-filters', () => {
        const active = document.querySelectorAll('.cloud-filter-chips :is(.active, [aria-pressed="true"])').length
        return active ? `Filters (${active})` : 'Filters & tags'
      })
      button = made.button
      painters.set(button, made.paint)
      chips.parentElement.insertBefore(button, chips)
    }
    painters.get(button)?.()
  }
  for (const nav of document.querySelectorAll('.cloud-workspace nav')) {
    for (const item of nav.querySelectorAll<HTMLButtonElement>('button:not([data-cv-toggle])')) {
      if (EXTRA.has(item.textContent?.trim() ?? '')) item.dataset.cvExtra = ''
    }
    if (nav.querySelector('[data-cv-extra]') && !nav.querySelector('[data-cv-toggle="more"]')) {
      const base = nav.classList.contains('cloud-mobile-nav') ? 'cv-more' : 'cloud-nav-item cv-more'
      nav.append(toggleButton('more', base, 'cv-more-open', () => 'More').button)
    }
  }
}

let queued = false
new MutationObserver(() => {
  if (queued) return
  queued = true
  requestAnimationFrame(() => { queued = false; enhance() })
}).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'aria-pressed'] })
