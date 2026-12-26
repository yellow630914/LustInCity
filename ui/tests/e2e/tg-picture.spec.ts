// 改名與稱呼；生圖送出的提示詞帶稱呼與穿著；相簿出圖照拍的當下。假的 AI、假的生圖服務。
import type { Page } from '@playwright/test'
import { test, expect, startGame, openApp, devicePage, closePanel, shot, openHero } from './fixtures'

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkqPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const SHOT = '{"text":"靠在窗邊回頭笑","pic":"window","level":2,"camera":4,"why":"光很好"}'
const dlg = (page: Page) => page.locator('dialog')
const d = (page: Page) => devicePage(page)

/** 生圖服務：固定回一張小圖，記下送出的提示詞 */
async function start(page: Page) {
  const prompts: string[] = []
  await page.addInitScript(() => localStorage.setItem('lustincity.image', JSON.stringify({ service: 'openai', configs: { openai: { baseURL: 'http://127.0.0.1:9/v1', apiKey: 'fake', model: 'm', width: 1024, height: 1024, negative: '' } } })))
  await page.route('**/images/generations', (r) => {
    prompts.push(r.request().postDataJSON().prompt)
    return r.fulfill({ json: { data: [{ b64_json: PNG }] }, headers: { 'access-control-allow-origin': '*' } })
  })
  await page.addInitScript((crowd) => {
    window.__LIC_E2E__ = { replies: { intent: ['{"commands":[]}'], narration: ['（正文）'], extraction: ['{}'], crowd: [crowd] }, fixtures: false, seed: 3 }
  }, SHOT)
  await startGame(page)
  return prompts
}

const openHeroTab = (page: Page, name: string) => dlg(page).getByTestId('hero-tabs-tab').filter({ hasText: name }).click()

async function editPc(page: Page, fill: Record<string, string>) {
  await openHero(page, 'body')
  await dlg(page).getByTestId('edit-toggle').first().click()
  const form = dlg(page).getByTestId('pc-form')
  for (const [label, value] of Object.entries(fill)) await form.getByLabel(label, { exact: true }).fill(value)
  await form.getByRole('button', { name: '儲存' }).click()
  await expect(form.getByTestId('pc-error')).toHaveCount(0)
}

test('改名與稱呼立刻生效；形象圖帶稱呼與穿著，填了畫圖時的外表就蓋掉稱呼', async ({ page }) => {
  const proj = test.info().project.name
  const prompts = await start(page)
  await editPc(page, { 名字: '阿哲', 稱呼: '他' })
  await expect(dlg(page).locator('h3')).toContainText('阿哲')
  await expect(dlg(page).getByTestId('hero')).toContainText('· 他')
  await shot(page, `tg-edit-${proj}`)
  await dlg(page).getByTestId('edit-toggle').first().click()
  // 形象圖在「穿著」那一頁
  await openHeroTab(page, '穿著')
  await dlg(page).getByRole('button', { name: '生成' }).click()
  await expect.poll(() => prompts.length).toBe(1)
  expect(prompts[0]).toContain('稱呼：他')
  expect(prompts[0]).toContain('Outfit: ')
  await closePanel(page)

  await editPc(page, { '畫圖時的外表（可不寫）': '穿女裝的年輕人' })
  await dlg(page).getByTestId('edit-toggle').first().click()
  await openHeroTab(page, '穿著')
  await dlg(page).getByRole('button', { name: '重畫' }).click()
  await expect.poll(() => prompts.length).toBe(2)
  expect(prompts[1]).toContain('外表（畫圖以這句為準）：穿女裝的年輕人')
  expect(prompts[1]).not.toContain('稱呼：')
})

test('相簿出圖用拍的當下的樣子', async ({ page }) => {
  const prompts = await start(page)
  await editPc(page, { 頭髮: '銀色短髮' })
  await closePanel(page)
  await openApp(page, 'photos.album')
  await d(page).getByRole('button', { name: '拍一張', exact: true }).click()
  await d(page).getByTestId('app-form').locator('button[type="submit"]').click()
  await page.getByTestId('device-back').click()
  await d(page).getByTestId('card').first().click()
  await expect(d(page)).toContainText('靠在窗邊回頭笑')
  await closePanel(page)

  await editPc(page, { 頭髮: '紅色長捲髮' })
  await closePanel(page)
  await openApp(page, 'photos.album')
  await d(page).getByTestId('pic-draw').first().click()
  await expect.poll(() => prompts.length).toBe(1)
  expect(prompts[0]).toContain('銀色短髮')
  expect(prompts[0]).not.toContain('紅色長捲髮')
  expect(prompts[0]).toContain('穿著：')
})
