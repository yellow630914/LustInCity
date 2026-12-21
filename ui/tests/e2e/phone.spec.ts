// M6-ui 的驗收：手機分頁畫成 App 格、傳訊息（遠端場景）、聊天中的輸入框與橫幅、角標。
// 劇本模式、真模組（fixtures: false）、魔都迷途的世界；文字照引擎給的比對。
import { test, expect, startGame, sendTurn, useScript, statusPanel, statusTab, shot } from './fixtures'
import type { Page } from '@playwright/test'

const NONE = '{"commands":[]}'
const BODY = '周以寧：好啊，幾點？\n（已讀）'.repeat(2)
const click = (loc: ReturnType<Page['locator']>) => loc.evaluate((el) => (el as HTMLElement).click())
const grid = (page: Page) => statusPanel(page).getByTestId('app-grid')
const appIcon = (page: Page, title: string) => grid(page).getByTestId('app-icon').filter({ hasText: title })
const done = async (page: Page) => {
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText(/這一輪失敗|已停止，這一輪沒有寫入/)).toHaveCount(0)
}
const intentUsers = (page: Page) => page.evaluate(() => window.__LIC_E2E__!.calls!.filter((c) => c.task === 'intent').map((c) => c.user))
const openSide = async (page: Page) => {
  const b = page.getByRole('button', { name: '狀態欄', exact: true })
  if (await b.isVisible()) await b.click()
}

const closeSide = async (page: Page) => {
  const b = page.getByRole('button', { name: '收起側欄' })
  if (await b.isVisible()) await b.click()
}

test('手機分頁是 App 格：從「訊息」問一句話、聊天中打字、結束', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: [NONE], narration: [BODY], extraction: ['{}'] }, undefined, { fixtures: false })
  await startGame(page)

  await statusTab(page, '手機')
  await expect(grid(page).getByTestId('app-icon')).toHaveCount(2)
  await expect(appIcon(page, '訊息')).toHaveCount(1)
  await expect(appIcon(page, '網購')).toHaveCount(1)
  await openSide(page)
  await shot(page, `phone-apps-${proj}`)

  // 訊息 App → 周以寧那一列 → 傳訊息 → 問的框
  await click(appIcon(page, '訊息'))
  await expect(grid(page).getByTestId('app-back')).toBeVisible()
  const sec = grid(page).locator('[data-testid="panel-section"]', { hasText: '周以寧' })
  await click(sec.locator('summary, h4, .phead').first())
  await click(sec.getByTestId('panel-button').filter({ hasText: '傳訊息' }))
  await sec.getByTestId('panel-ask').locator('input').fill('週六晚上一起吃火鍋？')
  await sec.getByTestId('panel-ask').locator('input').press('Enter')
  await expect(page.getByTestId('staged-command')).toHaveCount(1)
  await closeSide(page)
  await page.getByRole('button', { name: '送出' }).click()
  await done(page)

  expect((await intentUsers(page)).some((u) => u.includes('週六晚上一起吃火鍋？'))).toBe(true)
  await expect(page.getByTestId('scene-banner')).toHaveText(/手機訊息中・周以寧/)
  await expect(page.getByTestId('scene-banner')).not.toContainText('和')
  await expect(page.locator('footer.inputbar textarea')).toHaveAttribute('placeholder', /傳訊息給周以寧/)
  await expect(page.getByTestId('entry-scene').last()).toHaveText('手機訊息・周以寧')
  await shot(page, `phone-chat-${proj}`)

  // 聊天中在輸入框打一句
  await sendTurn(page, '那我帶啤酒')
  const users = await intentUsers(page)
  expect(users.at(-1)).toContain('傳訊息')
  expect(users.at(-1)).toContain('那我帶啤酒')
  await expect(page.getByTestId('entry-scene').last()).toHaveText('手機訊息・周以寧')

  // 結束
  await page.locator('[data-testid="action-bar"]').getByRole('button', { name: /結束/ }).first().click()
  await done(page)
  await expect(page.getByTestId('scene-banner')).toHaveCount(0)
})

test('NPC 主動傳訊息：手機頁籤與「訊息」App 出現角標，看訊息後消失', async ({ page }) => {
  const proj = test.info().project.name
  const MSG = '{"commands":[{"type":"npc_message","params":{"from":"roommate_zhou","reason":"問你晚上回不回來吃飯"}}]}'
  await useScript(page, { intent: [NONE], narration: [BODY], extraction: [MSG, '{}'] }, undefined, { fixtures: false })
  await startGame(page)
  await sendTurn(page, '在家看電視')

  const tabBadge = statusPanel(page).getByTestId('status-tabs').locator('[data-id="phone"] [data-testid="tab-badge"]')
  await expect(tabBadge).toHaveText('1')
  await statusTab(page, '手機')
  await expect(appIcon(page, '訊息').getByTestId('app-badge')).toHaveText('1')
  await openSide(page)
  await shot(page, `phone-badge-${proj}`)

  await click(appIcon(page, '訊息'))
  const sec = grid(page).locator('[data-testid="panel-section"]', { hasText: '周以寧' })
  await click(sec.getByTestId('panel-button').filter({ hasText: '看訊息' }))
  await closeSide(page)
  await page.getByRole('button', { name: '送出' }).click()
  await done(page)
  await expect(tabBadge).toHaveCount(0)
  await openSide(page)
  await click(grid(page).getByTestId('app-back'))
  await expect(appIcon(page, '訊息').getByTestId('app-badge')).toHaveCount(0)
})
