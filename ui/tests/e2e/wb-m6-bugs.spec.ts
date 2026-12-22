// M6 白箱找到的 bug 的重現（假 AI，不花錢）。修好之前標 test.fail（預期失敗）；修好後這個測試會「意外通過」而變紅，
// 那時拿掉 test.fail 轉成一般的回歸測試。
// M6-WB-01（已修，回歸測試）：dev/bugs/2026-12-21-M6-WB-01.md（意圖解析把地點 id 填進 buy／haggle 的 shop，引擎不認得）
// M6-WB-02（已修，回歸測試）：dev/bugs/2026-12-21-M6-WB-02.md（按鈕傳的第一則訊息，意圖解析的提示沒有「手機訊息」的說明，約定沒記進行事曆）
// 另附一個一般測試：意圖解析標 ask 的大額購買（≥ majorAmount ¥3,000）出確認卡（D9；白箱的真 AI 沒走到這條路，用假 AI 補驗）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import { test, expect, useScript, statusPanel, shot, startGame, sendTurn } from './fixtures'

const here = path.dirname(fileURLToPath(import.meta.url))
const dlg = (page: Page) => page.locator('dialog')

/** 玩家匯入的 base 世界包：內建 base 的開局，銀行卡改成 ¥40000；議價機率 1 */
function richWorld() {
  const base = JSON.parse(fs.readFileSync(path.join(here, '../../../engine/src/worlds/lustincity/data/base.json'), 'utf8'))
  const eco = base.start.modules.economy
  return {
    enabled: {},
    userPacks: [{
      format: base.format, version: base.version, kind: 'base', meta: base.meta, setting: base.setting, calendar: base.calendar, scanDepth: base.scanDepth,
      lore: [], locations: [], characters: [],
      start: { ...base.start, modules: { ...base.start.modules, economy: { ...eco, accounts: eco.accounts.map((a: any) => (a.id === 'bank' ? { ...a, balance: 40000 } : a)) } } },
      modules: { shop: { haggle: { chance: 1 } } },
    }],
  }
}

async function startAt(page: Page, place: string, hour: string, intent: string[]) {
  await page.addInitScript((saved) => {
    if (sessionStorage.getItem('__wb6_world')) return
    sessionStorage.setItem('__wb6_world', '1')
    localStorage.setItem('lustincity.worlds', JSON.stringify(saved))
  }, richWorld())
  await useScript(page, { intent, narration: ['（正文）'], extraction: ['{}'] }, 1, { fixtures: false })
  await page.goto('/')
  await page.locator('nav.menu button', { hasText: '新遊戲' }).click()
  await page.getByLabel('開局地點').selectOption(place)
  await page.getByLabel('幾點').fill(hour)
  const auto = page.getByLabel('開局後直接寫出第一段')
  if (await auto.isEnabled()) await auto.setChecked(false)
  await page.getByRole('button', { name: '開始' }).click()
  await expect(page.locator('footer.inputbar textarea')).toBeVisible()
}
async function send(page: Page, text: string) {
  await page.locator('footer.inputbar textarea').fill(text)
  await page.getByRole('button', { name: '送出' }).click()
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText(/這一輪失敗|已停止，這一輪沒有寫入/)).toHaveCount(0)
}
async function hereShopText(page: Page) {
  const t = statusPanel(page).getByTestId('status-tabs-tab').filter({ hasText: '購物' })
  await t.evaluate((el) => (el as HTMLElement).click())
  const open = statusPanel(page).getByTestId('status-panel-open').filter({ hasText: '這裡的店' })
  await open.first().evaluate((el) => (el as HTMLElement).click())
  await expect(dlg(page).getByTestId('panel-section').first()).toBeVisible()
  const text = ((await dlg(page).textContent()) ?? '').replace(/\s+/g, ' ')
  await dlg(page).getByRole('button', { name: '關閉' }).first().click()
  return text
}
const changes = async (page: Page) => (await page.locator('article.entry').last().getByTestId('change-line').allInnerTexts()).join('｜')

test.describe('M6-WB-01 意圖解析在 shop 參數填地點 id（已修：地點 id＝那裡唯一的店）', () => {
  test('精品店：haggle { shop: 地點 id } 照樣議價（85 折）', async ({ page }) => {
    await startAt(page, 'fsic_1f_boutique', '14', ['{"commands":[{"type":"haggle","params":{"shop":"fsic_1f_boutique"}}]}'])
    await send(page, '我是常客，這個包能不能便宜一點？')
    await shot(page, `wb-m6-01-haggle-${test.info().project.name}`)
    expect(await changes(page)).not.toContain('沒有發生')
    expect(await hereShopText(page)).toMatch(/7,?480/)
  })
  test('便利店：buy { shop: 地點 id } 照樣買（礦泉水 ×2）', async ({ page }) => {
    await startAt(page, 'fsic_b1_cvs', '14', ['{"commands":[{"type":"buy","params":{"shop":"fsic_b1_cvs","item":"礦泉水","quantity":2}}]}'])
    await send(page, '再買兩瓶水')
    const c = await changes(page)
    expect(c).not.toContain('沒有發生')
    expect(c).toContain('礦泉水')
  })
})

