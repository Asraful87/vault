const DEV_R2_BUCKET = 'ashraful-vault-dev'
const PRODUCTION_R2_BUCKET = 'ashraful-vault-prod'
const PRODUCTION_BRANCH = 'main'
export const PRODUCTION_SUPABASE_ORIGIN = 'https://zbqqrgfnerqrwesfxnnl.supabase.co'
export const DEVELOPMENT_SUPABASE_ORIGIN = 'https://yiwamyomwnejkwhpugcq.supabase.co'

export type BuildTarget = 'local' | 'preview' | 'production'

export function isCloudflarePagesBuild(environment: Record<string, string | undefined>): boolean {
  return environment.CF_PAGES === '1'
}

function cloudflareBranch(environment: Record<string, string | undefined>): string {
  const branch = environment.CF_PAGES_BRANCH?.trim()
  if (!branch) {
    throw new Error('Cloudflare Pages build blocked: CF_PAGES_BRANCH is required to select the build target.')
  }
  return branch
}

function cloudflarePagesTarget(environment: Record<string, string | undefined>): BuildTarget {
  return cloudflareBranch(environment) === PRODUCTION_BRANCH ? 'production' : 'preview'
}

export function resolveDefaultBuildTarget(
  environment: Record<string, string | undefined>,
): BuildTarget {
  return isCloudflarePagesBuild(environment) ? cloudflarePagesTarget(environment) : 'local'
}

export function assertBuildTargetAllowed(
  target: BuildTarget,
  environment: Record<string, string | undefined>,
): void {
  if (!isCloudflarePagesBuild(environment)) return
  const expected = cloudflarePagesTarget(environment)
  if (target !== expected) {
    throw new Error(`Cloudflare Pages branch "${cloudflareBranch(environment)}" must use the "${expected}" target; refusing "${target}".`)
  }
}

function supabaseOrigin(value: string | undefined, label: string): string {
  if (!value?.trim()) throw new Error(`${label} is required.`)
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`${label} must be a valid HTTPS Supabase URL.`)
  }
  if (url.protocol !== 'https:' || !url.hostname || url.hostname.includes('*')
    || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error(`${label} must be a valid HTTPS Supabase URL.`)
  }
  return url.origin
}

export function parseEnvContent(contents: string): Record<string, string> {
  const values: Record<string, string> = {}
  for (const line of contents.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/)
    if (!match) continue
    const rawValue = match[2]
    values[match[1]] = rawValue.length >= 2 && rawValue[0] === rawValue[rawValue.length - 1]
      && (rawValue[0] === '"' || rawValue[0] === "'")
      ? rawValue.slice(1, -1)
      : rawValue
  }
  return values
}

export function assertPreviewEnvironment(
  preview: Record<string, string>,
  developmentRuntime: Record<string, string>,
): void {
  const missing = ['VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY']
    .filter((name) => !preview[name]?.trim())
  if (missing.length) {
    throw new Error(`Preview build blocked: missing values in .env.preview.local: ${missing.join(', ')}`)
  }
  if (supabaseOrigin(preview.VITE_SUPABASE_URL, 'Preview VITE_SUPABASE_URL')
      !== supabaseOrigin(developmentRuntime.SUPABASE_URL, 'Preview SUPABASE_URL')
    || !developmentRuntime.SUPABASE_PUBLISHABLE_KEY
    || preview.VITE_SUPABASE_PUBLISHABLE_KEY !== developmentRuntime.SUPABASE_PUBLISHABLE_KEY) {
    throw new Error('Preview build blocked: frontend settings must match the development Pages Function project.')
  }
}

export function renderSecurityHeaders(supabaseUrl: string | undefined): string {
  const origin = supabaseOrigin(supabaseUrl, 'VITE_SUPABASE_URL')
  return [
    '/*',
    '  X-Content-Type-Options: nosniff',
    '  Referrer-Policy: no-referrer',
    '  X-Frame-Options: DENY',
    '  X-Permitted-Cross-Domain-Policies: none',
    '  Permissions-Policy: camera=(), microphone=(), geolocation=()',
    '  Cross-Origin-Opener-Policy: same-origin',
    '  Cross-Origin-Resource-Policy: same-origin',
    '  Strict-Transport-Security: max-age=31536000; includeSubDomains',
    `  Content-Security-Policy: default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; connect-src 'self' ${origin}; manifest-src 'self'; worker-src 'self' blob:; frame-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests`,
    '',
    '/index.html',
    '  Cache-Control: no-store',
    '',
  ].join('\n')
}

