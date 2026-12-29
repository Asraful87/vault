export interface Upload { id: string; guest_name: string; file_name: string; bytes: number; created_at: string; status: 'ready' | 'removed' }
export interface AdminFile { id: string; name: string; bytes: number; folder: boolean; status: string; created: string; updated: string; expiry: string | null }

export function newPin(): string {
  return String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, '0')
}

export function clientSummary(uploads: readonly Upload[]) {
  const clients = new Map<string, { name: string; files: number; waiting: number; bytes: number; last: string }>()
  for (const u of uploads) {
    const c = clients.get(u.guest_name) ?? { name: u.guest_name, files: 0, waiting: 0, bytes: 0, last: '' }
    c.files += 1
    c.bytes += u.bytes
    if (u.status === 'ready') c.waiting += 1
    if (u.created_at > c.last) c.last = u.created_at
    clients.set(u.guest_name, c)
  }
  return [...clients.values()].sort((a, b) => b.last.localeCompare(a.last))
}

export function timeline(files: readonly AdminFile[], uploads: readonly Upload[], limit = 30) {
  return [
    ...files.map((f) => ({ key: `f-${f.id}`, at: f.updated, text: `${f.updated === f.created ? 'Added' : 'Updated'} ${f.name}` })),
    ...uploads.map((u) => ({ key: `u-${u.id}`, at: u.created_at, text: `${u.guest_name} sent ${u.file_name}` })),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, limit)
}

/** Documents that are expired or expire within `within` days, soonest first. */
export function expiryAlerts(files: readonly AdminFile[], today: string, within = 30) {
  return files
    .flatMap((f) => (f.expiry ? [{ id: f.id, name: f.name, date: f.expiry, days: Math.round((Date.parse(f.expiry) - Date.parse(today)) / 86_400_000) }] : []))
    .filter((f) => f.days <= within)
    .sort((a, b) => a.days - b.days)
}
