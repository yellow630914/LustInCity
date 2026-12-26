// 生圖時預處理的 AI 的思考過程與原始回覆：每張圖記下來，失敗的也看得到。假的 AI、假的生圖服務。
import { test, expect, startGame, sendTurn, saveAndReload, shot } from './fixtures'
import type { Page } from '@playwright/test'

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkqPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
const REPLY = JSON.stringify({ images: [{ after: 1, rating: 'general', scene: '1girl, window', characters: [] }] })
const THOUGHT = '她靠著窗，先決定鏡頭：半身，正面。'

async function setup(page: Page, thought: string, state: { fail: boolean }) {
  await page.addInitScript(() => {
    window.__LIC_E2E__ = { replies: { intent: ['{"commands":[]}'], narration: ['她靠著窗，看著外面的雨。'], extraction: ['{}'] } }
    if (localStorage.getItem('lustincity.image')) return
    const cfg = { apiKey: 'sk-fake', model: 'm', baseURL: 'https://openrouter.ai/api/v1' }
    localStorage.setItem('lustincity.settings', JSON.stringify({ sources: [{ name: '來源 1', provider: 'openai_compatible', configs: { openai_compatible: cfg } }], routes: { tags: 0 } }))
    localStorage.setItem('lustincity.image', JSON.stringify({ service: 'openai', preprocess: { openai: 'danbooru' }, configs: { openai: { baseURL: 'http://127.0.0.1:9/v1', apiKey: 'fake', model: 'm', width: 1024, height: 1024, negative: '' } } }))
  })
  await page.route(/^https:\/\/openrouter\.ai\//, async (r) => {
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: CORS })
    const chunk = (delta: object, end: string | null) => `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [{ index: 0, delta, finish_reason: end }] })}\n\n`
    await r.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/event-stream' }, body: (thought ? chunk({ reasoning: thought }, null) : '') + chunk({ content: REPLY }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n' })
  })
  await page.route('**/images/generations', (r) => (state.fail ? r.fulfill({ status: 400, json: { error: { message: '這張畫不出來' } }, headers: CORS }) : r.fulfill({ json: { data: [{ b64_json: PNG }] }, headers: CORS })))
}
const entry = (page: Page) => page.locator('article.entry').last()

test('思考過程與原始回覆跟著圖存起來；失敗的也看得到', async ({ page }) => {
  const state = { fail: true }
  await setup(page, THOUGHT, state)
  await startGame(page)
  await sendTurn(page, '看雨')
  await entry(page).getByRole('button', { name: '插圖', exact: true }).click()
  await expect(entry(page)).toContainText('這張畫不出來')
  await entry(page).getByTestId('image-trace').click()
  const dlg = page.locator('dialog')
  await expect(dlg.getByTestId('image-thinking')).toContainText(THOUGHT)
  await expect(dlg.getByTestId('image-reply')).toContainText('"scene":"1girl, window"')
  await shot(page, `image-trace-fail-${test.info().project.name}`)
  await dlg.getByRole('button', { name: '關閉' }).click()

  state.fail = false
  await entry(page).getByRole('button', { name: '插圖', exact: true }).click()
  await expect(entry(page).getByAltText('插圖')).toBeVisible()
  await saveAndReload(page)
  await entry(page).getByAltText('插圖').click()
  await dlg.getByTestId('image-thinking').locator('summary').click()
  await expect(dlg.getByTestId('image-thinking')).toContainText(THOUGHT)
  await expect(dlg.getByTestId('image-prompt')).toContainText('1girl, window')
  await shot(page, `image-trace-${test.info().project.name}`)
})

test('模型沒有回傳思考過程：照實寫，並說怎麼打開', async ({ page }) => {
  await setup(page, '', { fail: false })
  await startGame(page)
  await sendTurn(page, '看雨')
  await entry(page).getByRole('button', { name: '插圖', exact: true }).click()
  await entry(page).getByAltText('插圖').click()
  await expect(page.locator('dialog').getByTestId('image-no-thinking')).toBeVisible()
  await expect(page.locator('dialog').getByTestId('image-thinking')).toHaveCount(0)
})
