// 手機的列表：名字、預覽、名目再長，右邊的時間、未讀數與按鈕都要完整留在畫面裡。假的 AI、真的模組。
import type { Page } from '@playwright/test'
import { test, expect, useScript, startGame, sendTurn, openApp, openPanel, showSection, devicePage, shot } from './fixtures'

const LONG = '歐陽司徒慕容瑾瑜房屋租賃顧問小姐姐'
const TALK = '房東說這週末要來看水管，如果你在家的話麻煩幫忙開個門，順便把上個月的電費單據找出來給他看一下'
const EXTRACT = JSON.stringify({
  narrativeLine: '認識了新的人',
  characters: [{ new: true, name: LONG, age: 25, description: '房仲', role: 'present' }],
  commands: [
    { type: 'add_contact', params: { person: LONG } },
    { type: 'npc_message', params: { from: 'roommate_zhou', reason: '問你晚上回不回來吃飯' } },
    { type: 'add_calendar_entry', params: { title: TALK, day: 2, time: '10:00', minutes: 60, location: LONG, remind: 30 } },
    { type: 'spend', params: { amount: 100, what: TALK.slice(0, 40), account: 'bank' } },
  ],
})

/** 裝置裡看得到的東西沒有一個超出右緣（自己會左右捲的分頁列不算） */
async function inside(page: Page) {
  const out = await page.getByTestId('device').evaluate((root) => {
    const right = root.getBoundingClientRect().right
    return [...root.querySelectorAll<HTMLElement>('*')]
      .filter((e) => !e.closest('.tabs, .page.under') && e.getClientRects().length && e.getBoundingClientRect().right > right + 0.5)
      .map((e) => `${e.tagName}.${e.className} ${e.textContent?.slice(0, 20)}`)
  })
  expect(out).toEqual([])
}

test('長名字、長預覽：對話列表的時間與未讀數完整在列內；通知、聯絡人、帳務、行事曆也一樣', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: ['{"commands":[]}'], narration: ['（正文）'], extraction: [EXTRACT, '{}'], crowd: [JSON.stringify({ text: TALK })] }, 1, { fixtures: false })
  await startGame(page)
  await sendTurn(page, '認識一下')
  await openApp(page, 'phone.messages:main')
  const rows = devicePage(page).getByTestId('device-row')
  // 傳一則給長名字的那位：列上有長預覽與時間
  const long = rows.filter({ hasText: LONG })
  await long.locator('.main').click()
  await devicePage(page).locator('form input').fill(TALK)
  await devicePage(page).locator('form input').press('Enter')
  await expect(devicePage(page).getByTestId('bubble-them')).toHaveCount(1)
  await inside(page)
  await page.getByTestId('device-up').click()

  for (const row of [long, rows.filter({ hasText: '周以寧' })]) {
    const box = (await row.boundingBox())!
    const parts = row.locator('.side, .badge')
    await expect(parts.first()).toBeVisible()
    for (const p of await parts.all()) {
      const b = (await p.boundingBox())!
      expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width + 0.5)
      const screen = (await devicePage(page).boundingBox())!
      expect(b.x + b.width).toBeLessThanOrEqual(screen.x + screen.width + 0.5)
    }
  }
  await expect(rows.filter({ hasText: '周以寧' }).getByTestId('device-row-badge')).toBeVisible()
  await inside(page)
  await shot(page, `rows-messages-${proj}`)

  // 聯絡人頁
  await long.locator('.main').click()
  await devicePage(page).locator('[data-testid="device-person"], .headend .who').first().click()
  await inside(page)
  await shot(page, `rows-contact-${proj}`)

  // 通知
  await page.getByTestId('device-shade-toggle').click()
  await inside(page)
  await shot(page, `rows-notices-${proj}`)
  await page.getByTestId('device-shade-toggle').click()

  // 帳務（名目很長的一筆）
  await page.getByTestId('device-home').click()
  await openPanel(page, 'economy.finance')
  await inside(page)
  await showSection(page, 'recent')
  await devicePage(page).getByTestId('edit-toggle').click()
  await inside(page)
  await shot(page, `rows-finance-${proj}`)

  // 行事曆
  await page.getByTestId('device-home').click()
  await openApp(page, 'tab:calendar')
  await expect(devicePage(page)).toContainText(TALK.slice(0, 12))
  await inside(page)
  await shot(page, `rows-calendar-${proj}`)
})
