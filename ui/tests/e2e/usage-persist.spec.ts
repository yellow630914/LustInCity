// AI token 用量累計：重新整理後保留，讀檔不歸零（範圍：這個瀏覽器、自上次開新遊戲起）。
import { test, expect, startGame, sendTurn, statusPanel, quickSave, loadSave } from './fixtures'

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }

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

test('token 用量累計重新整理後還在，讀檔不歸零', async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('__cfg')) return
    sessionStorage.setItem('__cfg', '1')
    localStorage.setItem('lustincity.settings', JSON.stringify({
      sources: [{ name: '來源 1', provider: 'anthropic', configs: { anthropic: { apiKey: 'sk-ant-fake', model: 'claude-sonnet-5-5' } } }],
      routes: { narration: 0, intent: 0, extraction: 0, summarization: 0, tags: 0 }, fontSize: 17,
    }))
  })
  await page.route(/^https:\/\/api\.anthropic\.com\//, async (route) => {
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS })
    const system = (req.postDataJSON() as { system: { text: string }[] }).system.map((b) => b.text).join('')
    const text = system.includes('記錄員') || system.includes('意圖解析器') ? '{}' : '她抬起頭，看著你。'
    await route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/event-stream' }, body: sse(text) })
  })
  await startGame(page)
  await sendTurn(page, '我看著她。', 30_000)
  const usage = statusPanel(page).locator('p.usage')
  await expect(usage).toContainText('輸入')
  const before = await usage.textContent()
  await quickSave(page)
  await expect(page.getByText('已快速存檔')).toBeVisible() // 寫入 IndexedDB 完成才重新整理
  await page.reload()
  await loadSave(page)
  await expect(statusPanel(page).locator('p.usage')).toHaveText(before!)
})
