// 同一輪好幾張確認卡：各自選好一次送出；只有一張照舊按下就送（假的 AI，真的 economy）
import { test, expect, startGame, sendTurn, useScript, saveAndReload, shot, statusPanel } from './fixtures'
import type { Page } from '@playwright/test'

const spend = (amount: number, what: string) => ({ type: 'spend', params: { amount, what } })
const paid = (...commands: unknown[]) => JSON.stringify({ narrativeLine: '花了錢', commands, facts: [] })
const card = (page: Page) => page.getByTestId('confirm-card')
const money = (page: Page, text: string) => expect(statusPanel(page)).toContainText(text)
const idle = (page: Page) => expect(page.getByRole('button', { name: '停止' })).toHaveCount(0, { timeout: 30_000 })
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)

async function start(page: Page, ...commands: unknown[]) {
  await useScript(page, { intent: ['{"commands":[]}'], narration: ['（正文）'], extraction: [paid(...commands), '{}'] })
  await startGame(page)
  await sendTurn(page, '逛了一圈')
}

test('一張：按下就送', async ({ page }) => {
  await start(page, spend(3000, '一支手錶'))
  await expect(card(page)).toHaveCount(1)
  await expect(page.getByTestId('confirm-submit')).toHaveCount(0)
  await card(page).locator('.yes').click()
  await idle(page)
  await expect(card(page)).toHaveCount(0)
  await money(page, '¥100')
})

test('兩張：各自選好，一次送出；存讀檔後卡還在', async ({ page }) => {
  const proj = test.info().project.name
  await start(page, spend(3000, '一支手錶'), spend(3050, '一台相機'))
  await expect(card(page)).toHaveCount(2)
  await saveAndReload(page)
  await expect(card(page)).toHaveCount(2)
  const submit = page.getByTestId('confirm-submit')
  await expect(submit).toBeDisabled()
  await expect(page.getByTestId('confirm-unpicked')).toHaveCount(2)
  await card(page).nth(0).locator('.yes').click()
  await card(page).nth(1).locator('.no').click()
  await expect(card(page)).toHaveCount(2)
  await expect(submit).toHaveText('確定回答（2/2）')
  await expect(page.getByTestId('confirm-unpicked')).toHaveCount(0)
  expect(await noOverflow(page)).toBe(true)
  await submit.scrollIntoViewIfNeeded()
  // 不蓋住輸入框
  const bar = (await submit.boundingBox())!
  expect(bar.y + bar.height).toBeLessThanOrEqual((await page.locator('footer.inputbar').boundingBox())!.y + 1)
  await shot(page, `confirm-two-${proj}`)
  await submit.click()
  await idle(page)
  await expect(card(page)).toHaveCount(0)
  await money(page, '¥100')
})

test('只答一張：另一張寫明會作廢；用輸入框送出也帶上選好的', async ({ page }) => {
  const proj = test.info().project.name
  await start(page, spend(3000, '一支手錶'), spend(3050, '一台相機'))
  await card(page).nth(1).locator('.yes').click()
  await expect(page.getByTestId('confirm-submit')).toHaveText('確定回答（1/2）')
  await expect(card(page).nth(0).getByTestId('confirm-unpicked')).toContainText('作廢')
  // 再按一次取消、再選回來
  await card(page).nth(1).locator('.yes').click()
  await expect(page.getByTestId('confirm-submit')).toBeDisabled()
  await card(page).nth(1).locator('.yes').click()
  await shot(page, `confirm-one-of-two-${proj}`)
  await sendTurn(page, '先回家')
  await idle(page)
  await expect(card(page)).toHaveCount(0)
  await money(page, '¥50')
})
