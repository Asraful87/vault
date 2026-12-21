import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import tailwindcss from '@tailwindcss/vite'
import { validateProductionBuildEnvironment } from './scripts/deploymentConfig.ts'

export default defineConfig(({ mode }) => {
  const isProductionBuild = process.env.VAULT_DEPLOY_TARGET === 'production'
    || (process.env.CF_PAGES === '1' && process.env.CF_PAGES_BRANCH === 'main')
  if (isProductionBuild) {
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
