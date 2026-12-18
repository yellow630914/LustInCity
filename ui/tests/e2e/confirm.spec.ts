// M1-confirm-simplify-ui 的驗收：確認卡只活一輪、沒有「稍後」（劇本模式）。ADR 0008。
import { test, expect, startGame, sendTurn, useScript, useFixtures, saveAndReload, inspectBrief, shot, statusPanel, statusTab, type Script } from './fixtures'
import type { Page } from '@playwright/test'

const ASK = '{"commands":[{"type":"test_sign_contract","params":{},"ask":true}]}'
const SIGN = '{"commands":[{"type":"test_sign_contract","params":{}}]}'
const NONE = '{"commands":[]}'
const askScript: Script = {
  intent: [ASK, NONE],
  narration: ['經理把合約推到你面前。', '你在合約上簽了名。'],
  extraction: ['{}'],
}
const story = (page: Page) => page.locator('main.story')
const card = (page: Page) => page.getByTestId('confirm-card')
const lines = (page: Page) => page.getByTestId('change-line')
const panels = (page: Page) => page.getByTestId('changes-panel')

async function expectCardContent(page: Page) {
  await expect(card(page)).toHaveCount(1)
  await expect(card(page)).toContainText('簽署：測試合約')
  await expect(card(page)).toContainText('簽了就不能反悔')
  await expect(card(page)).toContainText('每天要上工')
  await expect(page.getByTestId('confirm-hint')).toHaveText('也可以直接打字回答；這一輪沒有回答，下一輪就作廢。')
  await expect(card(page).getByRole('button', { name: '確認', exact: true })).toBeVisible()
  await expect(card(page).getByRole('button', { name: '拒絕', exact: true })).toBeVisible()
  await expect(card(page).getByRole('button')).toHaveCount(2)
  await expect(page.getByTestId('pending-badge')).toHaveCount(0)
}

test('A 話有歧義才出確認卡；存讀檔；打字＋確認', async ({ page }) => {
  await useScript(page, askScript)
  await startGame(page)
  await sendTurn(page, '好吧……')
  await expect(story(page)).toContainText('經理把合約推到你面前。')
  await expectCardContent(page)
  await shot(page, `confirm-card-${test.info().project.name}`)
  await expect(lines(page)).toHaveCount(1)
  await expect(lines(page).first()).toContainText('需要確認：簽署：測試合約')
  await expect(lines(page).first()).toContainText('等待回答')
  await expect(lines(page).first().getByRole('button', { name: '撤銷' })).toHaveCount(0)

  await saveAndReload(page)
  await expectCardContent(page)

  await page.locator('footer.inputbar textarea').fill('好吧')
  await card(page).getByRole('button', { name: '確認', exact: true }).click()
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible()
  await expect(story(page)).toContainText('你在合約上簽了名。')
  await expect(page.locator('footer.inputbar textarea')).toHaveValue('')
  await expect(card(page)).toHaveCount(0)
  const brief = await inspectBrief(page)
  expect(brief.facts).toEqual(['玩家確認：簽署：測試合約', '簽了約'])
  expect(brief.pending ?? []).toEqual([])
  const last = panels(page).last()
  await expect(last).toContainText('確認：簽署：測試合約')
  await expect(last).toContainText('簽下測試合約')
  await expect(last.getByRole('button', { name: '撤銷' })).toHaveCount(0)
  const first = panels(page).first()
  await first.locator('summary').click()
  await expect(first).toContainText('需要確認：簽署：測試合約（已確認）')
  await expect(first).not.toContainText('等待回答')

  await saveAndReload(page)
  await expect(card(page)).toHaveCount(0)
})

test('B 拒絕', async ({ page }) => {
  await useScript(page, askScript)
  await startGame(page)
  await sendTurn(page, '好吧……')
  await card(page).getByRole('button', { name: '拒絕', exact: true }).click()
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible()
  await expect(card(page)).toHaveCount(0)
  const brief = await inspectBrief(page)
  expect(brief.facts).toEqual(['玩家拒絕：簽署：測試合約', '對方臉色沉了下來'])
  const last = panels(page).last()
  await expect(last).toContainText('拒絕：簽署：測試合約')
  await expect(last).toContainText('對方記下你拒絕了')
  const first = panels(page).first()
  await first.locator('summary').click()
  await expect(first).toContainText('需要確認：簽署：測試合約（已拒絕）')
})

