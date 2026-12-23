// 真的動態（M9-feed）：小紅書、抖音、朋友圈滑兩頁、開貼文、按讚、留言、陌生私訊、收起時排進下一輪。假的 AI。
import { test, expect, startGame, sendTurn, openApp, deviceHome, devicePage, shot } from './fixtures'
import type { Page } from '@playwright/test'

/** 一份回覆給所有種類用：動態照 n 對列，留言與私訊只看 who、text */
const TEXTS = [
  '通勤裙實測第三天，坐一整天沒皺', '樓下咖啡店換了豆子，酸得我清醒', '下雨天就該請假，可惜我沒有假', '出租屋換了一盞燈，整個人都順眼了', '面試被問能不能熬夜，我笑了',
  '便利店的飯糰九點半後打折', '舊舞鞋開膠，纏著膠帶繼續跳', '室友半夜洗衣服怎麼開口', '第一份工資剛到就剩一半', '天台的風很大，晚霞是真的',
]
const PAGE = TEXTS.map((t, i) => JSON.stringify({ n: i + 1, who: `網友${i + 1}號`, text: t, tags: ['日常'], pic: ['cafe', 'room', 'rain', 'window', 'night'][i % 5], picText: '一角' })).join('\n')
const WAIT = JSON.stringify({ commands: [{ type: 'wait', params: { minutes: 14400, activity: '過了十天' } }] })

const d = (page: Page) => devicePage(page)
const button = (page: Page, name: string | RegExp) => d(page).getByRole('button', { name, exact: typeof name === 'string' })
const nav = (page: Page, id: string) => d(page).locator(`[data-testid="app-nav"][data-page="${id}"]`)
const cards = (page: Page) => d(page).getByTestId('card')
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
const asked = (page: Page) => page.evaluate(() => window.__LIC_E2E__!.calls!.filter((c) => c.task === 'crowd').length)
async function close(page: Page) {
  await page.getByTestId('device-close').click()
  await expect(page.getByTestId('device')).toHaveCount(0)
}
/** 按問一個值的那一顆 */
async function answer(page: Page, value: string) {
  const ask = d(page).getByTestId('device-ask')
  await ask.locator('input').fill(value)
  await ask.getByRole('button', { name: '確定' }).click()
}
/** 捲到底，等下一頁出來 */
async function nextPage(page: Page) {
  const before = await cards(page).count()
  await expect
    .poll(async () => {
      await cards(page).last().scrollIntoViewIfNeeded()
      return cards(page).count()
    }, { timeout: 20_000 })
    .toBeGreaterThan(before)
}

test('真的動態走一遍', async ({ page }) => {
  test.setTimeout(240_000)
  const proj = test.info().project.name
  await page.addInitScript(([p, w]) => {
    window.__LIC_E2E__ = { replies: { intent: [w as string, '{"commands":[]}'], narration: ['（正文）'], extraction: ['{"narrativeLine":"過日子","facts":[]}'], crowd: [p as string] }, seed: 3 }
  }, [PAGE, WAIT] as const)
  await startGame(page)

  // 開帳號、把粉絲改多一點，才會有人私訊
  await openApp(page, 'platform.app:xiaohongshu')
  await nav(page, 'me').click()
  await d(page).locator('[data-key="name"] input').fill('小滿日記')
  await button(page, '開帳號').click()
  await d(page).getByTestId('edit-toggle').click()
  await button(page, '改粉絲').click()
  await answer(page, '100000')
  await close(page)
  await sendTurn(page, '過兩天')

  // 小紅書推薦：兩頁
  await openApp(page, 'platform.app:xiaohongshu')
  await nav(page, 'home').click()
  await expect(cards(page).filter({ hasText: '通勤裙實測' }).first()).toBeVisible({ timeout: 15_000 })
  await shot(page, `real-xhs-${proj}`)
  await nextPage(page)
  expect(await noOverflow(page)).toBe(true)

  // 按讚、開貼文、留言
  const one = cards(page).filter({ hasText: '樓下咖啡店' }).first()
  await one.getByRole('button', { name: '讚', exact: true }).click()
  await expect(cards(page).filter({ hasText: '樓下咖啡店' }).first().getByRole('button', { name: /已讚|收回讚/ })).toBeVisible()
  await cards(page).filter({ hasText: '樓下咖啡店' }).first().click()
  await expect(d(page).getByTestId('comment').first()).toBeVisible({ timeout: 15_000 })
  // 寫出來的留言存回之後不會列兩遍
  const comments = () => d(page).getByTestId('comment').allInnerTexts()
  await expect.poll(async () => (await comments()).length).toBeGreaterThan(1)
  const unique = async () => {
    const all = await comments()
    return all.length === new Set(all).size
  }
  expect(await unique()).toBe(true)
  const before = await asked(page)
  const written = (await comments()).length
  await d(page).getByRole('textbox', { name: '留言' }).fill('下次帶我去')
  await button(page, '留言').click()
  await expect(d(page)).toContainText('下次帶我去')
  // 自己留言之後有要人回
  await expect.poll(() => asked(page)).toBeGreaterThan(before)
  // 回的兩則也只各出現一次（假 AI 回的字和前面的留言一樣，所以照則數看）
  await expect(d(page).getByTestId('comment')).toHaveCount(written + 3)
  await shot(page, `real-post-${proj}`)

  // 陌生私訊：打開才寫第一句，回一句直接到對話
  await d(page).getByTestId('device-up').click()
  await nav(page, 'dm').click()
  await button(page, /有人私訊你/).first().click()
  await expect(d(page).locator('.bubble').first()).toBeVisible({ timeout: 15_000 })
  // 寫好的第一句只出現一次（寫完之後對方有了名字）
  await expect(d(page).locator('.bubble')).toHaveCount(1)
  await shot(page, `real-dm-${proj}`)
  await d(page).locator('.chat input').fill('你好呀')
  await button(page, '傳送').click()
  // 回了之後不跑一輪：落在「訊息」的那個對話，看得到他的開場白與自己剛傳的
  await expect(d(page).locator('.bubble.me').filter({ hasText: '你好呀' })).toBeVisible({ timeout: 30_000 })
  await expect(d(page).getByTestId('device-title')).toHaveText('網友1號')
  await expect(d(page).getByTestId('bubble-them').first()).toBeVisible()
  await expect(page.getByTestId('first-command')).toContainText('網友1號')
  await shot(page, `real-dm-reply-${proj}`)

  // 抖音：一屏一則，兩頁
  await openApp(page, 'platform.app:douyin')
  await expect(d(page).getByTestId('cards')).toHaveAttribute('data-layout', 'reel')
  await expect.poll(() => cards(page).count(), { timeout: 20_000 }).toBeGreaterThan(3)
  await shot(page, `real-douyin-${proj}`)
  await nextPage(page)

  // 朋友圈
  await deviceHome(page)
  await d(page).page().getByTestId('device-app').filter({ hasText: '微信' }).click()
  await nav(page, 'circle').click()
  await expect(cards(page).first()).toBeVisible({ timeout: 20_000 })
  await cards(page).first().getByRole('button', { name: '讚', exact: true }).click()
  await shot(page, `real-circle-${proj}`)
  expect(await noOverflow(page)).toBe(true)
  expect(await asked(page)).toBeGreaterThan(4)

  // 收起手機：滑掉的時間排進下一輪
  await close(page)
  const staged = page.getByTestId('staged-command').filter({ hasText: '滑手機' })
  await expect(staged).toBeVisible()
  await shot(page, `real-staged-${proj}`)
  await sendTurn(page, '放下手機')
  await expect(staged).toHaveCount(0)
})
