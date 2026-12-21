import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  assertProductionEnvironmentSeparation,
  assertProductionR2Bucket,
  assertPreviewEnvironment,
  parseEnvContent,
  validateProductionBuildEnvironment,
  verifyBundleContainsSettings,
} from './deploymentConfig.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const target = process.argv[2]
const markerFile = join(root, '.vault-deployment-target')
rmSync(markerFile, { force: true })
const envFile = target === 'local'
  ? '.env.local'
  : target === 'preview'
    ? '.env.preview.local'
    : '.env.production.local'
if (!['local', 'preview', 'production'].includes(target)) {
  throw new Error('Build target must be local, preview, or production.')
}
if (!existsSync(join(root, envFile))) {
  throw new Error(`Build blocked: required ignored environment file ${envFile} is missing.`)
}

const selectedValues = parseEnvContent(readFileSync(join(root, envFile), 'utf8'))
const environment = { ...process.env, ...selectedValues }
const wranglerConfig = readFileSync(join(root, 'wrangler.toml'), 'utf8')
const mode = target === 'local' ? 'development' : target
environment.VAULT_DEPLOY_TARGET = target
environment.VITE_VAULT_ENV = target

if (target !== 'production') {
  const required = ['VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY']
  const missing = required.filter((key) => !environment[key]?.trim())
  if (missing.length) throw new Error(`${target} build blocked: missing ${missing.join(', ')} in ${envFile}.`)
  if (target === 'preview') {
    const developmentRuntimeFile = join(root, '.dev.vars')
    if (!existsSync(developmentRuntimeFile)) {
      throw new Error('Preview build blocked: .dev.vars is required to verify the development project.')
    }
    const developmentRuntime = parseEnvContent(readFileSync(developmentRuntimeFile, 'utf8'))
    assertPreviewEnvironment(selectedValues, developmentRuntime)
  }
} else {
  const development = existsSync(join(root, '.env.local'))
    ? parseEnvContent(readFileSync(join(root, '.env.local'), 'utf8'))
    : {}
  if (development.VITE_SUPABASE_URL) {
    environment.VITE_DEVELOPMENT_SUPABASE_URL = development.VITE_SUPABASE_URL
  }
  if (development.VITE_SUPABASE_PUBLISHABLE_KEY) {
    environment.VITE_DEVELOPMENT_SUPABASE_PUBLISHABLE_KEY = development.VITE_SUPABASE_PUBLISHABLE_KEY
  }
  assertProductionEnvironmentSeparation(selectedValues, development)
  const productionBucket = assertProductionR2Bucket(wranglerConfig)
  validateProductionBuildEnvironment(environment, wranglerConfig)
  assertCloudResourceExists('r2', ['bucket', 'list'], productionBucket)
  assertProductionSecretsExist()
}

function runWrangler(args, label) {
  const wranglerScript = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js')
  const result = spawnSync(process.execPath, [wranglerScript, ...args], {
    cwd: root,
    encoding: 'utf8',
  })
  if (result.error || result.status !== 0) {
    throw new Error(`Production build blocked: could not verify ${label} with Wrangler.`)
  }
  return result.stdout ?? ''
}

function assertCloudResourceExists(...args) {
  const resourceName = args[2]
  const output = runWrangler([args[0], ...args[1]], `${args[0]} resource`)
  if (!output.includes(resourceName)) {
    throw new Error(`Production build blocked: configured R2 bucket "${resourceName}" is not available in this Cloudflare account.`)
  }
}

function assertProductionSecretsExist() {
  const output = runWrangler(['pages', 'secret', 'list', '--project-name=vault'], 'Production secrets')
  const required = ['SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'VAULT_OWNER_ID']
  const missing = required.filter((name) => !output.includes(name))
  if (missing.length) {
    throw new Error(`Production build blocked: configure Production Pages Secrets: ${missing.join(', ')}.`)
  }
}

for (const [script, args] of [
  [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), ['-b']],
  [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), ['build', '--mode', mode, '--outDir', 'dist']],
]) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    env: environment,
    stdio: 'inherit',
  })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

if (target === 'preview') {
  const assetsDirectory = join(root, 'dist', 'assets')
  const bundles = readdirSync(assetsDirectory)
    .filter((file) => file.endsWith('.js'))
    .map((file) => readFileSync(join(assetsDirectory, file), 'utf8'))
  if (!verifyBundleContainsSettings(
    bundles,
    selectedValues.VITE_SUPABASE_URL,
    selectedValues.VITE_SUPABASE_PUBLISHABLE_KEY,
  )) {
    throw new Error('Preview build blocked: generated JavaScript does not contain both configured Supabase settings.')
  }
  console.log('Preview bundle configuration verified (values redacted).')
}

writeFileSync(markerFile, `${target}\n`, 'utf8')
