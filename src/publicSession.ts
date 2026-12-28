/* Borrowed-device hygiene: remove old saved sessions, never restore a page from the back/forward cache. */
try {
  for (const key of Object.keys(localStorage)) {
    if (/^sb-.+-auth-token/.test(key) || /^cloud-(sort|keep-last|keep-days)$/.test(key)) localStorage.removeItem(key)
  }
} catch { /* storage blocked: nothing to remove */ }
window.addEventListener('pageshow', (event) => { if (event.persisted) window.location.reload() })
