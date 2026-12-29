import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  assertBuildTargetAllowed,
  assertPreviewEnvironment,
  assertPreviewR2Bucket,
  assertProductionEnvironmentSeparation,
  assertProductionR2Bucket,
  assertDeploymentArtifact,
  deploymentBranch,
  DEVELOPMENT_SUPABASE_ORIGIN,
  environmentR2Bucket,
  PRODUCTION_SUPABASE_ORIGIN,
  renderSecurityHeaders,
  resolveDefaultBuildTarget,
  validateCloudflarePreviewBuildEnvironment,
  validateProductionBuildEnvironment,
  verifyBundleContainsSettings,
} from '../scripts/deploymentConfig.ts'

const wranglerConfig = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8')

test('Cloudflare Pages maps main to production and non-main branches to preview', () => {
  assert.equal(resolveDefaultBuildTarget({}), 'local')
  assert.equal(resolveDefaultBuildTarget({ CF_PAGES: '1', CF_PAGES_BRANCH: 'main' }), 'production')
  assert.equal(resolveDefaultBuildTarget({ CF_PAGES: '1', CF_PAGES_BRANCH: 'feature/demo' }), 'preview')
  assert.equal(resolveDefaultBuildTarget({ CF_PAGES: '1', CF_PAGES_BRANCH: 'preview' }), 'preview')
  assert.throws(
    () => resolveDefaultBuildTarget({ CF_PAGES: '1' }),
    /CF_PAGES_BRANCH is required/,
  )

  assert.doesNotThrow(() => assertBuildTargetAllowed('production', { CF_PAGES: '1', CF_PAGES_BRANCH: 'main' }))
  assert.throws(
    () => assertBuildTargetAllowed('local', { CF_PAGES: '1', CF_PAGES_BRANCH: 'main' }),
    /branch "main" must use the "production" target/,
  )
  assert.throws(
    () => assertBuildTargetAllowed('preview', { CF_PAGES: '1', CF_PAGES_BRANCH: 'main' }),
    /branch "main" must use the "production" target/,
  )

  assert.doesNotThrow(() => assertBuildTargetAllowed('preview', { CF_PAGES: '1', CF_PAGES_BRANCH: 'feature/demo' }))
  assert.throws(
    () => assertBuildTargetAllowed('production', { CF_PAGES: '1', CF_PAGES_BRANCH: 'feature/demo' }),
    /branch "feature\/demo" must use the "preview" target/,
  )
  assert.throws(
    () => assertBuildTargetAllowed('local', { CF_PAGES: '1', CF_PAGES_BRANCH: 'feature/demo' }),
    /branch "feature\/demo" must use the "preview" target/,
  )
  assert.throws(
    () => assertBuildTargetAllowed('preview', { CF_PAGES: '1' }),
    /CF_PAGES_BRANCH is required/,
  )

  assert.doesNotThrow(() => assertBuildTargetAllowed('local', {}))
  assert.doesNotThrow(() => assertBuildTargetAllowed('preview', {}))
  assert.doesNotThrow(() => assertBuildTargetAllowed('production', {}))
})

test('local, Preview, and Production use separate explicit R2 environment bindings', () => {
  assert.match(wranglerConfig, /bucket_name = "ashraful-vault-dev"/)
  assert.match(wranglerConfig, /bucket_name = "ashraful-vault-prod"/)
  assert.equal(environmentR2Bucket(wranglerConfig, 'preview'), 'ashraful-vault-dev')
  assert.equal(environmentR2Bucket(wranglerConfig, 'production'), 'ashraful-vault-prod')
  assert.equal(assertPreviewR2Bucket(wranglerConfig), 'ashraful-vault-dev')
  assert.equal(assertProductionR2Bucket(wranglerConfig), 'ashraful-vault-prod')
})

