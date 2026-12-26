// 人物對話框的「作息」：看、改、調順序、清空（劇本模式，真的模組與內建作息）。
import { test, expect, startGame, useScript, sendTurn, shot } from './fixtures'
import type { Page } from '@playwright/test'

const NONE = '{"commands":[]}'
const dlg = (page: Page) => page.locator('dialog')
const routine = (page: Page) => dlg(page).getByTestId('person-routine')
const form = (page: Page) => dlg(page).getByTestId('person-form')
const slotPlace = (page: Page, i: number) => form(page).getByLabel(`作息第 ${i} 段的地點`)
const save = async (page: Page) => {
  await form(page).getByRole('button', { name: '儲存' }).click()
  await expect(form(page).getByTestId('person-error')).toHaveCount(0)
}

test('作息：內建的看得到，加、改、調順序、刪、清空都存得起來', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: [NONE], narration: ['（正文）'], extraction: ['{}'] }, undefined, { fixtures: false })
  await startGame(page)
  await sendTurn(page, '坐一會兒')
  await page.getByRole('button', { name: '人物', exact: true }).click()
  await dlg(page).locator('.people li', { hasText: '周以寧' }).click()
  await expect(routine(page)).toContainText('現在平常在：')
  await expect(routine(page)).toContainText('常駐地點：')
  const before = await routine(page).locator('li').count()
  expect(before).toBeGreaterThan(0)
  await shot(page, `routine-view-${proj}`)

  await dlg(page).getByTestId('edit-toggle').click()
  await form(page).getByRole('button', { name: '加一段作息' }).click()
  const n = before + 1
  await slotPlace(page, n).selectOption({ label: '大學' }).catch(() => slotPlace(page, n).selectOption({ index: 1 }))
  const added = await slotPlace(page, n).locator('option:checked').innerText()
  const item = form(page).locator('.sched .item').nth(n - 1)
  await item.getByLabel('週一').or(item.getByLabel('一', { exact: true })).first().check()
  // 移到最上面
  for (let i = n; i > 1; i--) await form(page).getByTitle(`作息第 ${i} 段往上移`).click()
  await expect(slotPlace(page, 1).locator('option:checked')).toHaveText(added)
  await form(page).getByTestId('routine-home').selectOption('')
  await shot(page, `routine-edit-${proj}`)
  expect(await dlg(page).locator('.body').evaluate((d) => d.scrollWidth - d.clientWidth)).toBeLessThanOrEqual(1)
  await save(page)
  await dlg(page).getByTestId('edit-toggle').click()
  await expect(routine(page).locator('li')).toHaveCount(n)
  await expect(routine(page).locator('li').first()).toContainText(added)
  await expect(routine(page)).toContainText('常駐地點：不固定')

  await dlg(page).getByTestId('edit-toggle').click()
  for (let i = n; i > 0; i--) await form(page).getByTitle(`刪除作息第 ${i} 段`).click()
  await save(page)
  await dlg(page).getByTestId('edit-toggle').click()
  await expect(routine(page)).toContainText('沒有固定作息')
  await expect(routine(page).locator('li')).toHaveCount(0)
})
