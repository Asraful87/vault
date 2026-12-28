/* File-manager behaviour: click or Enter opens, type badges. No markup changes to CloudVault. */
import './files.css'

const CONTROLS = 'button, input, label, a, select, textarea, [role="button"], .cloud-tag-chip'

function open(row: Element) {
  const target = row.classList.contains('cloud-folder-row')
    ? row.querySelector<HTMLButtonElement>('.cloud-folder-open')
    : row.querySelector<HTMLButtonElement>('button[aria-label^="Preview "]')
  target?.click()
}
document.addEventListener('click', (event) => {
  const target = event.target as Element
  const row = target.closest('.cloud-workspace .cloud-row')
  if (!row || target.closest(CONTROLS)) return
  if (window.getSelection()?.toString()) return
  open(row)
})
document.addEventListener('keydown', (event) => {
  const row = event.target as Element
  if (event.key === 'Enter' && row.matches?.('.cloud-workspace .cloud-row')) open(row)
})

let queued = false
new MutationObserver(() => {
  if (queued) return
  queued = true
  requestAnimationFrame(() => {
    queued = false
    for (const row of document.querySelectorAll<HTMLElement>('.cloud-file-row, .cloud-folder-row')) {
      if (row.tabIndex !== 0) row.tabIndex = 0
      if (!row.classList.contains('cloud-file-row')) continue
      const name = row.querySelector('button[aria-label^="Preview "]')?.getAttribute('aria-label')?.slice(8) ?? ''
      const ext = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1].toUpperCase() ?? 'FILE'
      const icon = row.querySelector<HTMLElement>('.cloud-row-icon')
      if (icon && icon.dataset.ext !== ext) icon.dataset.ext = ext
    }
  })
}).observe(document.body, { subtree: true, childList: true })