test('Preview and Production reject missing, shared, wrong, or top-level-fallback buckets', () => {
  const otherProductionConfig = '[[env.production.r2_buckets]]\nbinding = "VAULT_BUCKET"\nbucket_name = "ashraful-vault-other"\n'
  assert.throws(() => assertProductionR2Bucket(otherProductionConfig), /dedicated Production bucket/)

  const topLevelDevConfig = '[[r2_buckets]]\nbinding = "VAULT_BUCKET"\nbucket_name = "ashraful-vault-dev"\n'
  assert.throws(() => assertProductionR2Bucket(topLevelDevConfig), /explicit production R2 bucket/)

  const unsafeProductionConfig = '[[env.production.r2_buckets]]\nbinding = "VAULT_BUCKET"\nbucket_name = "ashraful-vault-dev"\n'
  assert.throws(() => assertProductionR2Bucket(unsafeProductionConfig), /dedicated Production bucket/)

  const missingPreviewConfig = '[[env.production.r2_buckets]]\nbinding = "VAULT_BUCKET"\nbucket_name = "ashraful-vault-prod"\n'
  assert.throws(() => assertPreviewR2Bucket(missingPreviewConfig), /dedicated development bucket/)

  const productionPreviewBucket = '[[env.preview.r2_buckets]]\nbinding = "VAULT_BUCKET"\nbucket_name = "ashraful-vault-prod"\n[[env.production.r2_buckets]]\nbinding = "VAULT_BUCKET"\nbucket_name = "ashraful-vault-prod"\n'
  assert.throws(() => assertPreviewR2Bucket(productionPreviewBucket), /dedicated development bucket/)

  const sharedDevConfig = '[[env.preview.r2_buckets]]\nbinding = "VAULT_BUCKET"\nbucket_name = "ashraful-vault-dev"\n[[env.production.r2_buckets]]\nbinding = "VAULT_BUCKET"\nbucket_name = "ashraful-vault-dev"\n'
  assert.throws(() => assertPreviewR2Bucket(sharedDevConfig), /must not share the Production bucket/)
})

test('non-main branch Preview builds require complete development-only configuration', () => {
  const env = {
    VITE_VAULT_ENV: 'preview',
    VITE_SUPABASE_URL: 'https://development.supabase.co',
    VITE_SUPABASE_PUBLISHABLE_KEY: 'development-publishable-key',
    VITE_DEVELOPMENT_SUPABASE_URL: 'https://development.supabase.co',
    VITE_DEVELOPMENT_SUPABASE_PUBLISHABLE_KEY: 'development-publishable-key',
    VITE_OWNER_EMAIL: 'owner@example.test',
  }

  assert.doesNotThrow(() => validateCloudflarePreviewBuildEnvironment(env, wranglerConfig))
  assert.throws(
    () => validateCloudflarePreviewBuildEnvironment({ ...env, VITE_OWNER_EMAIL: undefined }, wranglerConfig),
    /missing Preview environment values: VITE_OWNER_EMAIL/,
  )
  assert.throws(
    () => validateCloudflarePreviewBuildEnvironment({ ...env, VITE_OWNER_EMAIL: '   ' }, wranglerConfig),
    /missing Preview environment values: VITE_OWNER_EMAIL/,
  )
  assert.throws(
    () => validateCloudflarePreviewBuildEnvironment({}, wranglerConfig),
    /missing Preview environment values/,
  )
  assert.throws(
    () => validateCloudflarePreviewBuildEnvironment({ ...env, VITE_VAULT_ENV: 'production' }, wranglerConfig),
    /set VITE_VAULT_ENV=preview/,
  )
  assert.throws(
    () => validateCloudflarePreviewBuildEnvironment({ ...env, VITE_SUPABASE_URL: 'https://production.supabase.co' }, wranglerConfig),
    /must match the development project/,
  )
  assert.throws(
    () => validateCloudflarePreviewBuildEnvironment({
      ...env,
      VITE_SUPABASE_URL: PRODUCTION_SUPABASE_ORIGIN,
      VITE_DEVELOPMENT_SUPABASE_URL: PRODUCTION_SUPABASE_ORIGIN,
    }, wranglerConfig),
    /points to the Production project/,
  )
  assert.throws(
    () => validateCloudflarePreviewBuildEnvironment({ ...env, VITE_SUPABASE_PUBLISHABLE_KEY: 'production-publishable-key' }, wranglerConfig),
    /publishable key must match the development project/,
  )
  assert.throws(
    () => validateCloudflarePreviewBuildEnvironment(
      env,
      '[[env.preview.r2_buckets]]\nbinding = "VAULT_BUCKET"\nbucket_name = "ashraful-vault-prod"\n',
    ),
    /dedicated development bucket/,
  )
})

