export type DateKind = '' | 'dob' | 'issue' | 'expiry' | 'other'
export interface FoundDate { raw: string; iso: string; context: string; kind: DateKind; ambiguous: boolean }

export function daysLeft(iso: string, now = new Date()): number {
  const [y, m, d] = iso.split('-').map(Number)
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 86_400_000)
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12, january: 1, february: 2, march: 3, april: 4, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12 }

/** Finds YYYY-MM-DD and DD/MM/YYYY (or MM/DD when only that is valid) dates. */
export function parseDates(text: string): FoundDate[] {
  const out: FoundDate[] = []
  let previousEnd = 0
  for (const match of text.matchAll(/\b(?:(\d{4})-(\d{1,2})-(\d{1,2})|(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}))\b/g)) {
    const [raw, y1, m1, d1, a, b, y2] = match
    const year = Number(y1 ?? y2)
    let month = Number(m1 ?? b)
    let day = Number(d1 ?? a)
    if (!y1 && month > 12) [day, month] = [month, day]
    const check = new Date(Date.UTC(year, month - 1, day))
    if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) continue
    // Only the words since the previous date can label this one.
    const before = text.slice(Math.max(previousEnd, match.index - 30), match.index)
    previousEnd = match.index + raw.length
    const kind: DateKind = /birth|d\.?o\.?b/i.test(before) ? 'dob' : /issue/i.test(before) ? 'issue' : /expir|valid (until|till|thru|to)/i.test(before) ? 'expiry' : ''
    out.push({ raw, iso: check.toISOString().slice(0, 10), context: `${before}${raw}`.trim(), kind, ambiguous: !y1 && Number(a) <= 12 && Number(b) <= 12 && a !== b })
  }
  for (const match of text.matchAll(/\b(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{4})\b/gi)) {
    const [raw, d, mon, y] = match
    const month = MONTHS[mon.toLowerCase()]
    const day = Number(d), year = Number(y)
    const check = new Date(Date.UTC(year, month - 1, day))
    if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) continue
    const before = text.slice(Math.max(0, match.index - 30), match.index)
    const kind: DateKind = /birth|d\.?o\.?b/i.test(before) ? 'dob' : /issue/i.test(before) ? 'issue' : /expir|valid (until|till|thru|to)/i.test(before) ? 'expiry' : ''
    out.push({ raw, iso: check.toISOString().slice(0, 10), context: `${before}${raw}`.trim(), kind, ambiguous: false })
  }
  for (const match of text.matchAll(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{1,2}),?\s+(\d{4})\b/gi)) {
    const [raw, mon, d, y] = match
    const month = MONTHS[mon.toLowerCase()]
    const day = Number(d), year = Number(y)
    const check = new Date(Date.UTC(year, month - 1, day))
    if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) continue
    const before = text.slice(Math.max(0, match.index - 30), match.index)
    const kind: DateKind = /birth|d\.?o\.?b/i.test(before) ? 'dob' : /issue/i.test(before) ? 'issue' : /expir|valid (until|till|thru|to)/i.test(before) ? 'expiry' : ''
    out.push({ raw, iso: check.toISOString().slice(0, 10), context: `${before}${raw}`.trim(), kind, ambiguous: false })
  }
  return out
}
