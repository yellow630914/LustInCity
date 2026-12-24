// 正文替主角做的決定（ADR 0068）：合成一塊的通知、補記、面板裡要填好幾格的按鈕。假的 AI；簽約用真的模組，其他用測試模組。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import { test, expect, useScript, actionBar, openPanel, closePanel, sendTurn, shot } from './fixtures'

const NONE = '{"commands":[]}'
const LEND = (from: string, amount: number) => `{"type":"demo_lend","params":{"from":"${from}","amount":${amount}}}`
const notice = (page: Page) => page.getByTestId('sign-notice')
const line = (page: Page, text: string) => page.getByTestId('change-line').filter({ hasText: text })
const idle = (page: Page) => expect(page.getByRole('button', { name: '停止' })).toHaveCount(0, { timeout: 30_000 })

async function start(page: Page, extraction: string[], narration = '（正文）') {
  await page.addInitScript(([e, n, none]) => {
    window.__LIC_E2E__ = { replies: { intent: [none as string], narration: [n as string], extraction: e as string[] }, fixtures: 'story', seed: 3 }
  }, [extraction, narration, NONE] as const)
  await page.goto('/')
  await page.locator('nav.menu button', { hasText: '新遊戲' }).click()
  const auto = page.getByLabel('開局後直接寫出第一段')
  if (await auto.isEnabled()) await auto.setChecked(false)
  await page.getByRole('button', { name: '開始' }).click()
}

const onScreen = async (page: Page, testid: string) => {
  const b = (await page.getByTestId(testid).boundingBox())!
  const view = page.viewportSize()!
  expect(b.y).toBeGreaterThanOrEqual(0)
  expect(b.y + b.height).toBeLessThanOrEqual(view.height)
  expect(b.x + b.width).toBeLessThanOrEqual(view.width)
}

test('正文決定了兩件、又寫了一次：一塊通知、可以補記、補記後可以撤銷', async ({ page }) => {
  const proj = test.info().project.name
  const long = '他把借條推過來，窗外的車聲一陣一陣地響，誰也沒有先開口。\n\n'.repeat(30)
  await start(page, [`{"commands":[${LEND('阿傑', 5000)},${LEND('小美', 800)},${LEND('阿傑', 5000)}]}`], long)
  await sendTurn(page, '聽他們說')
  await idle(page)
  await expect(notice(page)).toContainText('這一輪發生了：')
  await expect(notice(page).getByTestId('notice-line')).toHaveText(['向阿傑借了 ¥5000', '向小美借了 ¥800'])
  await expect(page.getByTestId('sign-undo')).toHaveText('不要這樣，回到這一輪之前')
  await onScreen(page, 'sign-notice')
  if (proj === 'mobile') {
    const [btn, box] = [(await page.getByTestId('sign-undo').boundingBox())!, (await notice(page).boundingBox())!]
    expect(btn.width).toBeGreaterThan(box.width - 40)
  }
  await shot(page, `sd-notice-${proj}`)

  const again = page.getByTestId('record-again')
  await expect(again).toHaveCount(1)
  await again.scrollIntoViewIfNeeded()
  await shot(page, `sd-again-${proj}`)
  await again.click()
  await expect(again).toHaveCount(0)
  await expect(line(page, '向阿傑借了 ¥5000')).toHaveCount(2)
  await expect(line(page, '向阿傑借了 ¥5000').getByRole('button', { name: '撤銷' })).toHaveCount(2)
  // 自己按的補記不另外通知
  await expect(notice(page).getByTestId('notice-line')).toHaveCount(2)
})

test('面板按鈕有好幾格：展開成表，沒填的不送，理由照樣顯示', async ({ page }) => {
  const proj = test.info().project.name
  await start(page, ['{}'])
  const panel = await openPanel(page, 'uistory.panel')
  await panel.getByTestId('edit-toggle').click()
  await panel.getByRole('button', { name: '加一筆', exact: true }).click()
  const form = panel.getByTestId('panel-form')
  await form.getByRole('button', { name: '確定' }).click()
  await expect(panel.getByTestId('panel-refused')).toHaveText('名稱要寫')
  await form.getByLabel('名稱').fill('阿姨的生活費')
  await shot(page, `sd-form-${proj}`)
  await form.getByRole('button', { name: '確定' }).click()
  await expect(form).toHaveCount(0)
  await expect(panel).toContainText('阿姨的生活費')
  await expect(panel).not.toContainText('阿姨的生活費 ¥')
  await closePanel(page)
})

const here = path.dirname(fileURLToPath(import.meta.url))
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

test('正文寫主角簽了約：照記、通知寫「發生了」，可以退回', async ({ page }) => {
  const proj = test.info().project.name
  await page.addInitScript((saved) => localStorage.setItem('lustincity.worlds', JSON.stringify(saved)), richWorld())
  await useScript(page, { intent: [NONE], narration: ['（正文）'], extraction: ['{}', '{"commands":[{"type":"sign_contract","params":{"offer":"2307 小開間租約"}}]}'] }, 1, { fixtures: false })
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
  await sendTurn(page, '讓他繼續說')
  await idle(page)
  await expect(notice(page)).toContainText('這一輪發生了：')
  await expect(notice(page)).toContainText('2307 小開間租約')
  await shot(page, `sd-sign-${proj}`)
  await page.getByTestId('sign-undo').click()
  await expect(notice(page)).toHaveCount(0)
  await expect(page.getByTestId('rewound')).toBeVisible()
})
