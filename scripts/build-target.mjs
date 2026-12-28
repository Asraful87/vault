import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  assertBuildTargetAllowed,
  assertProductionEnvironmentSeparation,
  assertProductionR2Bucket,
  assertPreviewEnvironment,
  isCloudflarePagesBuild,
  parseEnvContent,
  resolveDefaultBuildTarget,
  validateCloudflarePreviewBuildEnvironment,
  validateProductionBuildEnvironment,
  verifyBundleContainsSettings,
} from './deploymentConfig.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const requestedTarget = process.argv[2] ?? 'auto'
const isCloudflareBuild = isCloudflarePagesBuild(process.env)
const target = requestedTarget === 'auto'
  ? resolveDefaultBuildTarget(process.env)
  : requestedTarget
const markerFile = join(root, '.vault-deployment-target')
rmSync(markerFile, { force: true })
if (!['local', 'preview', 'production'].includes(target)) {
  throw new Error('Build target must be local, preview, or production.')
}
assertBuildTargetAllowed(target, process.env)
const envFile = target === 'local'
  ? '.env.local'
  : target === 'preview'
    ? '.env.preview.local'
    : '.env.production.local'
const selectedValues = isCloudflareBuild
  ? Object.fromEntries(
      Object.entries(process.env).filter((entry) => typeof entry[1] === 'string'),
    )
  : (existsSync(join(root, envFile))
      ? parseEnvContent(readFileSync(join(root, envFile), 'utf8'))
      : (() => {
          throw new Error(`Build blocked: required ignored environment file ${envFile} is missing.`)
        })())
const environment = { ...process.env, ...selectedValues }
const wranglerConfig = readFileSync(join(root, 'wrangler.toml'), 'utf8')
const mode = target === 'local' ? 'development' : target
environment.VAULT_DEPLOY_TARGET = target
if (!isCloudflareBuild) environment.VITE_VAULT_ENV = target

if (target !== 'production') {
  if (isCloudflareBuild) {
    if (target === 'preview') validateCloudflarePreviewBuildEnvironment(environment, wranglerConfig)
  } else {
    const required = ['VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY']
    if (target === 'preview') required.push('VITE_OWNER_EMAIL')
    const missing = required.filter((key) => !selectedValues[key]?.trim())
    if (missing.length) throw new Error(`${target} build blocked: missing ${missing.join(', ')} in ${envFile}.`)
    if (target === 'preview') {
      const developmentRuntimeFile = join(root, '.dev.vars')
      if (!existsSync(developmentRuntimeFile)) {
        throw new Error('Preview build blocked: .dev.vars is required to verify the development project.')
      }
      const developmentRuntime = parseEnvContent(readFileSync(developmentRuntimeFile, 'utf8'))
      assertPreviewEnvironment(selectedValues, developmentRuntime)
    }
  }
} else {
  const development = !isCloudflareBuild && existsSync(join(root, '.env.local'))
    ? parseEnvContent(readFileSync(join(root, '.env.local'), 'utf8'))
    : {}
  if (!isCloudflareBuild) {
    if (development.VITE_SUPABASE_URL) {
      environment.VITE_DEVELOPMENT_SUPABASE_URL = development.VITE_SUPABASE_URL
    }
    if (development.VITE_SUPABASE_PUBLISHABLE_KEY) {
      environment.VITE_DEVELOPMENT_SUPABASE_PUBLISHABLE_KEY = development.VITE_SUPABASE_PUBLISHABLE_KEY
    }
  }
  assertProductionEnvironmentSeparation(selectedValues, development)
  const productionBucket = assertProductionR2Bucket(wranglerConfig)
  validateProductionBuildEnvironment(isCloudflareBuild ? environment : selectedValues, wranglerConfig)
  if (!isCloudflareBuild) {
    assertCloudResourceExists('r2', ['bucket', 'list'], productionBucket)
    assertProductionSecretsExist()
  }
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
