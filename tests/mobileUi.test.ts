import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const appSource = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

test('mobile sign-in checkbox uses a shrinking grid column', () => {
  const css = appSource('src/CloudVault.css')
  assert.ok(css.includes('grid-template-columns: auto minmax(0, 1fr)'))
  assert.ok(css.includes('min-width: 0'))
  assert.ok(css.includes('overflow-wrap: anywhere'))
})

test('profile labels no longer show Profile picture set', () => {
  const app = appSource('src/App.tsx')
  const cloud = appSource('src/components/CloudVault.tsx')
  assert.ok(!app.includes('Profile picture set'))
  assert.ok(!cloud.includes('Profile picture set'))
})

test('unique neon logo is referenced from app and cloud top-left headers', () => {
  const app = appSource('src/App.tsx')
  const cloud = appSource('src/components/CloudVault.tsx')
  const index = appSource('index.html')
  const logo = readFileSync(new URL('../public/logo-neon.png', import.meta.url))
  const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  assert.ok((app.match(/src="\/logo-neon\.png"/g) ?? []).length >= 3)
  assert.ok((cloud.match(/src="\/logo-neon\.png"/g) ?? []).length >= 3)
  assert.ok(index.includes('/logo-neon.png'))
  assert.ok(index.includes('type="image/png"'))
  assert.ok(!index.includes('/logo.svg'))
  for (const source of [app, cloud]) {
    const tags = source.match(/<img[^>]+logo-neon\.png[^>]*>/g) ?? []
    assert.ok(tags.length >= 3)
    for (const tag of tags) {
      assert.ok(tag.includes('width={40}'))
      assert.ok(tag.includes('height={40}'))
    }
  }
  assert.ok(logo.subarray(0, 8).equals(pngSignature))
  assert.ok(logo.length < 512 * 1024)
})

test('mobile cloud rows are compact with an overflow menu and small corner checkbox', () => {
  const css = appSource('src/CloudVault.css')
  const mobile = css.slice(css.lastIndexOf('@media (max-width: 560px)'))
  assert.ok(mobile.includes('.cloud-row {'))
  assert.ok(mobile.includes('min-height: 58px'))
  assert.ok(mobile.includes('.cloud-row-actions {'))
  assert.ok(mobile.includes('display: none'))
  assert.ok(mobile.includes('.cloud-row-more {'))
  assert.ok(mobile.includes('display: inline-grid'))
  assert.ok(mobile.includes('.cloud-row-menu {'))
  assert.ok(mobile.includes('position: fixed'))
  assert.ok(mobile.includes('.cloud-row-select {'))
  assert.ok(mobile.includes('width: 18px'))
})

test('brand logos are capped at 40px', () => {
  for (const css of [appSource('src/App.css'), appSource('src/CloudVault.css')]) {
    const start = css.indexOf('.brand-logo {')
    const block = css.slice(start, css.indexOf('}', start))
    assert.ok(block.includes('max-width: 40px'))
    assert.ok(block.includes('max-height: 40px'))
    assert.ok(block.includes('object-fit: contain'))
  }
})

test('cloud file rows open preview and hide the eye action', () => {
  const cloud = appSource('src/components/CloudVault.tsx')
  const start = cloud.indexOf('<article className="cloud-row cloud-file-row"')
  const end = cloud.indexOf('</article>', start)
  const row = cloud.slice(start, end)
  assert.ok(row.includes("closest('.cloud-row-actions, .cloud-row-more, .cloud-row-menu, .cloud-row-select')"))
  assert.ok(row.includes('openCloudPreview(item)'))
  assert.ok(!row.includes('<Eye size={17}'))
})

test('local unlock and backup restore land on Overview', () => {
  const app = appSource('src/App.tsx')
  const unlockStart = app.indexOf('async function unlock(')
  const unlockEnd = app.indexOf('async function changeMasterPassword', unlockStart)
  const unlock = app.slice(unlockStart, unlockEnd)
  assert.ok(unlock.includes("setActiveSection('Overview')"))

  const restoreStart = app.indexOf('async function restoreBackup(')
  const restoreEnd = app.indexOf('function openLocalContentReader', restoreStart)
  const restore = app.slice(restoreStart, restoreEnd)
  assert.ok(restore.includes("setActiveSection('Overview')"))
  assert.ok(restore.includes('setActiveFolderId(null)'))
})

test('dashboard greeting includes Ashraful and a deterministic daily consistency note', () => {
  const wow = appSource('src/wow.ts')
  const css = appSource('src/wow.css')
  const cloud = appSource('src/components/CloudVault.tsx')
  assert.ok(wow.includes("Good morning, Ashraful"))
  assert.ok(wow.includes("Good afternoon, Ashraful"))
  assert.ok(wow.includes("Good evening, Ashraful"))
  for (const note of [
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
  ]) assert.ok(wow.includes(note))
  assert.ok(wow.includes('Math.floor(Date.now() / 86400000)'))
  assert.ok(css.includes('.wow-note'))
  assert.ok(cloud.includes("import '../wow'"))
})
test('cloud unlock and lock reset to Dashboard', () => {
  const cloud = appSource('src/components/CloudVault.tsx')
  const clearStart = cloud.indexOf('const clearUnlockedState')
  const clearEnd = cloud.indexOf('const lockCloudVault', clearStart)
  const clear = cloud.slice(clearStart, clearEnd)
  assert.ok(clear.includes("setCloudSection('dashboard')"))
  assert.ok(!clear.includes("setCloudSection('files')"))

  const unlockStart = cloud.indexOf('async function unlock(')
  const unlockEnd = cloud.indexOf('async function refresh()', unlockStart)
  const unlock = cloud.slice(unlockStart, unlockEnd)
  assert.ok(unlock.includes('applyDecryptedItems(decrypted)'))
  assert.ok(unlock.includes("setCloudSection('dashboard')"))
  assert.ok(!unlock.includes("setCloudSection('files')"))
})

test('phone navigation reaches every desktop action', () => {
  const app = appSource('src/App.tsx')
  const cloud = appSource('src/components/CloudVault.tsx')
  const sheet = app.slice(app.indexOf('{showMobileMore && ('), app.indexOf('{keywordTarget && ('))
  assert.ok(app.includes("{ name: 'Settings' as Section"))
  assert.ok(!sheet.includes('secondaryNavItems[2]'))
  for (const label of ['Cloud vault', 'Login as guest', 'Admin', 'Change profile picture', 'Remove profile picture', 'Lock vault']) assert.ok(sheet.includes(`label: '${label}'`), label)

  const start = cloud.indexOf('<nav className="cloud-mobile-nav"')
  const nav = cloud.slice(start, cloud.indexOf('</nav>', start))
  assert.deepEqual([...nav.matchAll(/<span>([^<]+)<\/span>/g)].map((m) => m[1]), ['Dashboard', 'Files', 'Admin', 'Local', 'More'])
  for (const label of ['Favorites', 'Trash', 'Expiry', 'Versions', 'Mini Admin Panel', 'Change profile picture', 'Remove profile picture', 'Lock cloud vault', 'Refresh', 'Sign out']) assert.ok(cloud.includes(`label: '${label}'`), label)

  assert.ok(appSource('src/simplify.ts').includes('nav:not(.cloud-mobile-nav)'))
  assert.ok(appSource('src/components/AdminPage.tsx').includes('onClick={onLocal}'))
})
