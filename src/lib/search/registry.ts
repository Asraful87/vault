import { tokenizeSearchText } from './normalize.ts'

export interface SearchCategoryDefinition {
  id: string
  label: string
  labelBn: string
  aliases: readonly string[]
  extensions?: readonly string[]
}

/**
 * Bilingual document-category aliases. Matching a query against these aliases
 * expands the search semantically (for example, "resume" finds files named
 * "cv"), and every such match is reported as semantic rather than as an exact
 * filename match.
 */
export const SEARCH_CATEGORIES: readonly SearchCategoryDefinition[] = [
  {
    id: 'birth-certificate',
    label: 'Birth Certificate',
    labelBn: 'জন্ম সনদ',
    aliases: [
      'birth certificate', 'birth certificates', 'birth registration certificate', 'birth cert',
      'জন্ম সনদ', 'জন্ম নিবন্ধন সনদ', 'জন্ম নিবন্ধন', 'জন্ম সার্টিফিকেট',
    ],
  },
  {
    id: 'nid',
    label: 'NID',
    labelBn: 'জাতীয় পরিচয়পত্র',
    aliases: [
      'nid', 'nids', 'nid card', 'national id', 'national id card', 'national identity card', 'voter id', 'voter id card',
      'জাতীয় পরিচয়পত্র', 'জাতীয় পরিচয় পত্র', 'ভোটার আইডি', 'ভোটার পরিচয়পত্র', 'এনআইডি', 'আইডি কার্ড',
    ],
  },
  {
    id: 'passport',
    label: 'Passport',
    labelBn: 'পাসপোর্ট',
    aliases: ['passport', 'passports', 'পাসপোর্ট', 'পাসপোর্ট নম্বর'],
  },
  {
    id: 'cv',
    label: 'CV',
    labelBn: 'জীবনবৃত্তান্ত',
    aliases: [
      'cv', 'cvs', 'resume', 'resumes', 'curriculum vitae',
      'জীবনবৃত্তান্ত', 'সিভি', 'রিজিউম', 'কর্মজীবন বিবরণী',
    ],
  },
  {
    id: 'academic-documents',
    label: 'Academic Documents',
    labelBn: 'শিক্ষা সংক্রান্ত ডকুমেন্ট',
    aliases: [
      'academic documents', 'academic document', 'academic certificate', 'academic certificates',
      'transcript', 'transcripts', 'marksheet', 'marksheets', 'mark sheet', 'result sheet',
      'degree certificate', 'diploma', 'admit card', 'education certificate',
      'শিক্ষা সনদ', 'একাডেমিক ডকুমেন্ট', 'একাডেমিক সনদ', 'ট্রান্সক্রিপ্ট', 'মার্কশিট', 'মার্ক শিট',
      'ফলাফলপত্র', 'ডিগ্রি সনদ', 'ডিপ্লোমা', 'ভর্তি কার্ড',
    ],
  },
  {
    id: 'driving-license',
    label: 'Driving License',
    labelBn: 'ড্রাইভিং লাইসেন্স',
    aliases: [
      'driving license', 'driving licence', 'drivers license', "driver's license", 'driving permit', 'dl',
      'ড্রাইভিং লাইসেন্স', 'চালকের লাইসেন্স', 'ড্রাইভিং পারমিট',
    ],
  },
  {
    id: 'bank-statement',
    label: 'Bank Statement',
    labelBn: 'ব্যাংক স্টেটমেন্ট',
    aliases: [
      'bank statement', 'bank statements', 'account statement', 'statement of account', 'bank account statement',
      'ব্যাংক স্টেটমেন্ট', 'ব্যাংক হিসাব বিবরণী', 'হিসাব বিবরণী', 'অ্যাকাউন্ট স্টেটমেন্ট',
    ],
  },
  {
    id: 'tax',
    label: 'Tax',
    labelBn: 'কর',
    aliases: [
      'tax', 'taxes', 'taxation', 'tax return', 'tax returns', 'income tax', 'tin', 'taxpayer identification',
      'কর', 'আয়কর', 'ট্যাক্স', 'কর রিটার্ন', 'ট্যাক্স রিটার্ন', 'টিআইএন', 'করদাতা শনাক্তকরণ',
    ],
  },
  {
    id: 'utility-bills',
    label: 'Utility Bills',
    labelBn: 'ইউটিলিটি বিল',
    aliases: [
      'utility bill', 'utility bills', 'electricity bill', 'electric bill', 'power bill', 'gas bill', 'water bill',
      'internet bill', 'phone bill', 'mobile bill',
      'ইউটিলিটি বিল', 'বিদ্যুৎ বিল', 'গ্যাস বিল', 'পানির বিল', 'পানি বিল', 'ইন্টারনেট বিল', 'ফোন বিল', 'মোবাইল বিল', 'কারেন্ট বিল',
    ],
  },
  {
    id: 'medical-reports',
    label: 'Medical Reports',
    labelBn: 'মেডিকেল রিপোর্ট',
    aliases: [
      'medical report', 'medical reports', 'lab report', 'lab reports', 'pathology report', 'prescription',
      'prescriptions', 'diagnosis', 'blood test report', 'health report', 'medical certificate',
      'মেডিকেল রিপোর্ট', 'চিকিৎসা প্রতিবেদন', 'চিকিৎসা রিপোর্ট', 'ল্যাব রিপোর্ট', 'প্রেসক্রিপশন', 'রোগ নির্ণয়',
      'ডায়াগনস্টিক রিপোর্ট', 'রক্ত পরীক্ষা', 'স্বাস্থ্য প্রতিবেদন',
    ],
  },
  {
    id: 'contracts',
    label: 'Contracts',
    labelBn: 'চুক্তিপত্র',
    aliases: [
      'contract', 'contracts', 'agreement', 'agreements', 'lease agreement', 'deed', 'deeds',
      'power of attorney', 'memorandum of understanding', 'mou',
      'চুক্তি', 'চুক্তিপত্র', 'চুক্তিনামা', 'দলিল', 'বায়না', 'বায়না দলিল', 'সমঝোতা স্মারক', 'পাওয়ার অব অ্যাটর্নি',
    ],
  },
  {
    id: 'photos',
    label: 'Photos',
    labelBn: 'ছবি',
    aliases: [
      'photo', 'photos', 'photograph', 'photographs', 'picture', 'pictures', 'image', 'images', 'selfie', 'selfies',
      'ছবি', 'ছবিসমূহ', 'ফটো', 'ফটোগ্রাফ', 'স্থিরচিত্র',
    ],
    extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'avif', 'heic', 'heif', 'svg'],
  },
  {
    id: 'general-pdf',
    label: 'General PDF',
    labelBn: 'সাধারণ পিডিএফ',
    aliases: ['pdf', 'pdfs', 'pdf document', 'pdf documents', 'general pdf', 'পিডিএফ', 'সাধারণ পিডিএফ'],
    extensions: ['pdf'],
  },
]