test.describe('大額購買（D9）', () => {
  test('精品店：意圖解析標 ask 的「買名牌手提包」（¥8,800 ≥ ¥3,000）出確認卡', async ({ page }) => {
    await startAt(page, 'fsic_1f_boutique', '14', ['{"commands":[{"type":"buy","params":{"item":"名牌手提包"},"ask":true}]}'])
    await send(page, '這個包好漂亮……要不要買呢')
    await shot(page, `wb-m6-major-ask-${test.info().project.name}`)
    await expect(page.getByTestId('confirm-card')).toHaveCount(1, { timeout: 3_000 })
  })
})

// ---- M6-WB-02 ----
const CHAT_NOTE = '訊息裡約好的事記進行事曆'
const intentUsers = (page: Page) => page.evaluate(() => window.__LIC_E2E__!.calls!.filter((c) => c.task === 'intent').map((c) => c.user))
async function sendByButton(page: Page, text: string) {
  const tab = statusPanel(page).getByTestId('status-tabs-tab').filter({ hasText: '手機' })
  await tab.evaluate((el) => (el as HTMLElement).click())
  const grid = statusPanel(page).getByTestId('app-grid')
  await grid.getByTestId('app-icon').filter({ hasText: '訊息' }).evaluate((el) => (el as HTMLElement).click())
  const sec = grid.locator('[data-testid="panel-section"]', { hasText: '周以寧' })
  await sec.locator('summary, h4, .phead').first().evaluate((el) => (el as HTMLElement).click())
  await sec.getByTestId('panel-button').filter({ hasText: '傳訊息' }).evaluate((el) => (el as HTMLElement).click())
  const b = page.getByRole('button', { name: '狀態欄', exact: true })
  if (await b.isVisible()) await b.click()
  await sec.getByTestId('panel-ask').locator('input').fill(text)
  await sec.getByTestId('panel-ask').locator('input').press('Enter')
  const c = page.getByRole('button', { name: '收起側欄' })
  if (await c.isVisible()) await c.click()
  await page.getByRole('button', { name: '送出' }).click()
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 30_000 })
}

// 修法（框架，pipeline/intent.ts 的 STAGED_WORDS_NOTE）：介面指令帶了玩家的話時，「已經排好、不要再產生指令」的說明多一句
// 「話裡提到的約定、轉帳等照常產生指令」。手機模組自己的說明另由 engine 的 M6-phone 測試管
const WORDS_NOTE = '話裡提到的約定、轉帳等照常產生指令'
test.describe('M6-WB-02 按鈕傳的第一則訊息的意圖說明（已修，回歸測試）', () => {
  test('從訊息 App 傳的第一則：意圖解析的提示有那則訊息，「已經排好」的說明多「話裡提到的約定、轉帳等照常產生指令」', async ({ page }) => {
    await useScript(page, { intent: ['{"commands":[]}'], narration: ['周以寧：好啊'], extraction: ['{}'] }, 1, { fixtures: false })
    await startGame(page)
    await sendByButton(page, '週六晚上一起去商圈吃火鍋？')
    const users = await intentUsers(page)
    expect(users.at(-1)).toContain('週六晚上一起去商圈吃火鍋？')
    expect(users.at(-1)).toContain(WORDS_NOTE)
  })
})

test('對照：聊天中打的第二則，意圖解析的提示有「訊息裡約好的事記進行事曆」', async ({ page }) => {
  await useScript(page, { intent: ['{"commands":[]}'], narration: ['周以寧：好啊'], extraction: ['{}'] }, 1, { fixtures: false })
  await startGame(page)
  await sendByButton(page, '週六晚上一起去商圈吃火鍋？')
  await sendTurn(page, '那我七點在商圈等你')
  const users = await intentUsers(page)
  expect(users.at(-1)).toContain('七點在商圈等你')
  expect(users.at(-1)).toContain(CHAT_NOTE)
})

// 白箱的真 AI 卡在 M6-WB-01，議價成功之後的路用假 AI 補驗（shop 省略：這裡唯一的店）
test('議價成功（不寫 shop）→ 面板 ¥7,480 → 按「買」照折扣扣錢', async ({ page }) => {
  await startAt(page, 'fsic_1f_boutique', '14', ['{"commands":[{"type":"haggle","params":{}}]}'])
  await send(page, '我是常客，這個包能不能便宜一點？')
  expect(await changes(page)).toContain('85 折')
  expect(await hereShopText(page)).toMatch(/名牌手提包.{0,6}7,?480/)
  const t = statusPanel(page).getByTestId('status-tabs-tab').filter({ hasText: '購物' })
  await t.evaluate((el) => (el as HTMLElement).click())
  await statusPanel(page).getByTestId('status-panel-open').filter({ hasText: '這裡的店' }).first().evaluate((el) => (el as HTMLElement).click())
  await dlg(page).getByTestId('panel-row').filter({ hasText: '名牌手提包' }).getByTestId('panel-button').filter({ hasText: '買' }).click()
  await dlg(page).getByRole('button', { name: '關閉' }).first().click()
  await page.getByRole('button', { name: '送出' }).click()
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('confirm-card')).toHaveCount(0)
  expect(await changes(page)).toMatch(/花了 ¥7,480/)
})
