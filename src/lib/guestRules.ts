export const GUEST_MAX_BYTES = 50 * 1024 * 1024

const BLOCKED = new Set('exe dll msi msp scr com bat cmd ps1 psm1 sh bash zsh fish js mjs cjs jse ts vbs vbe wsf wsh hta jar apk ipa app dmg pkg deb rpm py rb pl php lnk reg cpl sys iso img html htm xhtml svg'.split(' '))

export function cleanName(raw: string, max: number): string {
  const base = raw.normalize('NFC').split(/[\\/]/).pop() ?? ''
  const safe = base.replace(/[\p{Cc}\p{Cf}<>:"|?*]/gu, '').replace(/^[.\s]+|[.\s]+$/g, '')
  if (safe.length <= max) return safe
  const dot = safe.lastIndexOf('.')
  const ext = dot > 0 && safe.length - dot <= 16 ? safe.slice(dot) : ''
  return safe.slice(0, max - ext.length) + ext
}

export function fileProblem(name: string, size: number): string | null {
  if (!name) return 'This file needs a valid name.'
  if (size <= 0) return 'This file is empty.'
  if (size > GUEST_MAX_BYTES) return 'This file is bigger than 50 MB.'
  if (BLOCKED.has(name.split('.').pop()!.toLowerCase())) return 'Programs and scripts are not allowed.'
  return null
}

/** Catches renamed programs: Windows, Linux and macOS executables, and shell scripts. */
export function looksExecutable(bytes: Uint8Array): boolean {
  const head = Array.from(bytes.subarray(0, 4), (b) => b.toString(16).padStart(2, '0')).join('')
  return head.startsWith('4d5a') || head.startsWith('2321') || ['7f454c46', 'cffaedfe', 'cefaedfe', 'cafebabe'].includes(head)
}
