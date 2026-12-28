// M1-calendar-ui 的驗收：時間帶星期、行事曆狀態群組、行程與提醒的變化行、存檔種子固定的擲骰（劇本模式）。
import { test, expect, startGame, sendTurn, useScript, saveAndReload, statusPanel, deviceHome, openApp, devicePage, closePanel, shot, type Script } from './fixtures'
import type { Page } from '@playwright/test'

const when = (page: Page) => statusPanel(page).getByTestId('now')
const cal = (page: Page) => devicePage(page)
const items = (page: Page) => cal(page).getByTestId('panel-row')
const secs = (page: Page) => cal(page).getByTestId('panel-section')
const openCal = (page: Page) => openApp(page, 'tab:calendar')
const lines = (page: Page) => page.getByTestId('change-line')
const undoBtn = (line: ReturnType<Page['locator']>) => line.getByRole('button', { name: '撤銷', exact: true })

const scriptA: Script = {
  intent: [
    '{"commands":[]}',
    '{"commands":[]}',
    '{"commands":[{"type":"wait","params":{"minutes":100,"activity":"等人"}}]}',
    '{"commands":[{"type":"wait","params":{"minutes":30,"activity":"過去商圈"}}]}',
    '{"commands":[{"type":"wait","params":{"minutes":60,"activity":"吃飯"}}]}',
  ],
  narration: ['測試正文。'],
  extraction: [
    '{"narrativeLine":"約了小魚","commands":[{"type":"add_calendar_entry","params":{"title":"和小魚在商圈見面","day":1,"time":"11:00","location":"商圈"}}]}',
    '{"narrativeLine":"約了牙醫","commands":[{"type":"add_calendar_entry","params":{"title":"看牙醫","day":2,"time":"10:00"}}]}',
    '{}',
  ],
}

test('行程與提醒：星期、行事曆群組、變化行、撤銷、提醒、存讀檔', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, scriptA)
  await startGame(page)

  // 1
  await expect(statusPanel(page).getByTestId('day-count')).toHaveText('第 1 天')
  await expect(when(page)).toHaveText('2025 年 9 月 1 日（週一）09:00')
  await deviceHome(page)
  await expect(page.getByTestId('device-date')).toContainText('2025 年 9 月 1 日')
  await openCal(page)
  await expect(cal(page)).toContainText('這兩週沒有排事情')
  await closePanel(page)

  // 2
  await sendTurn(page, '答應小魚')
  await expect(when(page)).toHaveText('2025 年 9 月 1 日（週一）09:05')
  await expect(page.locator('footer.meta')).toContainText('（週一，第 1 天）')
  const fishLine = lines(page).filter({ hasText: '行事曆：9/1（週一，第 1 天）11:00 和小魚在商圈見面' })
  await expect(fishLine).toHaveCount(1)
  await expect(undoBtn(fishLine)).toBeVisible()
  await openCal(page)
  await expect(items(page)).toHaveCount(1)
  const fish = items(page).filter({ hasText: '和小魚在商圈見面' })
  await expect(secs(page).first()).toContainText('今天')
  await expect(fish).toContainText('11:00–12:00')
  await expect(fish).toContainText('商圈')
  await shot(page, `calendar-2-${proj}`)
  await closePanel(page)

  // 3
  await sendTurn(page, '再約牙醫')
  await openCal(page)
  await expect(items(page)).toHaveCount(2)
  await expect(secs(page).nth(1)).toContainText('明天')
  await expect(secs(page).nth(1)).toContainText('10:00')
  await expect(secs(page).nth(1)).toContainText('看牙醫')
  await closePanel(page)
  const dentist = lines(page).filter({ hasText: '行事曆：9/2（週二，第 2 天）10:00 看牙醫' })
  await undoBtn(dentist).click()
  await expect(dentist).toContainText('已撤銷')
  await openCal(page)
  await expect(cal(page)).not.toContainText('看牙醫')
  await closePanel(page)

  // 4
  await sendTurn(page, '等一下')
  await expect(when(page)).toHaveText('2025 年 9 月 1 日（週一）10:50')
  const remind = lines(page).filter({ hasText: '提醒：和小魚在商圈見面（9/1（週一，第 1 天）11:00）' })
  await expect(remind).toHaveCount(1)
  await expect(undoBtn(remind)).toHaveCount(0)
  const calls = await page.evaluate(() => window.__LIC_E2E__!.calls!.filter((c) => c.task === 'narration').at(-1)!.user)
  expect(calls).toContain('行事曆提醒：第 1 天（週一）11:00 和小魚在商圈見面（商圈），還有 10 分鐘')
  await shot(page, `calendar-4-${proj}`)

  // 5
  await sendTurn(page, '過去')
  await expect(when(page)).toHaveText('2025 年 9 月 1 日（週一）11:20')
  await expect(page.getByTestId('changes-panel').last().getByTestId('change-line').filter({ hasText: '提醒：' })).toHaveCount(0)
  await openCal(page)
  await expect(items(page).filter({ hasText: '和小魚在商圈見面' })).toContainText('進行中')
  await closePanel(page)

  // 6
  await saveAndReload(page)
  await expect(when(page)).toHaveText('2025 年 9 月 1 日（週一）11:20')
  await openCal(page)
  await expect(items(page).filter({ hasText: '和小魚在商圈見面' })).toContainText('進行中')
  await closePanel(page)

  // 7
  await sendTurn(page, '吃飯')
  await expect(when(page)).toHaveText('2025 年 9 月 1 日（週一）12:20')
  await openCal(page)
  await expect(cal(page)).toContainText('這兩週沒有排事情')
})

