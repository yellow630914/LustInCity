// 手機的訊息（遠端場景）：對話頁打字送出、聊天中的輸入框與橫幅、角標。
// 劇本模式、真模組（fixtures: false）、魔都迷途的世界；文字照引擎給的比對。App 用 id 找（名稱由世界資料給）。
import { test, expect, startGame, sendTurn, useScript, openApp, devicePage, deviceHome, closePanel, shot } from './fixtures'
import type { Page } from '@playwright/test'

const NONE = '{"commands":[]}'
const BODY = '周以寧：好啊，幾點？\n（已讀）\n'.repeat(2)
const MESSAGES = 'phone.messages:main'
const done = async (page: Page) => {
  await expect(page.getByRole('button', { name: '停止' })).toHaveCount(0, { timeout: 30_000 })
  await expect(page.getByText(/這一輪失敗|已停止，這一輪沒有寫入/)).toHaveCount(0)
}
const intentUsers = (page: Page) => page.evaluate(() => window.__LIC_E2E__!.calls!.filter((c) => c.task === 'intent').map((c) => c.user))
const zhou = (page: Page) => devicePage(page).locator('[data-testid="device-row"]', { hasText: '周以寧' })
const icon = (page: Page) => page.locator(`[data-testid="device-app"][data-id="${MESSAGES}"]`)

test('從訊息 App 問一句話、聊天中打字、結束', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: [NONE], narration: [BODY], extraction: ['{}'] }, undefined, { fixtures: false })
  await startGame(page)

  await deviceHome(page)
  await expect(icon(page)).toHaveCount(1)
  await expect(page.locator('[data-testid="device-app"][data-id="shop.online"]')).toHaveCount(1)
  await shot(page, `phone-apps-${proj}`)

  await openApp(page, MESSAGES)
  await zhou(page).locator('.main').click()
  const input = devicePage(page).locator('form input')
  await input.fill('週六晚上一起吃火鍋？')
  await input.press('Enter')
  await expect(devicePage(page).getByTestId('bubble-them')).toHaveCount(2)
  await done(page)
  await expect(devicePage(page).getByTestId('bubble-me')).toHaveText('週六晚上一起吃火鍋？')
  await expect(input).toHaveValue('')
  await shot(page, `phone-chat-${proj}`)
  await closePanel(page)

  expect((await intentUsers(page)).some((u) => u.includes('週六晚上一起吃火鍋？'))).toBe(true)
  await expect(page.getByTestId('scene-banner')).toHaveText(/手機訊息中・周以寧/)
  await expect(page.getByTestId('scene-banner')).not.toContainText('和')
  await expect(page.locator('footer.inputbar textarea')).toHaveAttribute('placeholder', /傳訊息給周以寧/)
  await expect(page.getByTestId('entry-scene').last()).toHaveText('手機訊息・周以寧')

  // 聊天中在主輸入框打一句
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

test('NPC 主動傳訊息：手機與訊息 App 出現角標，打開對話就看、角標消失', async ({ page }) => {
  const proj = test.info().project.name
  const MSG = '{"commands":[{"type":"npc_message","params":{"from":"roommate_zhou","reason":"問你晚上回不回來吃飯"}}]}'
  await useScript(page, { intent: [NONE], narration: [BODY], extraction: [MSG, '{}'] }, undefined, { fixtures: false })
  await startGame(page)
  await sendTurn(page, '在家看電視')

  await expect(page.getByTestId('device-tool-badge')).toHaveText('1')
  await deviceHome(page)
  await expect(icon(page).getByTestId('device-badge')).toHaveText('1')
  await shot(page, `phone-badge-${proj}`)

  await openApp(page, MESSAGES)
  await expect(zhou(page).getByTestId('device-row-badge')).toHaveText('1')
  await zhou(page).locator('.main').click()
  await expect(devicePage(page).getByTestId('bubble-them')).toHaveCount(2)
  await done(page)
  await expect(page.getByTestId('device-tool-badge')).toHaveCount(0)
  await page.getByTestId('device-home').click()
  await expect(icon(page).getByTestId('device-badge')).toHaveCount(0)
})
