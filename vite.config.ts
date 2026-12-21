import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import tailwindcss from '@tailwindcss/vite'
import { validateProductionBuildEnvironment } from './scripts/deploymentConfig.ts'

export default defineConfig(({ mode }) => {
  const deploymentTarget = process.env.VAULT_DEPLOY_TARGET
  if (process.env.CF_PAGES === '1' && deploymentTarget !== 'preview' && deploymentTarget !== 'production') {
    throw new Error('Cloudflare Pages builds require an explicit Preview or Production target.')
  }
  if (deploymentTarget === 'production') {
    const environment = { ...loadEnv(mode, process.cwd(), ''), ...process.env }
    const wranglerConfig = readFileSync(resolve(process.cwd(), 'wrangler.toml'), 'utf8')
    validateProductionBuildEnvironment(environment, wranglerConfig)
  }

  return {
    plugins: [react(), tailwindcss()],
    server: {
      port: 5173,
    },
  }
})