test('Preview requires the dedicated settings to match the development runtime project', () => {
  const preview = {
    VITE_SUPABASE_URL: 'https://development.supabase.co',
    VITE_SUPABASE_PUBLISHABLE_KEY: 'development-publishable-key',
  }
  const runtime = {
    SUPABASE_URL: 'https://development.supabase.co/',
    SUPABASE_PUBLISHABLE_KEY: 'development-publishable-key',
  }

  assert.doesNotThrow(() => assertPreviewEnvironment(preview, runtime))
  assert.throws(
    () => assertPreviewEnvironment({ ...preview, VITE_SUPABASE_URL: 'https://other.supabase.co' }, runtime),
    /must match the development Pages Function project/,
  )
  assert.throws(
    () => assertPreviewEnvironment({ ...preview, VITE_SUPABASE_URL: 'not-a-url' }, runtime),
    /valid HTTPS Supabase URL/,
  )
  assert.equal(verifyBundleContainsSettings([
    `const url=${preview.VITE_SUPABASE_URL};const key=${preview.VITE_SUPABASE_PUBLISHABLE_KEY};`,
  ], preview.VITE_SUPABASE_URL, preview.VITE_SUPABASE_PUBLISHABLE_KEY), true)
  assert.equal(verifyBundleContainsSettings(['const url="";const key="";'], preview.VITE_SUPABASE_URL, preview.VITE_SUPABASE_PUBLISHABLE_KEY), false)
})

test('main branch Production builds require explicit environment configuration and matching Supabase projects', () => {
  const productionConfig = '[[env.production.r2_buckets]]\nbinding = "VAULT_BUCKET"\nbucket_name = "ashraful-vault-prod"\n'
  const env = {
    VITE_VAULT_ENV: 'production',
    VAULT_PRODUCTION_READY: 'true',
    VITE_SUPABASE_URL: 'https://production.supabase.co',
    VITE_DEVELOPMENT_SUPABASE_URL: 'https://development.supabase.co',
    VITE_SUPABASE_PUBLISHABLE_KEY: 'production-publishable-key',
    VITE_DEVELOPMENT_SUPABASE_PUBLISHABLE_KEY: 'development-publishable-key',
    VITE_OWNER_EMAIL: 'owner@example.test',
  }

  assert.doesNotThrow(() => validateProductionBuildEnvironment(env, productionConfig))
  assert.doesNotThrow(() => validateProductionBuildEnvironment(env, wranglerConfig))
  assert.throws(
    () => validateProductionBuildEnvironment({ ...env, VITE_OWNER_EMAIL: undefined }, productionConfig),
    /missing environment values: VITE_OWNER_EMAIL/,
  )
  assert.throws(
    () => validateProductionBuildEnvironment({ ...env, VITE_OWNER_EMAIL: '   ' }, productionConfig),
    /missing environment values: VITE_OWNER_EMAIL/,
  )
  assert.throws(
    () => validateProductionBuildEnvironment({ ...env, VITE_DEVELOPMENT_SUPABASE_PUBLISHABLE_KEY: undefined }, productionConfig),
    /missing environment values: VITE_DEVELOPMENT_SUPABASE_PUBLISHABLE_KEY/,
  )
  assert.throws(
    () => validateProductionBuildEnvironment({ ...env, VITE_VAULT_ENV: 'preview' }, productionConfig),
    /set VITE_VAULT_ENV=production/,
  )
  assert.throws(
    () => validateProductionBuildEnvironment({ ...env, VAULT_PRODUCTION_READY: undefined }, productionConfig),
    /not been explicitly marked ready/,
  )
  assert.throws(
    () => validateProductionBuildEnvironment({ ...env, VITE_SUPABASE_URL: 'https://development.supabase.co' }, productionConfig),
    /frontend Supabase URL points to the development project/,
  )
  assert.throws(
    () => validateProductionBuildEnvironment({
      ...env,
      VITE_SUPABASE_URL: DEVELOPMENT_SUPABASE_ORIGIN,
      VITE_DEVELOPMENT_SUPABASE_URL: 'https://other-development.supabase.co',
    }, productionConfig),
    /points to the known Development project/,
  )
  assert.throws(
    () => validateProductionBuildEnvironment({ ...env, VITE_SUPABASE_PUBLISHABLE_KEY: 'development-publishable-key' }, productionConfig),
    /frontend publishable key matches the development project/,
  )
  assert.throws(
    () => validateProductionBuildEnvironment({
      ...env,
      SUPABASE_URL: DEVELOPMENT_SUPABASE_ORIGIN,
    }, productionConfig),
    /Function Supabase URL points to the known Development project/,
  )
  assert.throws(
    () => assertProductionEnvironmentSeparation(
      { VITE_SUPABASE_URL: 'https://development.supabase.co' },
      { VITE_SUPABASE_URL: 'https://development.supabase.co' },
    ),
    /matches the development project/,
  )
  assert.throws(
    () => validateProductionBuildEnvironment({
      ...env,
      SUPABASE_URL: 'https://development.supabase.co',
    }, productionConfig),
    /Function Supabase URL points to the development project/,
  )
  assert.throws(
    () => validateProductionBuildEnvironment({
      ...env,
      SUPABASE_URL: 'https://different-production.supabase.co',
    }, productionConfig),
    /frontend and Function Supabase URLs target different projects/,
  )
  assert.throws(
    () => validateProductionBuildEnvironment({
      ...env,
      VITE_SUPABASE_URL: 'http://production.supabase.co',
    }, productionConfig),
    /valid HTTPS Supabase URL/,
  )
})

