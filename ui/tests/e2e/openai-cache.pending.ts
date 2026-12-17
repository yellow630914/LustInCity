// 工單 dev/work/M2-cache-ui.md 的驗收測試（ADR 0034）：OpenAI 相容路徑（OpenRouter 上的 Claude、Gemini）的 user 快取斷點。
// 接好線之後改名成 openai-cache.spec.ts（Playwright 只跑 *.spec.ts；在那之前這個檔不會跑）。
// 瀏覽器的請求在這裡攔下來，回罐頭的串流；不連外網、不花錢。
import { test, expect, startGame, sendTurn } from './fixtures'
import type { Page } from '@playwright/test'

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
const BASE = 'https://openrouter.ai/api/v1'

type Part = { type: string; text: string; cache_control?: { type: string; ttl?: string } }
interface Captured { system: string; user: string | Part[] }

/** OpenAI 格式的串流（chat.completion.chunk） */
function sse(text: string): string {
  const chunk = (delta: object, finish: string | null) =>
    `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
  return chunk({ role: 'assistant', content: text }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n'
}

const textOf = (c: string | Part[]) => (typeof c === 'string' ? c : c.map((p) => p.text).join(''))
const isIntent = (s: Captured) => s.system.includes('意圖解析器')
const isExtraction = (s: Captured) => s.system.includes('記錄員')

async function fakeOpenRouter(page: Page, model: string, cacheMark?: 'auto' | 'on' | 'off'): Promise<Captured[]> {
  const seen: Captured[] = []
  await page.addInitScript(
    ([model, cacheMark, base]) => {
      if (sessionStorage.getItem('__openrouter_cfg')) return
      sessionStorage.setItem('__openrouter_cfg', '1')
      const cfg = { apiKey: 'sk-or-fake', model, baseURL: base, ...(cacheMark ? { cacheMark } : {}) }
      localStorage.setItem('lustincity.settings', JSON.stringify({
        sources: [{ name: '來源 1', provider: 'openai_compatible', configs: { openai_compatible: cfg } }],
        routes: { narration: 0, intent: 0, extraction: 0, summarization: 0, tags: 0 }, fontSize: 17,
      }))
    },
    [model, cacheMark ?? '', BASE] as const,
  )
  await page.route(/^https:\/\/openrouter\.ai\/api\/v1\//, async (route) => {
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS })
    const body = req.postDataJSON() as { messages: { role: string; content: string | Part[] }[] }
    const system = textOf(body.messages.find((m) => m.role === 'system')!.content)
    const user = body.messages.find((m) => m.role === 'user')!.content
    const c: Captured = { system, user }
    seen.push(c)
    const text = isIntent(c) || isExtraction(c) ? '{}' : '她抬起頭，看著你。'
    await route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/event-stream' }, body: sse(text) })
  })
  return seen
}

test('OpenRouter 上的 Claude：user 是 text 區塊陣列，斷點 1–2 個，接起來等於引擎的 user', async ({ page }) => {
  const seen = await fakeOpenRouter(page, 'anthropic/claude-sonnet-5-5')
  await startGame(page)
  await sendTurn(page, '我看著她。', 30_000)
  await sendTurn(page, '我問她叫什麼名字。', 30_000)
  const blocked = seen.filter((s) => Array.isArray(s.user))
  expect(blocked.length, '至少有一個請求把 user 切成區塊').toBeGreaterThan(0)
  for (const s of blocked) {
    const parts = s.user as Part[]
    expect(parts.every((p) => p.type === 'text' && p.text.trim())).toBe(true)
    const marks = parts.filter((p) => p.cache_control)
    expect(marks.length).toBeGreaterThanOrEqual(1)
    expect(marks.length).toBeLessThanOrEqual(2)
    for (const p of marks) expect(p.cache_control).toEqual({ type: 'ephemeral' })
  }
  // 意圖解析與萃取：固定的說明在第一塊、標斷點
  expect(blocked.some((s) => isIntent(s) && (s.user as Part[])[0]!.text.startsWith('【可用指令】') && !!(s.user as Part[])[0]!.cache_control)).toBe(true)
  expect(blocked.some((s) => isExtraction(s) && (s.user as Part[])[0]!.text.startsWith('【要記錄：') && !!(s.user as Part[])[0]!.cache_control)).toBe(true)
  // 第二輪的正文：最近正文（第一輪）的結尾有斷點；接起來等於檢視畫面的 user
  const narration = blocked.filter((s) => !isIntent(s) && !isExtraction(s))
  const last = narration[narration.length - 1]!.user as Part[]
  expect(last.some((p) => p.cache_control && p.text.includes('她抬起頭，看著你。'))).toBe(true)
  await page.getByRole('button', { name: '檢視', exact: true }).click()
  const dlg = page.locator('dialog')
  await dlg.locator('nav.tabs button', { hasText: '敘事正文' }).click()
  const user = await dlg.locator('pre.text').nth(1).textContent()
  expect(textOf(last)).toBe(user)
  // 第一輪的正文（還沒有最近正文與章節）沒有 userBlocks：照舊送字串
  expect(seen.some((s) => typeof s.user === 'string')).toBe(true)
})

test('OpenRouter 上的 Gemini：只認最後一個斷點，user 只標一個', async ({ page }) => {
  const seen = await fakeOpenRouter(page, 'google/gemini-3-flash-preview')
  await startGame(page)
  await sendTurn(page, '我看著她。', 30_000)
  await sendTurn(page, '我問她叫什麼名字。', 30_000)
  const blocked = seen.filter((s) => Array.isArray(s.user))
  expect(blocked.length).toBeGreaterThan(0)
  for (const s of blocked) expect((s.user as Part[]).filter((p) => p.cache_control).length).toBe(1)
})

test('快取標記設成「不標記」：user 照舊是字串', async ({ page }) => {
  const seen = await fakeOpenRouter(page, 'anthropic/claude-sonnet-5-5', 'off')
  await startGame(page)
  await sendTurn(page, '我看著她。', 30_000)
  await sendTurn(page, '我問她叫什麼名字。', 30_000)
  expect(seen.length).toBeGreaterThan(0)
  for (const s of seen) expect(typeof s.user).toBe('string')
})
