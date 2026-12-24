// 固定收入：正文說好了直接記並通知、面板的表、本輪變化裡不能撤銷的理由。假的 AI。
import { test, expect, startGame, sendTurn, saveAndReload, useScript, openPanel, shot } from './fixtures'
import type { Page } from '@playwright/test'

const extraction = (x: object) => JSON.stringify({ narrativeLine: '談好了一件事', facts: [], ...x })
const lines = (page: Page) => page.getByTestId('change-line')

test('正文說好固定收入：直接記下並通知，面板看得到', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: ['{"commands":[]}'], narration: ['（正文）'], extraction: [extraction({ commands: [{ type: 'add_income', params: { name: '陳先生的生活費', amount: 3000, every: 'month', dueDay: 15 } }] })] })
  await startGame(page)
  await sendTurn(page, '和他談')
  const notice = page.getByTestId('sign-notice')
  await expect(notice).toContainText('這一輪發生了：')
  await expect(notice).toContainText('陳先生的生活費')
  await expect(notice).toContainText('3,000')
  await expect(lines(page).filter({ hasText: '陳先生的生活費' })).toHaveCount(1)
  await shot(page, `income-notice-${proj}`)
  await saveAndReload(page)
  await expect(notice).toContainText('陳先生的生活費')
  const panel = await openPanel(page, 'economy.finance')
  await expect(panel).toContainText('陳先生的生活費')
})

test('面板加一筆固定收入：一張表，幾號不填也可以', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: ['{"commands":[]}'], narration: ['（正文）'], extraction: ['{}'] })
  await startGame(page)
  const panel = await openPanel(page, 'economy.finance')
  await panel.getByTestId('edit-toggle').click()
  await panel.getByRole('button', { name: '加一筆固定收入', exact: true }).click()
  const form = panel.getByTestId('panel-form')
  await form.getByRole('button', { name: '確定' }).click()
  await expect(panel.getByTestId('panel-refused')).toHaveText('缺少名稱')
  await form.locator('[data-key="name"] input').fill('老顧的贊助')
  await form.locator('[data-key="amount"] input').fill('3500')
  // 「每月幾號」只有每月才問
  await expect(form.locator('[data-key="dueDay"]')).toBeVisible()
  await form.getByRole('button', { name: '每週' }).click()
  await expect(form.locator('[data-key="dueDay"]')).toHaveCount(0)
  await form.scrollIntoViewIfNeeded()
  await shot(page, `income-form-${proj}`)
  await form.getByRole('button', { name: '確定' }).click()
  await expect(form).toHaveCount(0)
  await expect(panel).toContainText('老顧的贊助')
  await expect(panel).toContainText('3,500')
})

test('不能撤銷的理由寫在那一行', async ({ page }) => {
  const add = { type: 'add_income', params: { name: '房間分租', price: 800, count: 1, every: 'month', dueDay: 5 } }
  await useScript(page, {
    intent: ['{"commands":[]}'],
    narration: ['（正文）'],
    extraction: [extraction({ commands: [add] }), extraction({ commands: [{ type: 'end_income', params: { income: '房間分租' } }, { ...add, params: { ...add.params, price: 900 } }] })],
  })
  await startGame(page)
  await sendTurn(page, '分租出去')
  await sendTurn(page, '換一個房客')
  // 理由收著，點那一行的「不能單獨撤」才出現
  const row = page.getByTestId('change-line').filter({ has: page.getByTestId('undo-why-toggle') }).filter({ hasText: '房間分租' }).last()
  await row.getByTestId('undo-why-toggle').click()
  await expect(row.getByTestId('undo-why')).toContainText('已經有同名的固定收入')
})
