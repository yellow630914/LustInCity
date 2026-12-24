// 交易紀錄的「退掉這一筆」（06 章 §2.5）：打開「編輯」才有按鈕；退掉餘額回來、標「已退」，取消退款改回去。假的 AI、真的模組。
import type { Locator } from '@playwright/test'
import { test, expect, useScript, startGame, sendTurn, openPanel, showSection, shot } from './fixtures'

const SPEND = JSON.stringify({ narrativeLine: '請客', commands: [
  { type: 'spend', params: { amount: 100, what: '請同事們喝手搖飲料', account: 'bank' } },
  // 沒說怎麼給的收入多一顆「改帳戶」：兩顆按鈕的那一列也要放得下
  { type: 'earn', params: { amount: 30, what: '幫樓下早餐店老闆娘顧攤的辛苦錢' } },
] })

/** 按鈕都在列的框裡，名目沒有被擠成一格一個字 */
async function fits(row: Locator) {
  const box = (await row.boundingBox())!
  for (const b of await row.getByTestId('panel-button').all()) {
    const btn = (await b.boundingBox())!
    expect(btn.x + btn.width).toBeLessThanOrEqual(box.x + box.width + 0.5)
  }
  expect((await row.locator('.plabel').boundingBox())!.width).toBeGreaterThan(box.width / 3)
}

test('手機帳務：打開「編輯」退掉一筆，餘額回來、標已退；再取消退款', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: ['{"commands":[]}'], narration: ['（正文）'], extraction: [SPEND] })
  await startGame(page)
  await sendTurn(page, '請客')
  const panel = await openPanel(page, 'economy.finance')
  const bank = panel.getByTestId('panel-row').filter({ has: page.locator('.plabel', { hasText: '銀行卡' }) }).first()
  const tx = panel.getByTestId('panel-row').filter({ hasText: '手搖飲料' })
  // 明細是收起來的一節：裝置裡點進去，看餘額要返回
  const recent = () => showSection(page, 'recent')
  const balance = async (amount: string) => {
    await page.getByRole('button', { name: '‹ 返回' }).click()
    await expect(bank).toContainText(amount)
    await recent()
  }
  await expect(bank).toContainText('¥2,550')
  await recent()
  await expect(tx).toBeVisible()
  await expect(tx.getByTestId('panel-button')).toHaveCount(0)
  await shot(page, `refund-closed-${proj}`)

  await panel.getByTestId('edit-toggle').click()
  await expect(tx.getByTestId('panel-button')).toHaveText('退掉這一筆')
  await fits(tx)
  const two = panel.getByTestId('panel-row').filter({ hasText: '辛苦錢' })
  await expect(two.getByTestId('panel-button')).toHaveText(['改帳戶', '退掉這一筆'])
  await fits(two)
  await shot(page, `refund-edit-${proj}`)
  await tx.getByTestId('panel-button').click()
  await expect(tx).toContainText('已退')
  await expect(tx.getByTestId('panel-button')).toHaveText('取消退款')
  await fits(tx)
  await shot(page, `refund-done-${proj}`)
  await balance('¥2,650')
  // 換頁之後「編輯」是關的
  await panel.getByTestId('edit-toggle').click()

  await tx.getByTestId('panel-button').click()
  await expect(tx).not.toContainText('已退')
  await expect(tx.getByTestId('panel-button')).toHaveText('退掉這一筆')
  await balance('¥2,550')
})