test('deployment artifacts and branches require an explicit matching target', () => {
  assert.doesNotThrow(() => assertDeploymentArtifact('preview', 'preview'))
  assert.throws(() => assertDeploymentArtifact('local', 'production'), /not "production"/)
  assert.equal(deploymentBranch('preview'), 'preview')
  assert.equal(deploymentBranch('production'), 'main')
  assert.throws(() => deploymentBranch('main'), /must be preview or production/)
})

test('CSP headers allow only the configured Supabase origin and preserve security restrictions', () => {
  const productionHeaders = renderSecurityHeaders(`${PRODUCTION_SUPABASE_ORIGIN}/`)
  assert.match(productionHeaders, /connect-src 'self' https:\/\/zbqqrgfnerqrwesfxnnl\.supabase\.co;/)
  assert.doesNotMatch(productionHeaders, /\*\.supabase\.co/)
  assert.doesNotMatch(productionHeaders, /yiwamyomwnejkwhpugcq\.supabase\.co/)
  assert.match(productionHeaders, /default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self';/)
  assert.match(productionHeaders, /object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests/)
  assert.match(productionHeaders, /X-Frame-Options: DENY/)
  assert.match(productionHeaders, /Strict-Transport-Security: max-age=31536000; includeSubDomains/)
  assert.match(productionHeaders, /\/index\.html\n  Cache-Control: no-store/)

  const previewHeaders = renderSecurityHeaders(DEVELOPMENT_SUPABASE_ORIGIN)
  assert.match(previewHeaders, /connect-src 'self' https:\/\/yiwamyomwnejkwhpugcq\.supabase\.co;/)
  assert.doesNotMatch(previewHeaders, /zbqqrgfnerqrwesfxnnl\.supabase\.co/)
  assert.throws(() => renderSecurityHeaders(undefined), /VITE_SUPABASE_URL is required/)
  assert.throws(() => renderSecurityHeaders('https://*.supabase.co'), /valid HTTPS Supabase URL/)
  assert.throws(() => renderSecurityHeaders('http://production.supabase.co'), /valid HTTPS Supabase URL/)
  assert.throws(() => renderSecurityHeaders('https://production.supabase.co/path'), /valid HTTPS Supabase URL/)
})
