// Anthropic 請求 user 裡的快取斷點（ADR 0032；ADR 0034 起最多兩個：前段一個、最近正文一個）與檢視畫面的原始錯誤：
// 用真的 Anthropic 路徑（假金鑰），瀏覽器的請求在這裡攔下來，回罐頭的串流；不連外網、不花錢。
import { test, expect, startGame, sendTurn, shot } from './fixtures'
import type { Page } from '@playwright/test'

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
const RAW = 'overloaded_error: upstream exploded (request_id req_011RAWRAWRAW)'

interface Captured { system: string; content: unknown }

function sse(text: string): string {
  const ev = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
  return [
    ev('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 1 } } }),
    ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
    ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text } }),
    ev('content_block_stop', { index: 0 }),
    ev('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } }),
    ev('message_stop', {}),
  ].join('')
}

async function fakeAnthropic(page: Page, failExtraction: boolean): Promise<Captured[]> {
  const seen: Captured[] = []
  await page.addInitScript(() => {
    if (sessionStorage.getItem('__anthropic_cfg')) return
    sessionStorage.setItem('__anthropic_cfg', '1')
    localStorage.setItem('lustincity.settings', JSON.stringify({
      sources: [{ name: '來源 1', provider: 'anthropic', configs: { anthropic: { apiKey: 'sk-ant-fake', model: 'claude-sonnet-5-5' } } }],
      routes: { narration: 0, intent: 0, extraction: 0, summarization: 0, tags: 0 }, fontSize: 17,
    }))
  })
  await page.route(/^https:\/\/api\.anthropic\.com\//, async (route) => {
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS })
    const body = req.postDataJSON() as { system: { text: string }[]; messages: { content: unknown }[] }
    const system = body.system.map((b) => b.text).join('')
    seen.push({ system, content: body.messages[0]!.content })
    if (failExtraction && system.includes('記錄員')) {
      return route.fulfill({ status: 529, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: RAW } }) })
    }
    const text = system.includes('記錄員') || system.includes('意圖解析器') ? '{}' : '她抬起頭，看著你。'
    await route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/event-stream' }, body: sse(text) })
  })
  return seen
}

test('Anthropic 的 user 是帶 cache_control 的區塊陣列，接起來等於原本的 user', async ({ page }) => {
  const seen = await fakeAnthropic(page, false)
  await startGame(page)
  await sendTurn(page, '我看著她。', 30_000)
  await sendTurn(page, '我問她叫什麼名字。', 30_000)
  const blocked = seen.filter((s) => Array.isArray(s.content))
  expect(blocked.length, '至少有一個請求把 user 切成區塊').toBeGreaterThan(0)
  for (const s of blocked) {
    const blocks = s.content as { type: string; text: string; cache_control?: { type: string } }[]
    expect(blocks.every((b) => b.type === 'text' && b.text.trim())).toBe(true)
    // ADR 0034：user 最多兩個斷點（固定的說明／前情摘要、最近正文），加上 system 的一個，不超過 Anthropic 的 4 個
    const marks = blocks.filter((b) => b.cache_control)
    expect(marks.length).toBeGreaterThanOrEqual(1)
    expect(marks.length).toBeLessThanOrEqual(2)
    for (const b of marks) expect(b.cache_control).toEqual({ type: 'ephemeral' })
  }
  // ADR 0034：意圖解析與萃取把固定的說明放在 user 開頭、標斷點（可用指令、要記錄的各段）
  const firstText = (s: Captured) => (s.content as { text: string }[])[0]!.text
  expect(blocked.some((s) => s.system.includes('意圖解析器') && firstText(s).startsWith('【可用指令】'))).toBe(true)
  expect(blocked.some((s) => s.system.includes('記錄員') && firstText(s).startsWith('【要記錄：'))).toBe(true)
  // 接起來等於引擎原本的 user（檢視畫面顯示的就是引擎送出的 user）
  await page.getByRole('button', { name: '檢視', exact: true }).click()
  const dlg = page.locator('dialog')
  await dlg.locator('nav.tabs button', { hasText: '敘事正文' }).click()
  const user = await dlg.locator('pre.text').nth(1).textContent()
  // ADR 0034 起意圖解析與萃取也切區塊：取最後一個正文請求
  const narration = blocked.filter((s) => !s.system.includes('記錄員') && !s.system.includes('意圖解析器'))
  const last = narration[narration.length - 1]!.content as { text: string }[]
  expect(last.map((b) => b.text).join('')).toBe(user)
  // 沒有 userBlocks 的請求（第一輪的正文：還沒有最近正文與章節）照舊送一段文字
  expect(seen.some((s) => typeof s.content === 'string')).toBe(true)
})

test('檢視畫面看得到每輪的原始錯誤，一般畫面只有簡短警告', async ({ page }) => {
  await fakeAnthropic(page, true)
  await startGame(page)
  await sendTurn(page, '我看著她。', 30_000)
  await expect(page.locator('main')).not.toContainText('req_011RAWRAWRAW')
  await expect(page.locator('body')).not.toContainText('upstream exploded')
  await page.getByRole('button', { name: '檢視', exact: true }).click()
  const dlg = page.locator('dialog')
  const raw = dlg.getByTestId('raw-errors')
  await expect(raw).toContainText('萃取')
  await expect(raw).toContainText('upstream exploded')
  await expect(raw).toContainText('req_011RAWRAWRAW')
  await shot(page, 'inspect-raw-errors')
  await dlg.getByRole('button', { name: '關閉' }).click()
})
