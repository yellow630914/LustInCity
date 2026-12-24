// 本輪變化裡和固定收入有關的兩種行：沒有記錄的重大決定（填好的表，按了才記）、不能撤銷的理由。假的 AI。
import { test, expect, startGame, sendTurn, saveAndReload, useScript, openPanel, shot } from './fixtures'
import type { Page } from '@playwright/test'

const extraction = (x: object) => JSON.stringify({ narrativeLine: '談好了一件事', facts: [], ...x })
const lines = (page: Page) => page.getByTestId('change-line')

// 等 story-decides §3（固定收入直接記、面板一張表）合併後改寫：舊的「未記錄」附表已經沒有了
test.fixme('記成固定收入：展開、改金額、確定，銀行多一筆', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: ['{"commands":[]}'], narration: ['（正文）'], extraction: [extraction({ majorDecisions: ['陳先生答應每個月給主角三千元生活費'] })] })
  await startGame(page)
  await sendTurn(page, '和他談')
  const line = lines(page).filter({ hasText: '三千元' })
  await line.getByRole('button', { name: '記成固定收入' }).click()
  const form = page.getByTestId('decision-form')
  await form.locator('[data-key="name"] input').fill('陳先生的生活費')
  await form.locator('[data-key="amount"] input').fill('3500')
  await form.scrollIntoViewIfNeeded()
  await shot(page, `decision-form-${proj}`)
  await form.getByRole('button', { name: '確定' }).click()
  await expect(line.getByTestId('decision-noted')).toHaveText('記好了')
  await expect(form).toHaveCount(0)
  await expect(line.getByRole('button', { name: '記成固定收入' })).toHaveCount(0)
  await expect(lines(page).filter({ hasText: '陳先生的生活費' })).toContainText('3,500')
  await saveAndReload(page)
  await expect(lines(page).filter({ hasText: '三千元' }).getByRole('button', { name: '記成固定收入' })).toHaveCount(0)
  await openPanel(page, 'economy.finance')
  await expect(page.locator('body')).toContainText('陳先生的生活費')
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
  await expect(page.getByTestId('undo-why')).toContainText('已經有同名的固定收入')
})
