import { configDefaults, defineConfig } from 'vitest/config'

// tests/pending/ 是工單的驗收測試（還沒做完，會失敗）：主套件不跑；
// 單跑一張時在指令列寫出路徑，例：npx vitest run tests/pending/M3-body.test.ts
const pendingRequested = process.argv.some((a) => a.replace(/\\/g, '/').includes('tests/pending'))

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    exclude: [...configDefaults.exclude, ...(pendingRequested ? [] : ['tests/pending/**'])],
  },
})
