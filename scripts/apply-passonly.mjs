// Run once from the project folder: node scripts/apply-passonly.mjs
// Patches in place so newer changes survive. Writes nothing unless every patch matches.
import { readFileSync, writeFileSync } from 'node:fs'

const files = {}
const load = (path) => (files[path] ??= { text: readFileSync(path, 'utf8').replace(/\r\n/g, '\n'), crlf: readFileSync(path, 'utf8').includes('\r\n') })
function patch(path, find, replace) {
  const file = load(path)
  if (file.text.split(find).length !== 2) throw new Error(`${path}: expected exactly one match for:\n${find}\nNothing was changed.`)
  file.text = file.text.replace(find, () => replace)
}
const vault = 'src/components/CloudVault.tsx'
if (load(vault).text.includes('autoUnlockRef')) { console.log('Already applied.'); process.exit(0) }

patch(vault, "import '../cloudTheme.css'", "import '../cloudTheme.css'\nimport '../publicSession'")
patch(vault, 'persistSession: true', 'persistSession: false')
patch(vault, '  const [items, setItems] = useState<DecryptedItem[]>([])\n', `  const [items, setItems] = useState<DecryptedItem[]>([])
  const autoUnlockRef = useRef(false)
  const wasUnlockedRef = useRef(false)
  const failuresRef = useRef(0)
`)
patch(vault, `        setError(result.error)
        setPassword('')
`, `        setError(result.error)
        setPassword('')
        // Slows guessing from this tab only. The real limit is Supabase Auth's rate limit.
        failuresRef.current += 1
        await new Promise((resolve) => window.setTimeout(resolve, Math.min(30_000, 500 * 2 ** failuresRef.current)))
`)
patch(vault, `      setSession(result.session)
      setPassword('')
`, `      failuresRef.current = 0
      autoUnlockRef.current = true
      setSession(result.session)
`)
patch(vault, '  async function updateAutoLockSettings(', `  // One password: unlock straight after sign-in.
  useEffect(() => {
    if (!session || cloudKey || busy || !autoUnlockRef.current) return
    autoUnlockRef.current = false
    void unlock({ preventDefault() {} } as FormEvent).finally(() => setPassword(''))
  })

  // Any lock (button, idle, hidden tab) also ends the session in this browser.
  useEffect(() => {
    if (cloudKey) { wasUnlockedRef.current = true; return }
    if (!wasUnlockedRef.current) return
    wasUnlockedRef.current = false
    autoUnlockRef.current = false
    setPassword('')
    setSession(null)
    void client?.auth.signOut({ scope: 'local' })
  }, [cloudKey, client])

  async function updateAutoLockSettings(`)
patch(vault, "autoComplete={passwordResetSession || recoveryMode ? 'new-password' : 'current-password'}", "autoComplete={passwordResetSession || recoveryMode ? 'new-password' : 'off'} data-lpignore=\"true\" data-1p-ignore")
patch(vault, "  useEffect(() => { try { localStorage.setItem('cloud-sort', sortBy) } catch { /* storage unavailable */ } }, [sortBy])\n", '')
patch('src/components/VersionCenter.tsx', 'try { localStorage.setItem(key, String(value)) } catch { /* not saved */ }', 'void key')
patch('src/App.tsx', "useState(import.meta.env.DEV && new URLSearchParams(window.location.search).has('demo'))", "useState(window.location.hash === '#cloud' || (import.meta.env.DEV && new URLSearchParams(window.location.search).has('demo')))")

for (const [path, file] of Object.entries(files)) writeFileSync(path, file.crlf ? file.text.replace(/\n/g, '\r\n') : file.text)
console.log('Password-only access applied to', Object.keys(files).join(', '))
