// M1-scene-ui 的驗收：場景模式（劇本模式，全部的測試模組）。
import { test, expect, startGame, sendTurn, useScript, saveAndReload, statusPanel, statusTab, inspectBrief, actionBar, actionButton, shot } from './fixtures'
import type { Page } from '@playwright/test'

const NONE = '{"commands":[]}'
const BODY = '兩個人沿著河邊走，風有點涼。'.repeat(3)
const lines = (page: Page) => page.getByTestId('change-line')
const banner = (page: Page) => page.getByTestId('scene-banner')
// 只算引擎給的地點動作（「照常過幾天」是介面固定的那一顆）
const labels = (page: Page) => actionBar(page).locator('button[data-action-id]').allInnerTexts().then((a) => a.map((t) => t.trim()))
const script = (intent: string[] = [NONE]) => ({ intent, narration: [BODY], extraction: ['{}'] })

async function clickAction(page: Page, label: string) {
  await actionButton(page, label).click()
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText(/這一輪失敗|已停止，這一輪沒有寫入/)).toHaveCount(0)
}

test('A 按「約會」進入；模式中的按鈕、標示、狀態欄', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, script(), undefined, { fixtures: 'all' })
  await startGame(page)
  await statusTab(page, '其他')
  await expect(banner(page)).toHaveCount(0)
  await expect(actionButton(page, '約會')).toBeVisible()
  await clickAction(page, '約會')
  await expect(banner(page)).toContainText('約會中')
  await expect(banner(page)).toContainText('周以寧')
  expect(await labels(page)).toEqual(['牽手', '結束約會'])
  const start = lines(page).filter({ hasText: '開始：約會' })
  await expect(start).toHaveCount(1)
  await expect(start.getByRole('button', { name: '撤銷', exact: true })).toHaveCount(0)
  for (const t of ['場景', '約會', '周以寧']) await expect(statusPanel(page)).toContainText(t)
  await expect(page.getByTestId('entry-scene').last()).toHaveText('約會')
  expect((await inspectBrief(page)).sceneMode).toBe('test_date')
  await shot(page, `scene-mode-date-${proj}`)
})

test('B 模式中打字要做不允許的事：被拒絕', async ({ page }) => {
  await useScript(page, script(['{"commands":[{"type":"rest","params":{}}]}']), undefined, { fixtures: 'all' })
  await startGame(page)
  await clickAction(page, '約會')
  await sendTurn(page, '去睡一下')
  await expect(lines(page).filter({ hasText: '沒有發生：休息：約會中不能這樣做' })).toHaveCount(1)
  await expect(lines(page).filter({ hasText: '約會第 1 回合：氣氛' })).toHaveCount(1)
  await expect(banner(page)).toBeVisible()
})

test('C 按「結束約會」', async ({ page }) => {
  await useScript(page, script(), undefined, { fixtures: 'all' })
  await startGame(page)
  await clickAction(page, '約會')
  await clickAction(page, '結束約會')
  await expect(banner(page)).toHaveCount(0)
  expect(await labels(page)).toEqual(['休息', '上班', '約會'])
  await expect(lines(page).filter({ hasText: '結束：約會（玩家停止）' })).toHaveCount(1)
  await expect(page.locator('.entry .input').last()).toHaveText('結束約會')
  await expect(page.locator('article.entry').last().getByTestId('entry-scene')).toHaveCount(0)
  await expect(statusPanel(page)).not.toContainText('參與')
})

test('D 第 3 回合後自動結束；存讀檔後模式還在', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, script(), undefined, { fixtures: 'all' })
  await startGame(page)
  await clickAction(page, '約會')
  await sendTurn(page, '繼續聊')
  await saveAndReload(page)
  await expect(banner(page)).toContainText('約會中')
  expect(await labels(page)).toEqual(['牽手', '結束約會'])
  await sendTurn(page, '再聊')
  await sendTurn(page, '再聊一會')
  await expect(lines(page).filter({ hasText: '結束：約會（時間到了）' })).toHaveCount(1)
  await expect(banner(page)).toHaveCount(0)
  expect(await labels(page)).toEqual(['休息', '上班', '約會'])
  await expect(page.getByTestId('entry-scene').first()).toHaveText('約會')
  expect(await page.getByTestId('entry-scene').count()).toBeGreaterThanOrEqual(2)
  await shot(page, `scene-mode-ended-${proj}`)
})
