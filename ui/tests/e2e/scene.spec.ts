// M1-confirm-simplify-ui：萃取照正文記錄地點與時間，不做合理性審查（ADR 0007）。
import { test, expect, startGame, sendTurn, useScript, saveAndReload, statusPanel, statusTab, shot } from './fixtures'
import type { Page } from '@playwright/test'

const lines = (page: Page) => page.getByTestId('change-line')
const recordTitle = (page: Page) => page.locator('footer.meta .record').first().getAttribute('title')
const undoBtn = (line: ReturnType<Page['locator']>) => line.getByRole('button', { name: '撤銷', exact: true })

test('G 萃取照正文到了新地點、時間過了一下午', async ({ page }) => {
  await useScript(page, {
    intent: ['{"commands":[]}'],
    narration: ['你搭公車穿過半個城，在巷口的舊書店前下了車，一待就是一下午。'],
    extraction: ['{"narrativeLine":"逛舊書店","scene":{"location":"巷口的舊書店","description":"堆滿二手書的小店","time":"16:30"}}', '{}'],
  }, 1) // 固定種子：過一下午有機會收到主動傳來的訊息，會多一行
  await startGame(page)
  await statusTab(page, '其他')
  await sendTurn(page, '出門走走')
  await expect(statusPanel(page)).toContainText('巷口的舊書店')
  await expect(statusPanel(page)).not.toContainText('loc_n')
  await expect(statusPanel(page)).toContainText('2025 年 9 月 1 日（週一）16:30')
  await expect(statusPanel(page)).toContainText('66/100')
  await expect(lines(page)).toHaveCount(4)
  await expect(lines(page).nth(0)).toContainText('新地點：巷口的舊書店')
  await expect(lines(page).nth(1)).toContainText('來到巷口的舊書店')
  await expect(lines(page).nth(2)).toContainText('時間過了 7 小時 25 分鐘（現在 第 1 天（週一）16:30）')
  await expect(lines(page).nth(3)).toContainText('精力 -14')
  await expect(undoBtn(lines(page).nth(0))).toHaveCount(0)
  await expect(undoBtn(lines(page).nth(1))).toBeVisible()
  await expect(undoBtn(lines(page).nth(2))).toHaveCount(0)
  await expect(undoBtn(lines(page).nth(3))).toBeVisible()
  expect(await recordTitle(page)).toBe('[9/1（週一，第 1 天）16:30｜巷口的舊書店] 逛舊書店')
  await shot(page, `scene-new-place-${test.info().project.name}`)

  await undoBtn(lines(page).nth(1)).click()
  await expect(statusPanel(page)).toContainText('老小區合租房')
  expect(await recordTitle(page)).toBe('[9/1（週一，第 1 天）16:30｜老小區合租房] 逛舊書店')
  await expect(undoBtn(lines(page).nth(0))).toBeVisible()
  await expect(statusPanel(page)).toContainText('16:30')

  await undoBtn(lines(page).nth(0)).click()
  await expect(lines(page).nth(0)).toContainText('已撤銷')

  await saveAndReload(page)
  await expect(lines(page)).toHaveCount(4)
  await expect(lines(page).filter({ hasText: '已撤銷' })).toHaveCount(2)
  await expect(statusPanel(page)).toContainText('老小區合租房')
})

test('H 萃取寫的時間比這一輪開始還早：不記錄，只在檢視看得到', async ({ page }) => {
  await useScript(page, {
    intent: ['{"commands":[]}'],
    narration: ['你出了門。'],
    extraction: ['{"narrativeLine":"早上","scene":{"time":"08:00"}}', '{}'],
  })
  await startGame(page)
  await sendTurn(page, '出門')
  await expect(statusPanel(page)).toContainText('2025 年 9 月 1 日（週一）09:05')
  // 玩家沒有能做的：不列在本輪變化，除錯用的「檢視」看得到（ADR 0071）
  await expect(lines(page)).toHaveCount(0)
  await page.getByRole('button', { name: '檢視', exact: true }).click()
  await page.getByTestId('unlisted').locator('summary').click()
  await expect(page.getByTestId('unlisted')).toContainText('沒有記錄：時間：時間不能倒退（正文寫的是 08:00，這段正文從 09:05 開始）')
  await shot(page, `inspect-unlisted-${test.info().project.name}`)
})
