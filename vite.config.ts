import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  base: './',
  plugins: [vue(), {
    name: 'include-project-license',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'LICENSE.txt',
        source: readFileSync(new URL('./LICENSE', import.meta.url)),
      })
    },
  }],
  build: { target: 'chrome105' },
  server: { watch: { ignored: ['**/.obit/**', '**/release/**', '**/android/**', '**/test-results/**', '**/playwright-report/**'] } },
})
