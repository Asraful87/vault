export function isAdminRoute(location: { pathname: string; hash: string }) {
  return location.hash === '#admin' || location.pathname === '/admin' || location.pathname === '/admin/'
}

export function isGuestRoute(location: { pathname: string; hash: string }) {
  return (
    location.hash === '#guest' ||
    location.pathname === '/guest' ||
    location.pathname === '/guest/' ||
    location.pathname === '/send' ||
    location.pathname === '/send/'
  )
}

/** Clean path for a legacy or leftover hash. Other hashes (Supabase auth tokens, #cloud) are left alone. */
export function cleanUrlFor(location: { pathname: string; hash: string; search: string; href: string }): string | null {
  if (location.hash === '#admin') return `/admin${location.search}`
  if (location.hash === '#guest') return `/guest${location.search}`
  if (location.href.endsWith('#')) return `${location.pathname}${location.search}`
  return null
}

export function cleanUrl() {
  const next = cleanUrlFor(location)
  if (next) history.replaceState(null, '', next)
}

export function navigate(path: string) {
  history.pushState(null, '', path)
  dispatchEvent(new PopStateEvent('popstate'))
}

// In-memory only: true while an unlocked Cloud Vault is mounted. It then switches between Vault and /admin itself,
// so the router must not remount it. A reload or new tab starts false.
let holds = false
export function setVaultHoldsAdmin(value: boolean) { holds = value }
export function vaultHoldsAdmin() { return holds }