interface CompiledAlias {
  display: string
  tokens: readonly string[]
}

export interface CompiledSearchCategory {
  definition: SearchCategoryDefinition
  aliases: readonly CompiledAlias[]
  extensions: ReadonlySet<string>
}

function compileCategory(definition: SearchCategoryDefinition): CompiledSearchCategory {
  const aliases = definition.aliases
    .map((display) => ({ display, tokens: tokenizeSearchText(display) }))
    .filter((alias) => alias.tokens.length > 0)
    .sort((left, right) => right.tokens.length - left.tokens.length || right.tokens.join(' ').length - left.tokens.join(' ').length)
  return {
    definition,
    aliases,
    extensions: new Set(definition.extensions ?? []),
  }
}

const COMPILED_CATEGORIES: readonly CompiledSearchCategory[] = SEARCH_CATEGORIES.map(compileCategory)

/** A query token can abbreviate an alias token (for example "cert" → "certificate"). */
function queryTokenMatchesAliasToken(queryToken: string, aliasToken: string): boolean {
  if (queryToken === aliasToken) return true
  return queryToken.length >= 3 && aliasToken.startsWith(queryToken)
}

function readActivatedTokenIndexes(
  alias: CompiledAlias,
  tokens: readonly string[],
): { indexes: number[]; matchedTokens: number } | null {
  const indexes: number[] = []
  for (const aliasToken of alias.tokens) {
    const matchIndex = tokens.findIndex((token, index) => !indexes.includes(index) && queryTokenMatchesAliasToken(token, aliasToken))
    if (matchIndex < 0) return null
    indexes.push(matchIndex)
  }
  return { indexes, matchedTokens: alias.tokens.length }
}

