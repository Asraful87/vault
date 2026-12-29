const year = (text: string, label: RegExp) => label.exec(text)?.[1]
const BANKS = ['BRAC', 'Dutch-Bangla', 'Islami', 'City', 'Eastern', 'Sonali', 'Prime', 'Pubali']

/** A file name stem for a document we are sure about, otherwise null. Never includes names or ID numbers. */
export function classifyDocument(input: string): string | null {
  const text = input.replace(/\s+/g, ' ')
  const has = (pattern: RegExp) => pattern.test(text)
  if (has(/P<[A-Z]{3}[A-Z<]{5,}/) || (has(/\bpassport\b/i) && has(/nationality/i) && has(/date of (birth|issue|expiry)/i))) return 'Passport'
  if (has(/driving (licen[cs]e)/i) && has(/BRTA|road transport|licen[cs]e no|valid/i)) return 'Driving-Licence'
  if (has(/national id(entity)? card/i) && has(/bangladesh|date of birth|NID/i)) return 'National-ID'
  const exam = /(secondary|higher secondary) school certificate|higher secondary certificate/i.exec(text)
  if (exam && has(/board|examination/i)) {
    const kind = /higher/i.test(exam[0]) ? 'HSC' : 'SSC'
    const passed = year(text, /examination[^0-9]{0,30}((?:19|20)\d\d)/i)
    return `${kind}-Certificate${passed ? `-${passed}` : ''}`
  }
  if (has(/birth (registration )?certificate/i) && has(/registration|date of birth/i)) return 'Birth-Certificate'
  if (has(/(bank statement|statement of account|account statement)/i) && has(/balance/i)) {
    const bank = BANKS.find((name) => new RegExp(`\\b${name}(?:[- ]Bangladesh)? Bank\\b`, 'i').test(text))
    return bank ? `${bank}-Bank-Statement` : 'Bank-Statement'
  }
  if (has(/\binvoice\b/i) && has(/invoice (no|number|#|date)/i) && has(/total|amount due/i)) {
    const issued = year(text, /invoice date[^0-9]{0,10}(?:\d{1,2}[/.-]\d{1,2}[/.-])?((?:19|20)\d\d)/i)
    return issued ? `Invoice-${issued}` : 'Invoice'
  }
  return null
}

/** Keeps the extension and adds -2, -3 … when the name is taken. */
export function uniqueName(stem: string, original: string, taken: Iterable<string>): string {
  const ext = /\.[A-Za-z0-9]{1,8}$/.exec(original)?.[0].toLowerCase() ?? ''
  const used = new Set(Array.from(taken, (name) => name.toLowerCase()))
  let name = `${stem}${ext}`
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${stem}-${n}${ext}`
  return name
}
