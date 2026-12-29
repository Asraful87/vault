import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/tokens.css'
import './styles/ui.css'
import './index.css'
import App from './App.tsx'
import './preview.css'
import './styles/shell.css'
import { GuestPortal } from './components/GuestPortal'
import { CloudVault } from './components/CloudVault'

const LocalSettings = () => <App settingsOnly />

// The guest page is a separate tree: none of the owner app is mounted for guests.
function isGuestRoute() {
  return location.hash === '#guest' || location.pathname === '/guest' || location.pathname === '/send'
}

function Root() {
  const [guest, setGuest] = useState(isGuestRoute())
  useEffect(() => {
    const sync = () => setGuest(isGuestRoute())
    addEventListener('hashchange', sync)
    addEventListener('popstate', sync)
    return () => {
      removeEventListener('hashchange', sync)
      removeEventListener('popstate', sync)
    }
  }, [])
  return guest ? <GuestPortal onExit={() => { location.hash = ''; if (location.pathname !== '/') history.replaceState(null, '', '/') }} /> : /^\/admin\/?$/.test(location.pathname)
    ? <CloudVault admin localSettings={LocalSettings} onBack={() => undefined} />
    : <App />
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
)
