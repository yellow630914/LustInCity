// 平台那一類的畫面（M9 介面）：卡片、貼文與留言、表單、數字、尺度條、群、邊寫邊出與失敗。
// 用介面的範例資料（src/e2e/feedDemo.ts）與假的 AI；引擎的平台、相簿接上後改用真的模組。
import { test, expect, startGame, openApp, devicePage, deviceHome, shot, quickSave, loadSave } from './fixtures'
import type { Page } from '@playwright/test'

const APP = 'uidemo.app'
const line = (who: string, text: string, extra = '') => `{"who":"${who}","text":"${text}"${extra}}`
const PAGE1 = [
  line('喬安的衣櫃', '通勤穿搭第 47 天。這條裙子坐下不會皺。', ',"scene":"mirror"'),
  line('橙子汽水', '四季商場這家的海鹽拿鐵，好喝到想跟老闆結婚。', ',"scene":"cafe"'),
  line('鹿鳴', '下雨天就該請假。可惜我沒有假。'),
  line('陸遲', '約拍返圖。今天的光很給面子。', ',"scene":"window"'),
  line('白桃烏龍', '獨居女生的房間改造，全部加起來不到六百。', ',"scene":"room"'),
  line('沈知微', '解約了。押金沒退，但覺得天特別寬。', ',"scene":"sunset"'),
  line('老趙很忙', '樓下在施工，整層都在抖。'),
].join('\n')
const COMMENTS = [line('橙子汽水', '好美……這光絕了'), line('鹿鳴', '在哪拍的呀'), line('陸遲', '每天就等你更新')].join('\n')
const REFUSAL = '抱歉，這一段我寫不了。\n（模型自己說的一段話，原樣顯示）'

async function start(page: Page, crowd: string[], delay = 0) {
  await page.addInitScript(([c, d]) => {
    window.__LIC_E2E__ = { replies: { intent: ['{"commands":[]}'], narration: ['（正文）'], extraction: ['{}'], crowd: c as string[] }, fixtures: 'feed', crowdDelay: d as number }
  }, [crowd, delay] as const)
  await startGame(page)
}
const cards = (page: Page) => devicePage(page).getByTestId('card')
const placeholders = (page: Page) => devicePage(page).getByTestId('placeholder')
const nav = (page: Page, id: string) => devicePage(page).locator(`[data-testid="app-nav"][data-page="${id}"]`)
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)

test('推薦：先有寫好的，之後一則一則出現；按讚、看留言、回一句、退回來還在', async ({ page }) => {
  const proj = test.info().project.name
  await start(page, [PAGE1, COMMENTS], 400)
  await openApp(page, APP)
  await expect(cards(page)).toHaveCount(4)
  await expect(placeholders(page).first()).toBeVisible()
  await shot(page, `feed-loading-${proj}`)
  await expect(cards(page)).toHaveCount(11, { timeout: 15_000 })
  await expect(placeholders(page)).toHaveCount(0)
  // 圖說是圖下面的一般文字，不疊在插畫上
  const pic = devicePage(page).getByTestId('pic').first()
  const art = (await pic.locator('.frame').boundingBox())!
  const cap = (await pic.getByTestId('pic-cap').boundingBox())!
  expect(cap.y).toBeGreaterThanOrEqual(art.y + art.height - 0.5)
  await shot(page, `feed-rec-${proj}`)
  expect(await noOverflow(page)).toBe(true)

  const first = cards(page).filter({ hasText: '海鹽拿鐵' })
  await first.getByRole('button', { name: '讚', exact: true }).click()
  await expect(first.getByRole('button', { name: '收回讚' })).toBeVisible()
  await first.click()
  await expect(devicePage(page).getByTestId('comment')).toHaveCount(3, { timeout: 15_000 })
  await devicePage(page).getByLabel('說點什麼').fill('下次帶我去')
  await devicePage(page).getByRole('button', { name: '留言', exact: true }).click()
  await expect(devicePage(page).getByTestId('comment').last()).toContainText('下次帶我去')
  await shot(page, `feed-post-${proj}`)
  await devicePage(page).getByTestId('device-up').click()
  await expect(cards(page)).toHaveCount(11)
  await expect(cards(page).filter({ hasText: '海鹽拿鐵' }).getByRole('button', { name: '收回讚' })).toBeVisible()
})

