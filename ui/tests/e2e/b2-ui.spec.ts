// 第二批 B 組的畫面問題：AI-86 停在最上面、AI-20 朋友圈順序、AI-75 追蹤按鈕被切掉。假的 AI。
import { test, expect, startGame, sendTurn, useScript, saveAndReload, openApp, deviceHome, devicePage, shot } from './fixtures'
import type { Page } from '@playwright/test'

const d = (page: Page) => devicePage(page)
const nav = (page: Page, id: string) => d(page).locator(`[data-testid="app-nav"][data-page="${id}"]`)
const cards = (page: Page) => d(page).getByTestId('card')
const close = async (page: Page) => {
  await page.getByTestId('device-close').click()
  await expect(page.getByTestId('device')).toHaveCount(0)
}
const fromBottom = (page: Page) => page.locator('main.story').evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight)

test('AI-86：切頁回來、重新整理後停在最後一輪', async ({ page }) => {
  const proj = test.info().project.name
  const long = Array.from({ length: 30 }, (_, i) => `第 ${i + 1} 段，窗外的車聲一陣一陣。`).join('\n\n')
  await useScript(page, { intent: ['{"commands":[]}'], narration: [long], extraction: ['{}'] })
  await startGame(page)
  await sendTurn(page, '發呆')
  await sendTurn(page, '繼續發呆')
  await expect.poll(() => fromBottom(page)).toBeLessThan(3)
  await page.getByRole('button', { name: '世界書' }).click()
  await page.locator('.topbar').getByRole('button', { name: '遊戲', exact: true }).click()
  await expect.poll(() => fromBottom(page)).toBeLessThan(3)
  await saveAndReload(page)
  await expect.poll(() => fromBottom(page)).toBeLessThan(3)
  await shot(page, `b2-resume-${proj}`)
})

const page1 = (texts: string[], extra: Record<string, unknown> = {}) =>
  texts.map((t, i) => JSON.stringify({ n: i + 1, who: `網友${i + 1}號`, text: t, tags: ['日常'], pic: 'room', picText: '一角', ...extra })).join('\n')
const wait = (days: number) => JSON.stringify({ commands: [{ type: 'wait', params: { minutes: days * 1440, activity: `過了${days}天` } }] })

test('AI-20：朋友圈照時間排，剛寫好的新動態在自己舊的那一則上面', async ({ page }) => {
  test.setTimeout(120_000)
  const proj = test.info().project.name
  const fresh = page1(Array.from({ length: 12 }, (_, i) => `新的動態${i + 1}`))
  // 固定種子：認識的人發不發動態是擲骰的，這一局只認識一個人，隨機種子約有 15% 十天裡一則都沒有
  await useScript(page, { intent: [wait(10), '{"commands":[]}'], narration: ['（正文）'], extraction: ['{}'], crowd: [fresh] }, 1)
  await startGame(page)
  const openCircle = async () => {
    await page.getByTestId('device-tool').first().click()
    await deviceHome(page)
    await page.getByTestId('device-app').filter({ hasText: '微信' }).click()
    await nav(page, 'circle').click()
  }
  // 第一天自己發一則
  await openCircle()
  await d(page).getByRole('button', { name: '發一則' }).click()
  await d(page).getByTestId('app-form').locator('textarea').fill('第一天的我')
  await d(page).getByTestId('app-form').locator('button[type="submit"]').click()
  await close(page)
  await sendTurn(page, '過十天')
  await openCircle()
  await expect(cards(page).filter({ hasText: '新的動態' })).not.toHaveCount(0)
  await expect(d(page).getByTestId('placeholder')).toHaveCount(0)
  await expect(cards(page).first()).toContainText('新的動態')
  await expect(cards(page).last()).toContainText('第一天的我')
  await shot(page, `b2-circle-${proj}`)
})

test('AI-75：標籤與名字很長的卡片，按鈕不超出卡片', async ({ page }) => {
  const proj = test.info().project.name
  const rows = page1(Array.from({ length: 10 }, (_, i) => `今天的晚飯${i + 1}`), { who: '小滿的廚房筆記本日記', tags: ['存錢生活紀錄', '上班族的晚餐', '家常菜做法'] })
  await useScript(page, { intent: ['{"commands":[]}'], narration: ['（正文）'], extraction: ['{}'], crowd: [rows] })
  await startGame(page)
  await openApp(page, 'platform.app:xiaohongshu')
  await nav(page, 'home').click()
  await expect(cards(page).filter({ hasText: '今天的晚飯' }).first()).toBeVisible()
  await expect(d(page).getByTestId('placeholder')).toHaveCount(0)
  const outside = await cards(page).evaluateAll((all) => all.flatMap((c) => {
    const right = c.getBoundingClientRect().right
    return [...c.querySelectorAll('.meta button, .by, .tags')].filter((e) => e.getBoundingClientRect().right > right + 0.5).map((e) => e.textContent)
  }))
  expect(outside).toEqual([])
  await cards(page).filter({ hasText: '今天的晚飯' }).nth(1).scrollIntoViewIfNeeded()
  await shot(page, `b2-follow-${proj}`)
})
