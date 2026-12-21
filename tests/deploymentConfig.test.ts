import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  assertPreviewEnvironment,
  assertProductionEnvironmentSeparation,
  assertProductionR2Bucket,
  assertDeploymentArtifact,
  deploymentBranch,
  environmentR2Bucket,
  validateProductionBuildEnvironment,
  verifyBundleContainsSettings,
} from '../scripts/deploymentConfig.ts'

const wranglerConfig = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8')

test('local and Preview explicitly use the development R2 bucket while Production has none', () => {
  assert.match(wranglerConfig, /bucket_name = "ashraful-vault-dev"/)
  assert.equal(environmentR2Bucket(wranglerConfig, 'preview'), 'ashraful-vault-dev')
  assert.equal(environmentR2Bucket(wranglerConfig, 'production'), null)
  assert.throws(() => assertProductionR2Bucket(wranglerConfig), /explicit production R2 bucket/)
})

test('Production rejects the development bucket even if explicitly configured', () => {
  const unsafeConfig = '[[env.production.r2_buckets]]\nbinding = "VAULT_BUCKET"\nbucket_name = "ashraful-vault-dev"\n'
  assert.throws(() => assertProductionR2Bucket(unsafeConfig), /non-development bucket/)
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

test('Production builds require explicit environment configuration and matching Supabase projects', () => {
  const productionConfig = '[[env.production.r2_buckets]]\nbinding = "VAULT_BUCKET"\nbucket_name = "vault-prod"\n'
  const env = {
    VITE_VAULT_ENV: 'production',
    VAULT_PRODUCTION_READY: 'true',
    VITE_SUPABASE_URL: 'https://production.supabase.co',
    VITE_DEVELOPMENT_SUPABASE_URL: 'https://development.supabase.co',
    VITE_SUPABASE_PUBLISHABLE_KEY: 'production-publishable-key',
  }

  assert.doesNotThrow(() => validateProductionBuildEnvironment(env, productionConfig))
  assert.throws(
    () => validateProductionBuildEnvironment({ ...env, VAULT_PRODUCTION_READY: undefined }, productionConfig),
    /not been explicitly marked ready/,
  )
  assert.throws(
    () => validateProductionBuildEnvironment({ ...env, VITE_SUPABASE_URL: 'https://development.supabase.co' }, productionConfig),
    /frontend Supabase URL points to the development project/,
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