test('手機版也打得開行事曆', async ({ page }) => {
  test.skip(test.info().project.name !== 'mobile', '只在手機版')
  await useScript(page, scriptA)
  await startGame(page)
  await sendTurn(page, '答應小魚')
  await openCal(page)
  await expect(secs(page).first()).toContainText('今天')
  await expect(items(page).filter({ hasText: '和小魚在商圈見面' })).toBeVisible()
  await expect(items(page).filter({ hasText: '11:00' })).toBeVisible()
  await shot(page, 'calendar-8-mobile')
})

test('亂數：存檔種子固定，重生成不重擲，重新判定重擲，同種子同結果', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, {
    intent: ['{"commands":[{"type":"try_luck","params":{}}]}'],
    narration: ['版本一。', '版本二。', '版本三。'],
    extraction: ['{}'],
  }, 7)
  await startGame(page)
  await sendTurn(page, '碰碰運氣')
  const luck = lines(page).filter({ hasText: /^碰運氣：擲出/ })
  const re = /^碰運氣：擲出 (\d+)（(成功|失敗)）$/
  const first = (await luck.first().innerText()).trim().split('\n')[0]!.trim()
  expect(first).toMatch(re)
  const n = first.match(re)![1]
  await expect(undoBtn(luck.first())).toHaveCount(0)
  await shot(page, `calendar-9-${proj}`)

  await page.getByRole('button', { name: '重生成' }).click()
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible()
  await expect(page.locator('.entry .body').last()).toContainText('版本二。')
  await expect(luck.first()).toContainText(`擲出 ${n}（`)

  await page.getByRole('button', { name: '重新判定' }).click()
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible()
  await expect(page.locator('.entry .body').last()).toContainText('版本三。')
  await expect(luck.first()).toContainText(/^碰運氣：擲出 \d+（/)
  await page.getByTestId('version-prev').click()
  await expect(luck.first()).toContainText(`擲出 ${n}（`)

  await page.reload()
  await startGame(page)
  await sendTurn(page, '碰碰運氣')
  await expect(luck.first()).toContainText(`擲出 ${n}（`)
})
