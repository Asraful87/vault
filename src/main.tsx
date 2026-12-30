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
import { cleanUrl, isAdminRoute, isGuestRoute, navigate, setVaultHoldsAdmin, vaultHoldsAdmin } from './lib/routing.ts'

const LocalSettings = () => <App settingsOnly />

cleanUrl()

// The guest page is a separate tree: none of the owner app is mounted for guests.
function Root() {
  const [guest, setGuest] = useState(isGuestRoute(location))
  const [admin, setAdmin] = useState(isAdminRoute(location))
  useEffect(() => {
    const sync = () => { cleanUrl(); setGuest(isGuestRoute(location)); if (!vaultHoldsAdmin()) setAdmin(isAdminRoute(location)) }
    addEventListener('hashchange', sync)
    addEventListener('popstate', sync)
    return () => {
      removeEventListener('hashchange', sync)
      removeEventListener('popstate', sync)
    }
  }, [])
  if (guest) return <GuestPortal onExit={() => navigate('/')} />
  if (admin) return <CloudVault admin localSettings={LocalSettings} onBack={() => { setVaultHoldsAdmin(false); navigate('/') }} />
  return <App />
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
)
