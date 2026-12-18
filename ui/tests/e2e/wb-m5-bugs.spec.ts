// M5 白箱找到的 bug 的重現（假 AI，不花錢）。修好之前標 test.fail（預期失敗）；修好後這個測試會「意外通過」而變紅，
// 那時拿掉 test.fail 轉成一般的回歸測試。
// M5-WB-01：dev/bugs/2026-12-18-M5-WB-01.md
// M5-WB-02：dev/bugs/2026-12-18-M5-WB-02.md
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import { test, expect, useScript, statusPanel, shot, actionBar, sendTurn, scriptCalls } from './fixtures'

const here = path.dirname(fileURLToPath(import.meta.url))
const dlg = (page: Page) => page.locator('dialog')

/** 玩家匯入的 base 世界包：內建 base 的開局，銀行卡改成 ¥40000（付得起 2307 的押金與預付） */
function richWorld() {
  const base = JSON.parse(fs.readFileSync(path.join(here, '../../../engine/src/worlds/lustincity/data/base.json'), 'utf8'))
  const eco = base.start.modules.economy
  return {
    enabled: {},
    userPacks: [{
      format: base.format, version: base.version, kind: 'base', meta: base.meta, setting: base.setting, calendar: base.calendar, scanDepth: base.scanDepth,
      lore: [], locations: [], characters: [],
      start: { ...base.start, modules: { ...base.start.modules, economy: { ...eco, accounts: eco.accounts.map((a: any) => (a.id === 'bank' ? { ...a, balance: 40000 } : a)) } } },
    }],
  }
}

async function openPanel(page: Page, tab: string, id: string) {
  const t = statusPanel(page).getByTestId('status-tabs-tab').filter({ hasText: tab })
  await t.evaluate((el) => (el as HTMLElement).click())
  const open = statusPanel(page).locator(`[data-testid="status-group"][data-id="${id}"] [data-testid="status-group-open"], [data-testid="status-panel-open"][data-id="${id}"]`)
  await open.first().evaluate((el) => (el as HTMLElement).click())
  await expect(dlg(page).getByTestId('panel-section').first()).toBeVisible()
}
const done = async (page: Page) => {
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText(/這一輪失敗|已停止，這一輪沒有寫入/)).toHaveCount(0)
}

test('M5-WB-01 租下 2307 之後，經濟分頁的固定支出名稱露出地點 id（fsic_2307）', async ({ page }) => {
  test.fail(true, 'M5-WB-01 未修：contract 的 rentName 用 subject（地點 id）組名稱')
  const proj = test.info().project.name
  await page.addInitScript((saved) => {
    if (sessionStorage.getItem('__wb5_world')) return
    sessionStorage.setItem('__wb5_world', '1')
    localStorage.setItem('lustincity.worlds', JSON.stringify(saved))
  }, richWorld())
  await useScript(page, { intent: ['{"commands":[]}'], narration: ['（正文）'], extraction: ['{}'] }, 1, { fixtures: false })
  await page.goto('/')
  await page.locator('nav.menu button', { hasText: '新遊戲' }).click()
  await page.getByLabel('開局地點').selectOption('fsic_2307')
  await page.getByLabel('幾點').fill('10')
  const auto = page.getByLabel('開局後直接寫出第一段')
  if (await auto.isEnabled()) await auto.setChecked(false)
  await page.getByRole('button', { name: '開始' }).click()
  await expect(page.locator('footer.inputbar textarea')).toBeVisible()

  // 看房 → 合約面板的 2307 邀約按「簽字」→ 送出
  await actionBar(page).getByRole('button', { name: '看房', exact: true }).click()
  await done(page)
  await openPanel(page, '合約', 'contract')
  await dlg(page).locator('[data-testid="panel-section"][data-id^="offer:"]').filter({ hasText: '2307' }).getByRole('button', { name: '簽字', exact: true }).click()
  await dlg(page).getByRole('button', { name: '關閉' }).click()
  await page.getByRole('button', { name: '送出' }).click()
  await done(page)
  await expect(page.getByTestId('change-line').filter({ hasText: '簽下2307' })).not.toHaveCount(0)

  // 經濟分頁：固定支出多了 2307 的月租；名稱是給人看的，不該有地點 id
  await openPanel(page, '經濟', 'economy')
  const text = ((await dlg(page).textContent()) ?? '').replace(/\s+/g, ' ')
  await shot(page, `wb-m5-01-expense-${proj}`)
  expect(text).toContain('4,500')
  expect(text).not.toMatch(/fsic_\w+/)
})

// 確認卡用按鈕回答（沒有打字）：和面板按鈕一樣是玩家的明確操作，不該再做意圖解析。
// 真 AI 白箱裡，空輸入的意圖解析兩次自己加了 work_shift（「玩家選擇開始上班」），替主角多上了一小時的班。
test('M5-WB-02 用確認卡的按鈕回答（沒打字）時不做意圖解析', async ({ page }) => {
  test.fail(true, 'M5-WB-02 未修：answer 的那一輪照常呼叫意圖解析（空輸入）')
  const WAIT = '{"commands":[{"type":"wait","params":{"minutes":700}}]}'
  const ASK = '{"commands":[{"type":"sign_contract","params":{"offer":"助理勞務協議"},"ask":true}]}'
  // 第三個回應：空輸入的意圖解析若被呼叫，模擬真 AI 的行為自己加一個上班
  const WORK = '{"commands":[{"type":"work_shift","params":{}}]}'
  await useScript(page, { intent: [WAIT, ASK, WORK], narration: ['（正文）'], extraction: ['{}'] }, undefined, { fixtures: false })
  await page.goto('/')
  await page.locator('nav.menu button', { hasText: '新遊戲' }).click()
  const auto = page.getByLabel('開局後直接寫出第一段')
  if (await auto.isEnabled()) await auto.setChecked(false)
  await page.getByRole('button', { name: '開始' }).click()
  await expect(page.locator('footer.inputbar textarea')).toBeVisible()
  await sendTurn(page, '等到晚上')
  // 地圖去星橋 → 應徵 → 打字「嗯……好吧」出簽約的確認卡
  await page.getByTestId('map-open').click()
  const folds = dlg(page).locator('[data-testid="map-fold"][aria-expanded="false"]')
  for (let i = 0; i < 30 && (await folds.count()); i++) await folds.first().click()
  await dlg(page).locator('[data-testid="map-node"][data-id="fsic_15f_studio"]').getByTestId('map-go').first().click()
  await done(page)
  await actionBar(page).getByRole('button', { name: '應徵', exact: true }).click()
  await done(page)
  await sendTurn(page, '嗯……好吧')
  const card = page.getByTestId('confirm-card')
  await expect(card).toHaveCount(1)
  const before = (await scriptCalls(page)).filter((t) => t === 'intent').length
  await card.getByRole('button', { name: '確認', exact: true }).click()
  await done(page)
  await expect(page.getByTestId('change-line').filter({ hasText: '成為星橋直播工作室的助理' })).not.toHaveCount(0)
  // 沒打字：不該呼叫意圖解析，也不該多出玩家沒說的上班
  expect((await scriptCalls(page)).filter((t) => t === 'intent').length).toBe(before)
  await expect(page.getByTestId('change-line').filter({ hasText: /上了 \d+ 小時的班/ })).toHaveCount(0)
})
