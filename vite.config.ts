import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import tailwindcss from '@tailwindcss/vite'
import {
  assertBuildTargetAllowed,
  renderSecurityHeaders,
  validateCloudflarePreviewBuildEnvironment,
  validateProductionBuildEnvironment,
} from './scripts/deploymentConfig.ts'

function securityHeadersPlugin(environment: Record<string, string | undefined>): Plugin {
  return {
    name: 'vault-security-headers',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: '_headers',
        source: renderSecurityHeaders(environment.VITE_SUPABASE_URL),
      })
    },
  }
}

export default defineConfig(({ command, mode }) => {
  const deploymentTarget = process.env.VAULT_DEPLOY_TARGET
  const isCloudflareBuild = process.env.CF_PAGES === '1'
  const isBuild = command === 'build'
  const environment = isBuild
    ? (isCloudflareBuild ? { ...process.env } : { ...loadEnv(mode, process.cwd(), ''), ...process.env })
    : {}
  if (isCloudflareBuild) {
    if (deploymentTarget !== 'production' && deploymentTarget !== 'preview') {
      throw new Error('Cloudflare Pages builds require the branch-selected production or preview target.')
    }
    assertBuildTargetAllowed(deploymentTarget, process.env)
  }
  if (isBuild && deploymentTarget === 'production') {
    const wranglerConfig = readFileSync(resolve(process.cwd(), 'wrangler.toml'), 'utf8')
    validateProductionBuildEnvironment(environment, wranglerConfig)
  } else if (isBuild && isCloudflareBuild && deploymentTarget === 'preview') {
    const wranglerConfig = readFileSync(resolve(process.cwd(), 'wrangler.toml'), 'utf8')
    validateCloudflarePreviewBuildEnvironment(environment, wranglerConfig)
  }

  return {
    plugins: [
      react(),
      tailwindcss(),
      ...(isBuild ? [securityHeadersPlugin(environment)] : []),
    ],
    ...(isCloudflareBuild ? { envDir: false as const } : {}),
    server: {
      port: 5173,
    },
  }
})