export function verifyBundleContainsSettings(
  bundles: string[],
  supabaseUrl: string,
  publishableKey: string,
): boolean {
  const combined = bundles.join('\n')
  return combined.includes(supabaseUrl) && combined.includes(publishableKey)
}

export function environmentR2Bucket(config: string, environment: string): string | null {
  const header = `[[env.${environment}.r2_buckets]]`
  const lines = config.split(/\r?\n/)
  const start = lines.findIndex((line) => line.trim() === header)
  if (start < 0) return null

  let binding: string | null = null
  let bucket: string | null = null
  for (const line of lines.slice(start + 1)) {
    const trimmed = line.trim()
    if (trimmed.startsWith('[')) break
    const bindingMatch = line.match(/^\s*binding\s*=\s*["']([^"']+)["']\s*$/)
    if (bindingMatch) binding = bindingMatch[1]
    const bucketMatch = line.match(/^\s*bucket_name\s*=\s*["']([^"']+)["']\s*$/)
    if (bucketMatch) bucket = bucketMatch[1]
  }
  return binding === 'VAULT_BUCKET' ? bucket : null
}

export function assertPreviewR2Bucket(config: string): string {
  const bucket = environmentR2Bucket(config, 'preview')
  if (bucket !== DEV_R2_BUCKET) {
    throw new Error('Preview is blocked: its R2 binding must use the dedicated development bucket.')
  }
  if (environmentR2Bucket(config, 'production') === bucket) {
    throw new Error('Preview is blocked: its R2 binding must not share the Production bucket.')
  }
  return bucket
}

export function validateCloudflarePreviewBuildEnvironment(
  environment: Record<string, string | undefined>,
  wranglerConfig: string,
): void {
  assertPreviewR2Bucket(wranglerConfig)

  const required = [
    'VITE_SUPABASE_URL',
    'VITE_SUPABASE_PUBLISHABLE_KEY',
    'VITE_DEVELOPMENT_SUPABASE_URL',
    'VITE_DEVELOPMENT_SUPABASE_PUBLISHABLE_KEY',
    'VITE_OWNER_EMAIL',
  ]
  const missing = required.filter((name) => !environment[name]?.trim())
  if (missing.length) {
    throw new Error(`Preview build blocked: missing Preview environment values: ${missing.join(', ')}`)
  }
  if (environment.VITE_VAULT_ENV !== 'preview') {
    throw new Error('Preview build blocked: set VITE_VAULT_ENV=preview in Preview only.')
  }
  const previewOrigin = supabaseOrigin(environment.VITE_SUPABASE_URL, 'Preview VITE_SUPABASE_URL')
  const developmentOrigin = supabaseOrigin(environment.VITE_DEVELOPMENT_SUPABASE_URL, 'Preview VITE_DEVELOPMENT_SUPABASE_URL')
  if (previewOrigin === PRODUCTION_SUPABASE_ORIGIN) {
    throw new Error('Preview build blocked: the frontend Supabase URL points to the Production project.')
  }
  if (previewOrigin !== developmentOrigin) {
    throw new Error('Preview build blocked: the frontend Supabase URL must match the development project; refusing Production resources.')
  }
  if (environment.VITE_SUPABASE_PUBLISHABLE_KEY !== environment.VITE_DEVELOPMENT_SUPABASE_PUBLISHABLE_KEY) {
    throw new Error('Preview build blocked: the frontend publishable key must match the development project.')
  }
}

export function assertProductionR2Bucket(config: string): string {
  const bucket = environmentR2Bucket(config, 'production')
  if (!bucket) {
    throw new Error('Production is blocked: configure an explicit production R2 bucket before building or deploying.')
  }
  if (bucket !== PRODUCTION_R2_BUCKET) {
    throw new Error('Production is blocked: its R2 binding must use the dedicated Production bucket.')
  }
  if (environmentR2Bucket(config, 'preview') === bucket) {
    throw new Error('Production is blocked: its R2 binding must not share the Preview bucket.')
  }
  return bucket
}

