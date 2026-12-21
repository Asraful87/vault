import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { assertDeploymentArtifact, deploymentBranch } from './deploymentConfig.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const target = process.argv[2]
if (target !== 'preview' && target !== 'production') {
  throw new Error('Deployment target must be preview or production.')
}

const marker = join(root, '.vault-deployment-target')
if (!existsSync(marker)) throw new Error('Deployment blocked: build the requested target first.')
assertDeploymentArtifact(readFileSync(marker, 'utf8').trim(), target)

const wranglerScript = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js')
const result = spawnSync(process.execPath, [
  wranglerScript,
  'pages',
  'deploy',
  'dist',
  '--project-name=vault',
  `--branch=${deploymentBranch(target)}`,
], {
  cwd: root,
  stdio: 'inherit',
})

if (result.error) throw result.error
if (result.status !== 0) process.exit(result.status ?? 1)