test('按過讚的路人貼文存進這一局：讀檔後還在', async ({ page }) => {
  await start(page, [PAGE1])
  await openApp(page, APP)
  await expect(cards(page)).toHaveCount(11, { timeout: 15_000 })
  const mine = cards(page).filter({ hasText: '海鹽拿鐵' })
  await mine.getByRole('button', { name: '讚', exact: true }).click()
  await expect(mine.getByRole('button', { name: '收回讚' })).toBeVisible()
  await page.getByTestId('device-close').click()
  await quickSave(page)
  // 存檔是非同步的：看到「已快速存檔」才重新整理
  await expect(page.getByText('已快速存檔')).toBeVisible()
  await page.reload()
  await loadSave(page)
  // 讓新的一頁先不要回來：畫面上只有存在這一局裡的
  await page.evaluate(() => (window.__LIC_E2E__!.hold = ['crowd']))
  await openApp(page, APP)
  await expect(cards(page).filter({ hasText: '海鹽拿鐵' }).getByRole('button', { name: '收回讚' })).toBeVisible()
})

test('寫不出來：原文照樣顯示，再試一次成功', async ({ page }) => {
  const proj = test.info().project.name
  await start(page, [REFUSAL, PAGE1])
  await openApp(page, APP)
  await expect(devicePage(page).getByTestId('crowd-reason')).toHaveText(REFUSAL)
  await expect(cards(page)).toHaveCount(4)
  await expect(placeholders(page)).toHaveCount(0)
  await devicePage(page).getByTestId('crowd-fail').scrollIntoViewIfNeeded()
  await shot(page, `feed-fail-${proj}`)
  await devicePage(page).getByTestId('crowd-retry').click()
  await expect(cards(page)).toHaveCount(11)
  await expect(devicePage(page).getByTestId('crowd-fail')).toHaveCount(0)
})

test('其他版面：清單、房間、一屏一則、我的頁面、發文、群', async ({ page }) => {
  const proj = test.info().project.name
  await start(page, ['', '', line('', '今天的光很好，出門走走'), line('白桃', '好看欸')])
  await openApp(page, APP)
  const tabs = devicePage(page).getByTestId('app-tab')
  await tabs.filter({ hasText: '關注' }).click()
  await expect(devicePage(page).getByTestId('cards-end')).toHaveText('沒有更新的了')
  await shot(page, `feed-follow-${proj}`)
  await tabs.filter({ hasText: '直播中' }).click()
  await expect(cards(page)).toHaveCount(4)
  await shot(page, `feed-live-${proj}`)

  await nav(page, 'video').click()
  await expect(devicePage(page).getByTestId('cards')).toHaveAttribute('data-layout', 'reel')
  await shot(page, `feed-reel-${proj}`)

  await nav(page, 'me').click()
  await expect(devicePage(page).getByTestId('profile')).toContainText('3,260')
  await expect(devicePage(page).getByTestId('gauge-now')).toBeVisible()
  await expect(devicePage(page).getByTestId('numbers')).toContainText('5,212')
  await shot(page, `feed-me-${proj}`)
  await expect(devicePage(page).getByRole('button', { name: '改名' })).toHaveCount(0)
  await devicePage(page).getByTestId('edit-toggle').click()
  await expect(devicePage(page).getByRole('button', { name: '改名' })).toBeVisible()

  await nav(page, 'me').click()
  await deviceHome(page)
  await openApp(page, APP)
  await nav(page, 'compose').click()
  await devicePage(page).locator('[data-value="日常"]').click()
  await devicePage(page).getByTestId('form-preview').click()
  await expect(devicePage(page).getByLabel('文案')).toHaveValue('今天的光很好，出門走走')
  // 寫到一半退出去，草稿還在
  await devicePage(page).getByTestId('device-up').click()
  await nav(page, 'compose').click()
  await expect(devicePage(page).getByLabel('文案')).toHaveValue('今天的光很好，出門走走')
  await shot(page, `feed-compose-${proj}`)

  await devicePage(page).getByTestId('device-up').click()
  await nav(page, 'group').click()
  await devicePage(page).locator('form input').fill('今天拍了新的')
  await devicePage(page).locator('form input').press('Enter')
  await expect(devicePage(page).getByTestId('bubble-them').filter({ hasText: '好看欸' })).toHaveCount(1)
  await expect(devicePage(page).getByTestId('bubble-me')).toHaveText('今天拍了新的')
  await expect(page.getByTestId('device').getByText('白桃').first()).toBeVisible()
  await shot(page, `feed-group-${proj}`)
  expect(await noOverflow(page)).toBe(true)
})

test('收起手機的小標籤', async ({ page }) => {
  await start(page, [PAGE1])
  await openApp(page, APP)
  await expect(cards(page)).toHaveCount(11)
  await page.getByTestId('device-close').click()
  await expect(page.getByText('滑手機 25 分鐘')).toBeVisible()
})