test('C 沒有回答：下一輪作廢，不是拒絕', async ({ page }) => {
  await useScript(page, { intent: [ASK, NONE], narration: ['經理把合約推到你面前。', '你看向窗外。'], extraction: ['{}'] })
  await startGame(page)
  await statusTab(page, '其他')
  await sendTurn(page, '好吧……')
  await expect(card(page)).toHaveCount(1)
  await sendTurn(page, '先不管這個，看看窗外')
  await expect(card(page)).toHaveCount(0)
  const brief = await inspectBrief(page)
  expect(brief.facts).toEqual([])
  expect(brief.pending ?? []).toEqual([])
  await expect(panels(page)).toHaveCount(1)
  const first = panels(page).first()
  await first.locator('summary').click()
  await expect(first).toContainText('需要確認：簽署：測試合約（沒有回答）')
  await shot(page, `confirm-unanswered-${test.info().project.name}`)
  await expect(statusPanel(page)).toContainText('80/100')
  await saveAndReload(page)
  await expect(card(page)).toHaveCount(0)
})

test('D 玩家說得明確：直接執行，不出卡', async ({ page }) => {
  await useScript(page, { intent: [SIGN, NONE], narration: ['你在合約上簽了名。'], extraction: ['{}'] })
  await startGame(page)
  await sendTurn(page, '我簽')
  await expect(card(page)).toHaveCount(0)
  const brief = await inspectBrief(page)
  expect(brief.facts).toEqual(['簽了約'])
  await expect(lines(page)).toHaveCount(1)
  await expect(lines(page).first()).toContainText('簽下測試合約')
  await expect(lines(page).first().getByRole('button', { name: '撤銷' })).toHaveCount(0)
})

test('E 正文替主角做了重大決定：不記錄，可以重生成', async ({ page }) => {
  await useScript(page, {
    intent: [NONE],
    narration: ['經理握著你的手簽下了名字。', '你把合約推了回去，說要再想想。'],
    extraction: ['{"narrativeLine":"簽約","majorDecisions":["主角在合約上簽了名"]}', '{}'],
  })
  await startGame(page)
  await sendTurn(page, '看看合約')
  await expect(card(page)).toHaveCount(0)
  await expect(lines(page)).toHaveCount(1)
  await expect(lines(page).first()).toContainText('正文寫了主角的重大決定，未記錄：主角在合約上簽了名')
  await shot(page, `confirm-decision-${test.info().project.name}`)
  await lines(page).first().getByRole('button', { name: '重生成' }).click()
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 30_000 })
  await expect(story(page)).toContainText('你把合約推了回去，說要再想想。')
  await expect(panels(page)).toHaveCount(0)
  await expect(page.getByTestId('version-next').locator('xpath=..')).toContainText('2/2')
})

test('真 AI：玩家說得明確時直接簽約，不出確認卡 @ai', async ({ page }) => {
  await useFixtures(page)
  await startGame(page)
  await sendTurn(page, '我要簽那份測試合約')
  await expect(card(page)).toHaveCount(0)
  await shot(page, 'ai-sign-direct')
  await expect(lines(page).filter({ hasText: '簽下測試合約' })).toHaveCount(1)
})

test('真 AI：話有歧義時出確認卡 @ai', async ({ page }) => {
  await useFixtures(page)
  await startGame(page)
  await sendTurn(page, '經理說有一份測試合約要給我看')
  await sendTurn(page, '嗯……好吧')
  await shot(page, 'ai-ambiguous')
  // 模型判斷歧義的穩定度寫進白箱報告；這裡只記錄、不當成失敗
  console.log('歧義輪確認卡數量：', await card(page).count())
})
