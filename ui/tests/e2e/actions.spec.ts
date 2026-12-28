// M1-actions-ui 的驗收：地點動作按鈕列（劇本模式）。
import { test, expect, startGame, sendTurn, useScript, scriptCalls, saveAndReload, statusPanel, statusTab, actionBar, actionButton, shot } from './fixtures'
import type { Page } from '@playwright/test'

const NONE = '{"commands":[]}'
const BODY = '你換好衣服出門，到了該去的地方。'.repeat(3)
const lines = (page: Page) => page.getByTestId('change-line')
const undoBtn = (line: ReturnType<Page['locator']>) => line.getByRole('button', { name: '撤銷', exact: true })

/** 點按鈕後等這一輪結束（送出鍵回來） */
async function clickAction(page: Page, label: string) {
  await actionButton(page, label).click()
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText(/這一輪失敗|已停止，這一輪沒有寫入/)).toHaveCount(0)
}
// 只算引擎給的地點動作（「照常過幾天」是介面固定的那一顆）
const labels = (page: Page) => actionBar(page).locator('button[data-action-id]').allInnerTexts().then((a) => a.map((t) => t.trim()))
const energy = (page: Page, v: string) => expect(statusPanel(page)).toContainText(v)

test('A 按鈕列：順序、說明、按下去不經意圖解析', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: [NONE], narration: [BODY], extraction: ['{}'] })
  await startGame(page)
  await statusTab(page, '其他')
  await expect(actionBar(page)).toBeVisible()
  expect(await labels(page)).toEqual(['休息', '上班'])
  await expect(actionButton(page, '上班')).toHaveAttribute('title', /花 2 小時，精力 −15/)
  await expect(actionButton(page, '休息')).toBeEnabled()
  await expect(actionButton(page, '上班')).toBeEnabled()
  await energy(page, '80/100')
  await clickAction(page, '上班')
  expect(await scriptCalls(page)).toEqual(['narration', 'extraction'])
  await expect(page.locator('.entry .input').last()).toHaveText('上班')
  const l1 = lines(page).filter({ hasText: '精力 -15' })
  const l2 = lines(page).filter({ hasText: '上了一段班' })
  await expect(l1).toHaveCount(1)
  await expect(l2).toHaveCount(1)
  await expect(undoBtn(l1)).toHaveCount(1)
  await expect(undoBtn(l2)).toHaveCount(0)
  await energy(page, '61/100')
  await shot(page, `actions-work-${proj}`)
})

test('A2 輸入框的字跟著按鈕送出，當成那件事的做法', async ({ page }) => {
  await useScript(page, { intent: [NONE], narration: [BODY], extraction: ['{}'] })
  await startGame(page)
  await statusTab(page, '其他')
  const box = page.locator('.inputbar textarea')
  await expect(page.getByTestId('action-how')).toHaveCount(0)
  await box.fill('偷懶躲在倉庫')
  await expect(page.getByTestId('action-how')).toHaveText('按「休息」「上班」會一起送出輸入框的字，當成那件事的做法')
  await shot(page, `actions-how-${test.info().project.name}`)
  await clickAction(page, '上班')
  expect(await scriptCalls(page)).toEqual(['narration', 'extraction'])
  await expect(page.locator('.entry .input').last()).toHaveText('上班：偷懶躲在倉庫')
  await expect(box).toHaveValue('')
  await energy(page, '61/100')
})

test('B 打字和按鈕一樣扣精力', async ({ page }) => {
  await useScript(page, { intent: ['{"commands":[{"type":"work","params":{}}]}'], narration: [BODY], extraction: ['{}'] })
  await startGame(page)
  await statusTab(page, '其他')
  await sendTurn(page, '去上班')
  await energy(page, '61/100')
  await expect(lines(page).filter({ hasText: '精力 -15' })).toHaveCount(1)
})

test('C 灰掉的按鈕與理由', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, {
    intent: [NONE],
    narration: [BODY],
    extraction: ['{"commands":[{"type":"modify_energy","params":{"delta":-30}}]}'],
  })
  await startGame(page)
  await statusTab(page, '其他')
  for (const t of ['一', '二', '三']) await sendTurn(page, t)
  await energy(page, '0/100')
  const work = actionButton(page, '上班')
  await expect(work).toBeDisabled()
  await expect(work).toHaveAttribute('title', /不能按：精力不夠/)
  await expect(page.getByTestId('action-reason')).toContainText('上班：精力不夠')
  await expect(actionButton(page, '休息')).toBeEnabled()
  await shot(page, `actions-disabled-${proj}`)
  await clickAction(page, '休息')
})

test('D 重新判定沿用按鈕；存讀檔後按鈕還在', async ({ page }) => {
  await useScript(page, { intent: [NONE], narration: [BODY, `${BODY}又一版。`], extraction: ['{}'] })
  await startGame(page)
  await clickAction(page, '上班')
  await page.getByRole('button', { name: '重新判定' }).click()
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 30_000 })
  expect(await scriptCalls(page)).not.toContain('intent')
  await expect(page.locator('.entry .input').last()).toHaveText('上班')
  await saveAndReload(page)
  expect(await labels(page)).toEqual(['休息', '上班'])
})

test('E 全部的測試模組', async ({ page }) => {
  await useScript(page, { intent: [NONE], narration: [BODY], extraction: ['{}'] }, undefined, { fixtures: 'all' })
  await startGame(page)
  expect(await labels(page)).toEqual(['休息', '上班', '約會'])
  await expect(statusPanel(page)).not.toContainText('場景')
})