export function assertProductionEnvironmentSeparation(
  production: Record<string, string>,
  development: Record<string, string>,
): void {
  const developmentUrl = development.VITE_SUPABASE_URL || production.VITE_DEVELOPMENT_SUPABASE_URL
  const productionUrl = production.VITE_SUPABASE_URL
    ? supabaseOrigin(production.VITE_SUPABASE_URL, 'Production VITE_SUPABASE_URL')
    : null
  const developmentOrigin = developmentUrl
    ? supabaseOrigin(developmentUrl, 'Development VITE_SUPABASE_URL')
    : null
  if (productionUrl && productionUrl === developmentOrigin) {
    throw new Error('Production is blocked: its frontend Supabase URL matches the development project.')
  }
  const runtimeUrl = production.SUPABASE_URL
    ? supabaseOrigin(production.SUPABASE_URL, 'Production SUPABASE_URL')
    : null
  if (runtimeUrl && runtimeUrl === developmentOrigin) {
    throw new Error('Production is blocked: its Function Supabase URL matches the development project.')
  }
  if (productionUrl && runtimeUrl && productionUrl !== runtimeUrl) {
    throw new Error('Production is blocked: frontend and Function Supabase URLs target different projects.')
  }
  const developmentKey = development.VITE_SUPABASE_PUBLISHABLE_KEY
    || production.VITE_DEVELOPMENT_SUPABASE_PUBLISHABLE_KEY
  if (production.VITE_SUPABASE_PUBLISHABLE_KEY && production.VITE_SUPABASE_PUBLISHABLE_KEY === developmentKey) {
    throw new Error('Production is blocked: its frontend publishable key matches the development project.')
  }
  if (production.SUPABASE_PUBLISHABLE_KEY && production.SUPABASE_PUBLISHABLE_KEY === developmentKey) {
    throw new Error('Production is blocked: its Function publishable key matches the development project.')
  }
}

export function validateProductionBuildEnvironment(
  environment: Record<string, string | undefined>,
  wranglerConfig: string,
): void {
  assertProductionR2Bucket(wranglerConfig)

  const required = [
    'VITE_SUPABASE_URL',
    'VITE_DEVELOPMENT_SUPABASE_URL',
    'VITE_SUPABASE_PUBLISHABLE_KEY',
    'VITE_DEVELOPMENT_SUPABASE_PUBLISHABLE_KEY',
    'VITE_OWNER_EMAIL',
  ]
  const missing = required.filter((name) => !environment[name]?.trim())
  if (missing.length) {
    throw new Error(`Production build blocked: missing environment values: ${missing.join(', ')}`)
  }
  if (environment.VITE_VAULT_ENV !== 'production') {
    throw new Error('Production build blocked: set VITE_VAULT_ENV=production in Production only.')
  }
  if (environment.VAULT_PRODUCTION_READY !== 'true') {
    throw new Error('Production build blocked: Production resources have not been explicitly marked ready.')
  }
  const productionOrigin = supabaseOrigin(environment.VITE_SUPABASE_URL, 'Production VITE_SUPABASE_URL')
  const developmentOrigin = supabaseOrigin(environment.VITE_DEVELOPMENT_SUPABASE_URL, 'Production VITE_DEVELOPMENT_SUPABASE_URL')
  if (productionOrigin === DEVELOPMENT_SUPABASE_ORIGIN) {
    throw new Error('Production build blocked: the frontend Supabase URL points to the known Development project.')
  }
  if (productionOrigin === developmentOrigin) {
    throw new Error('Production build blocked: the frontend Supabase URL points to the development project.')
  }
  if (environment.SUPABASE_URL) {
    const runtimeOrigin = supabaseOrigin(environment.SUPABASE_URL, 'Production SUPABASE_URL')
    if (runtimeOrigin === DEVELOPMENT_SUPABASE_ORIGIN) {
      throw new Error('Production build blocked: the Function Supabase URL points to the known Development project.')
    }
    if (runtimeOrigin === developmentOrigin) {
      throw new Error('Production build blocked: the Function Supabase URL points to the development project.')
    }
    if (runtimeOrigin !== productionOrigin) {
      throw new Error('Production build blocked: frontend and Function Supabase URLs target different projects.')
    }
  }
  if (environment.VITE_SUPABASE_PUBLISHABLE_KEY === environment.VITE_DEVELOPMENT_SUPABASE_PUBLISHABLE_KEY) {
    throw new Error('Production build blocked: the frontend publishable key matches the development project.')
  }
  if (environment.SUPABASE_PUBLISHABLE_KEY
    && environment.SUPABASE_PUBLISHABLE_KEY === environment.VITE_DEVELOPMENT_SUPABASE_PUBLISHABLE_KEY) {
    throw new Error('Production build blocked: the Function publishable key matches the development project.')
  }
}

export function assertDeploymentArtifact(actualTarget: string, requestedTarget: string): void {
  if (actualTarget !== requestedTarget) {
    throw new Error(`Deployment blocked: the build artifact is for "${actualTarget}", not "${requestedTarget}".`)
  }
}

export function deploymentBranch(target: string): string {
  if (target === 'preview') return 'preview'
  if (target === 'production') return 'main'
  throw new Error('Deployment target must be preview or production.')
}
