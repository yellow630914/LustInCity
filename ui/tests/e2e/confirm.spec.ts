// M1-confirm-ui 的驗收：確認卡（劇本模式）。
import { test, expect, startGame, sendTurn, useScript, useFixtures, saveAndReload, inspectBrief, shot, type Script } from './fixtures'

const SIGN = '{"commands":[{"type":"sign_contract","params":{}}]}'
const script: Script = {
  intent: [SIGN, '{"commands":[]}'],
  narration: ['經理把合約推到你面前。', '你在合約上簽了名。'],
  extraction: ['{}'],
}
const story = (page: import('@playwright/test').Page) => page.locator('main.story')
const card = (page: import('@playwright/test').Page) => page.getByTestId('confirm-card')
const badge = (page: import('@playwright/test').Page) => page.getByTestId('pending-badge')

async function expectCardContent(page: import('@playwright/test').Page) {
  await expect(card(page)).toHaveCount(1)
  await expect(card(page)).toContainText('簽署：測試合約')
  await expect(card(page)).toContainText('簽了就不能反悔')
  await expect(card(page)).toContainText('每天要上工')
  for (const n of ['確認', '拒絕', '稍後']) await expect(card(page).getByRole('button', { name: n, exact: true })).toBeVisible()
}

test('確認卡：稍後、存讀檔後仍在、輸入「好吧」後確認', async ({ page }) => {
  await useScript(page, script)
  await startGame(page)
  await sendTurn(page, '我想簽約')
  await expect(story(page)).toContainText('經理把合約推到你面前。')
  await expectCardContent(page)
  await shot(page, `confirm-card-${test.info().project.name}`)

  await card(page).getByRole('button', { name: '稍後', exact: true }).click()
  await expect(card(page)).toHaveCount(0)
  await expect(badge(page)).toContainText('待確認 1')
  await shot(page, `confirm-deferred-${test.info().project.name}`)
  await badge(page).click()
  await expectCardContent(page)
  await expect(badge(page)).toHaveCount(0)

  await saveAndReload(page)
  await expectCardContent(page)

  await page.locator('footer.inputbar textarea').fill('好吧')
  await card(page).getByRole('button', { name: '確認', exact: true }).click()
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible()
  await expect(story(page)).toContainText('你在合約上簽了名。')
  await expect(story(page).locator('.input', { hasText: '好吧' })).toBeVisible()
  await expect(page.locator('footer.inputbar textarea')).toHaveValue('')
  await expect(card(page)).toHaveCount(0)
  await expect(badge(page)).toHaveCount(0)
  await shot(page, `confirm-done-${test.info().project.name}`)
  const brief = await inspectBrief(page)
  expect(brief.facts).toEqual(['玩家確認：簽署：測試合約', '簽了約'])
  expect(brief.pending ?? []).toEqual([])

  await saveAndReload(page)
  await expect(card(page)).toHaveCount(0)
})

test('確認卡：拒絕', async ({ page }) => {
  await useScript(page, script)
  await startGame(page)
  await sendTurn(page, '我想簽約')
  await card(page).getByRole('button', { name: '拒絕', exact: true }).click()
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible()
  await expect(card(page)).toHaveCount(0)
  await expect(story(page)).toContainText('你在合約上簽了名。')
  const brief = await inspectBrief(page)
  expect(brief.facts).toEqual(['玩家拒絕：簽署：測試合約', '對方臉色沉了下來'])
})

test('系統不能替玩家確認：不按卡片時同一個請求不重複、沒有簽約', async ({ page }) => {
  await useScript(page, { ...script, intent: [SIGN] })
  await startGame(page)
  await sendTurn(page, '我想簽約')
  await expect(card(page)).toHaveCount(1)
  await sendTurn(page, '我已經簽好了')
  await expect(card(page)).toHaveCount(1)
  const brief = await inspectBrief(page)
  expect(brief.facts).toEqual([])
  expect(brief.pending).toEqual(['簽署：測試合約：簽了就不能反悔'])
})

test('真 AI：簽約確認卡 @ai', async ({ page }) => {
  await useFixtures(page)
  await startGame(page)
  await sendTurn(page, '我要簽那份測試合約')
  await expect(card(page)).toHaveCount(1)
  await shot(page, 'ai-confirm-card')
  await card(page).getByRole('button', { name: '確認', exact: true }).click()
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 4 * 60_000 })
  await expect(card(page)).toHaveCount(0)
})
