// 玩家的話直接簽約（ADR 0065）：正文下面的通知、「不簽，回到這一輪之前」、打的字放回輸入框。假的 AI、真的模組。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import { test, expect, useScript, actionBar, openPanel, closePanel, sendTurn, shot } from './fixtures'

const here = path.dirname(fileURLToPath(import.meta.url))
const TYPED = '好，這間我租了，押金我現在付'
const SIGN = '{"commands":[{"type":"sign_contract","params":{"offer":"2307 小開間租約"}}]}'
const NONE = '{"commands":[]}'

/** 內建 base 的開局，銀行卡改成 ¥40000（付得起 2307 的押金與預付） */
function richWorld() {
  const base = JSON.parse(fs.readFileSync(path.join(here, '../../../engine/src/worlds/lustincity/data/base.json'), 'utf8'))
  const eco = base.start.modules.economy
  return {
    enabled: {},
    userPacks: [{
      format: base.format, version: base.version, kind: 'base', meta: base.meta, setting: base.setting, calendar: base.calendar, scanDepth: base.scanDepth,
      lore: [], locations: [], characters: [],
      start: { ...base.start, modules: { ...base.start.modules, economy: { ...eco, accounts: eco.accounts.map((a: { id: string }) => (a.id === 'bank' ? { ...a, balance: 40000 } : a)) } } },
    }],
  }
}

const notice = (page: Page) => page.getByTestId('sign-notice')
const back = (page: Page) => page.getByTestId('sign-undo')
const box = (page: Page) => page.locator('footer.inputbar textarea')
const idle = (page: Page) => expect(page.getByRole('button', { name: '停止' })).toHaveCount(0, { timeout: 30_000 })

/** 在 2307 開局、按「看房」拿到邀約 */
async function lease(page: Page, intent: string[]) {
  await page.addInitScript((saved) => localStorage.setItem('lustincity.worlds', JSON.stringify(saved)), richWorld())
  await useScript(page, { intent, narration: ['（正文）'], extraction: ['{}'] }, 1, { fixtures: false })
  await page.goto('/')
  await page.locator('nav.menu button', { hasText: '新遊戲' }).click()
  await page.getByTestId('more-start').locator('summary').click()
  await page.getByLabel('開局地點').selectOption('fsic_2307')
  await page.getByLabel('幾點').fill('10')
  const auto = page.getByLabel('開局後直接寫出第一段')
  if (await auto.isEnabled()) await auto.setChecked(false)
  await page.getByRole('button', { name: '開始' }).click()
  await actionBar(page).getByRole('button', { name: '看房', exact: true }).click()
  await idle(page)
  await expect(notice(page)).toHaveCount(0)
}

test('打字簽約：通知寫明簽了什麼；按「不簽」退回，打的字回到輸入框', async ({ page }) => {
  const proj = test.info().project.name
  await lease(page, [SIGN])
  await sendTurn(page, TYPED)
  await expect(notice(page)).toContainText('2307 小開間租約')
  await expect(notice(page)).toContainText('¥')
  await expect(notice(page)).not.toContainText('重生成')
  await expect(back(page)).toHaveText('不簽，回到這一輪之前')
  await back(page).scrollIntoViewIfNeeded()
  const b = (await back(page).boundingBox())!
  expect(b.height).toBeGreaterThanOrEqual(36)
  expect(b.x + b.width).toBeLessThanOrEqual(page.viewportSize()!.width)
  await shot(page, `sign-notice-${proj}`)

  await back(page).click()
  await expect(notice(page)).toHaveCount(0)
  await expect(page.getByTestId('rewound')).toBeVisible()
  await expect(box(page)).toHaveValue(TYPED)
  const contracts = await openPanel(page, 'contract.list')
  await expect(contracts.locator('[data-testid="panel-section"][data-id^="offer:"]')).toContainText('2307')
  await closePanel(page)
  await shot(page, `sign-undone-${proj}`)
})

test('退回時輸入框已經有字：不蓋掉', async ({ page }) => {
  await lease(page, [SIGN])
  await sendTurn(page, TYPED)
  await box(page).fill('改天再說')
  await back(page).click()
  await expect(notice(page)).toHaveCount(0)
  await expect(box(page)).toHaveValue('改天再說')
})

test('不退回繼續玩：下一輪開始就收掉', async ({ page }) => {
  await lease(page, [SIGN, NONE])
  await sendTurn(page, TYPED)
  await expect(notice(page)).toBeVisible()
  await sendTurn(page, '看看窗外')
  await expect(notice(page)).toHaveCount(0)
})

test('自己按「簽字」的不通知', async ({ page }) => {
  await lease(page, [NONE])
  const contracts = await openPanel(page, 'contract.list')
  await contracts.locator('[data-testid="panel-section"][data-id^="offer:"]').filter({ hasText: '2307' }).getByRole('button', { name: '簽字', exact: true }).click()
  await closePanel(page)
  await page.getByRole('button', { name: '送出' }).click()
  await idle(page)
  await expect(page.getByTestId('change-line').filter({ hasText: '簽下2307' })).not.toHaveCount(0)
  await expect(notice(page)).toHaveCount(0)
})
