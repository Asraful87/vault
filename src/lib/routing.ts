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