export interface ActivatedSemanticCategory {
  category: CompiledSearchCategory
  alias: string
  queryTokenIndexes: readonly number[]
}

/**
 * Returns categories whose complete alias phrase is present in the query
 * tokens. Longer aliases win for the same category so "income tax" is
 * preferred over "tax". Results stay in registry order.
 */
export function resolveSemanticCategories(tokens: readonly string[]): ActivatedSemanticCategory[] {
  if (tokens.length === 0) return []
  const activated: ActivatedSemanticCategory[] = []
  for (const category of COMPILED_CATEGORIES) {
    let best: { alias: CompiledAlias; indexes: number[]; matchedTokens: number } | null = null
    for (const alias of category.aliases) {
      const match = readActivatedTokenIndexes(alias, tokens)
      if (!match) continue
      if (
        !best
        || match.matchedTokens > best.matchedTokens
        || (match.matchedTokens === best.matchedTokens && alias.display.length > best.alias.display.length)
      ) {
        best = { alias, indexes: match.indexes, matchedTokens: match.matchedTokens }
      }
    }
    if (best) {
      activated.push({
        category,
        alias: best.alias.display,
        queryTokenIndexes: best.indexes,
      })
    }
  }
  return activated
}

/**
 * Semantic matching of a file/folder against categories the user's query
 * activated. Candidate tokens may come from the name or a custom alias.
 */
export interface SemanticCandidateTokens {
  nameTokens: readonly string[]
  aliasTokenGroups: readonly (readonly string[])[]
  extension: string
}

/** Alias tokens match whole candidate tokens, with limited plural/suffix tolerance for 4+ letters. */
function aliasTokenMatchesCandidateToken(aliasToken: string, candidateToken: string): boolean {
  if (aliasToken === candidateToken) return true
  return aliasToken.length >= 4
    && candidateToken.startsWith(aliasToken)
    && candidateToken.length - aliasToken.length <= 2
}

function aliasMatchesTokenGroup(aliasTokens: readonly string[], candidateTokens: readonly string[]): boolean {
  return aliasTokens.every((aliasToken) => candidateTokens.some((candidateToken) => aliasTokenMatchesCandidateToken(aliasToken, candidateToken)))
}

export interface SemanticCandidateMatch {
  category: CompiledSearchCategory
  alias: string | null
  extension: string | null
  queryTokenIndexes: readonly number[]
  queryAlias: string
}

/** All activated categories that semantically match one candidate. */
export function matchSemanticCategories(
  active: readonly ActivatedSemanticCategory[],
  candidate: SemanticCandidateTokens,
): SemanticCandidateMatch[] {
  if (active.length === 0) return []
  const matches: SemanticCandidateMatch[] = []
  for (const entry of active) {
    const { category } = entry
    let matchedAlias: string | null = null
    let matchedExtension: string | null = null
    const candidateGroups = [candidate.nameTokens, ...candidate.aliasTokenGroups]
    for (const alias of category.aliases) {
      if (candidateGroups.some((group) => aliasMatchesTokenGroup(alias.tokens, group))) {
        matchedAlias = alias.display
        break
      }
    }
    if (!matchedAlias && candidate.extension && category.extensions.has(candidate.extension)) {
      matchedExtension = candidate.extension
    }
    if (matchedAlias || matchedExtension) {
      matches.push({
        category,
        alias: matchedAlias,
        extension: matchedExtension,
        queryTokenIndexes: entry.queryTokenIndexes,
        queryAlias: entry.alias,
      })
    }
  }
  return matches
}

/** Test/inspection helper: normalized aliases for a category id. */
export function categoryAliasesFor(id: string): readonly string[] {
  return SEARCH_CATEGORIES.find((category) => category.id === id)?.aliases ?? []
}
