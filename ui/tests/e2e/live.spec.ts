// 直播的場景畫面（M9-ui-live）：開播、一段一段播、聊天室、下播結算、快速播、看別人直播。真的直播模組，假的 AI。
import { test, expect, startGame, sendTurn, openApp, devicePage, shot } from './fixtures'
import type { Page } from '@playwright/test'

const LINES = [
  '{"n":1,"who":"路人甲","text":"晚安呀"}',
  '{"n":2,"who":"路人乙","text":"今天好早"}',
  '{"n":3,"who":"路人丙","text":"第一次來"}',
  '{"n":4,"who":"路人丁","text":"聲音好聽"}',
  '{"n":5,"who":"路人戊","text":"唱一首"}',
].join('\n')
const BODY = '燈亮了。\n> 阿凱88：晚安\n她笑了笑。'

async function start(page: Page, opts: { crowd?: string[]; intent?: string[]; narration?: string[] } = {}) {
  await page.addInitScript((o) => {
    window.__LIC_E2E__ = { replies: { intent: o.intent, narration: o.narration, extraction: ['{"narrativeLine":"直播","commands":[],"facts":[]}'], crowd: o.crowd }, seed: 3 }
  }, { intent: opts.intent ?? ['{"commands":[]}'], narration: opts.narration ?? [BODY], crowd: opts.crowd ?? [LINES] })
  await startGame(page)
}

const d = (page: Page) => devicePage(page)
const nav = (page: Page, id: string) => d(page).locator(`[data-testid="app-nav"][data-page="${id}"]`)
const stage = (page: Page) => page.getByTestId('scene-stage')
const lines = (page: Page) => page.getByTestId('side-line')
const stat = (page: Page, label: string) => stage(page).locator(`[data-testid="stage-stat"][data-label="${label}"] b`)
const hold = (page: Page, tasks: string[]) => page.evaluate((t) => (window.__LIC_E2E__!.hold = t), tasks)
const send = async (page: Page, text: string) => {
  await sendTurn(page, text)
  const all = page.getByTestId('side-all')
  if (await all.count()) await all.click()
}
const money = (s: string) => Number(s.replace(/[^\d]/g, ''))
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)

async function openLivePage(page: Page) {
  // 抖音一打開就在首頁要動態：先卡住，不吃掉劇本裡給聊天室的回覆
  await hold(page, ['crowd'])
  await openApp(page, 'platform.app:douyin')
  await nav(page, 'me').click()
  await hold(page, [])
  await d(page).locator('[data-key="name"] input').fill('小滿')
  await d(page).getByRole('button', { name: '開帳號' }).click()
  await nav(page, 'live').click()
  await expect(d(page).getByTestId('app-form')).toBeVisible()
}

async function goLive(page: Page, quick = 0) {
  await openLivePage(page)
  if (quick) {
    await d(page).getByRole('button', { name: '快速播', exact: true }).click()
    await d(page).locator('[data-key="segments"] input').fill(String(quick))
  }
  await d(page).getByRole('button', { name: '開始直播' }).click()
  await expect(stage(page)).toBeVisible()
  // 裝置收起來
  await expect(page.getByTestId('device')).toHaveCount(0)
}

async function allLines(page: Page) {
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible()
  const all = page.getByTestId('side-all')
  if (await all.count()) await all.click()
}

test('開播、兩段、下播：分隔線、聊天室、引用的留言、結算', async ({ page }) => {
  test.setTimeout(120_000)
  const proj = test.info().project.name
  await start(page)
  await goLive(page)
  await allLines(page)
  await expect(page.getByTestId('segment')).toHaveCount(1)
  await expect(page.getByTestId('quote').first()).toContainText('晚安')
  await expect(lines(page).filter({ hasText: '晚安呀' })).toHaveCount(1)
  await expect(lines(page).filter({ hasText: '阿凱88' })).toHaveCount(1)
  const first = await lines(page).count()
  expect(first).toBeGreaterThan(5)
  await shot(page, `live-stage-${proj}`)

  await send(page, '唱一首歌')
  await expect(page.getByTestId('segment')).toHaveCount(2)
  expect(await lines(page).count()).toBeGreaterThan(first)
  expect(await noOverflow(page)).toBe(true)

  // 按暱稱放進輸入框
  await page.getByTestId('side-feed').getByRole('button', { name: '路人甲' }).first().click()
  await expect(page.locator('footer.inputbar textarea')).toHaveValue('回路人甲：')
  await page.locator('footer.inputbar textarea').fill('')

  await stage(page).getByRole('button', { name: '下播' }).click()
  await expect(page.getByTestId('settlement')).toBeVisible()
  await expect(page.getByTestId('settle-row')).toHaveCount(2)
  const tips = await page.getByTestId('settle-line').locator('em').allInnerTexts()
  expect(tips.length).toBeGreaterThan(0)
  await expect(stat(page, '本場打賞')).toHaveAttribute('data-value', String(tips.reduce((n, t) => n + money(t), 0)))
  await shot(page, `live-settle-${proj}`)
  await page.getByRole('button', { name: '回到故事' }).click()
  await expect(stage(page)).toHaveCount(0)
  await expect(page.locator('main.story .entry').first()).toBeVisible()
})

test('正文寫完前聊天室不動；下一步送出時剩下的立刻全部出現', async ({ page }) => {
  await start(page)
  await openLivePage(page)
  await hold(page, ['narration'])
  await d(page).getByRole('button', { name: '開始直播' }).click()
  await expect(stage(page)).toBeVisible()
  await expect(lines(page)).toHaveCount(0)
  await hold(page, [])
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible()
  await expect(lines(page).first()).toBeVisible()
  // 還沒跳完就送出下一步
  await expect(page.getByTestId('side-all')).toBeVisible()
  const before = await lines(page).count()
  await hold(page, ['narration'])
  await page.locator('footer.inputbar textarea').fill('繼續')
  await page.getByRole('button', { name: '送出' }).click()
  await expect(page.getByTestId('side-all')).toHaveCount(0)
  expect(await lines(page).count()).toBeGreaterThan(before)
  await hold(page, [])
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible()
})

test('聊天室沒寫出來：打賞照跳、原因、再試一次；重生成換新；版面切換', async ({ page }) => {
  const proj = test.info().project.name
  await start(page, { crowd: ['抱歉，這個我不能寫。', LINES, LINES] })
  await goLive(page)
  await allLines(page)
  const fail = page.getByTestId('side-fail')
  await expect(fail).toContainText('這個我不能寫')
  await expect(lines(page).filter({ hasText: '晚安呀' })).toHaveCount(0)
  await shot(page, `live-fail-${proj}`)
  await fail.getByTestId('crowd-retry').click()
  await expect(fail).toHaveCount(0)
  await allLines(page)
  await expect(lines(page).filter({ hasText: '晚安呀' })).toHaveCount(1)
  const count = await lines(page).count()

  await stage(page).getByRole('button', { name: '重生成' }).click()
  await allLines(page)
  await expect(page.getByTestId('segment')).toHaveCount(1)
  await expect(page.getByTestId('version-switch')).toContainText('2/2')
  await expect(lines(page)).toHaveCount(count)

  await stage(page).getByRole('button', { name: '只看聊天' }).click()
  await expect(page.getByTestId('stage-prose')).toBeHidden()
  await shot(page, `live-chatonly-${proj}`)
  await stage(page).getByRole('button', { name: '只看正文' }).click()
  await expect(page.getByTestId('side-feed')).toBeHidden()
  await stage(page).getByRole('button', { name: '正文＋聊天' }).click()
  if (proj === 'mobile') {
    const handle = stage(page).getByRole('separator')
    const height = () => page.getByTestId('side-feed').evaluate((el) => el.clientHeight)
    const low = await height()
    await handle.press('ArrowUp')
    await handle.press('ArrowUp')
    expect(await height()).toBeGreaterThan(low)
  }
  expect(await noOverflow(page)).toBe(true)
})

test('關掉「聊天室由 AI 寫」：用通用的句子', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('lustincity.settings', JSON.stringify({ liveChatAi: false })))
  await start(page)
  await goLive(page)
  await allLines(page)
  await expect(lines(page).first()).toBeVisible()
  await expect(lines(page).filter({ hasText: '晚安呀' })).toHaveCount(0)
  await expect(page.getByTestId('side-fail')).toHaveCount(0)
})

test('快速播三段：結算一行一行跳，可以跳過', async ({ page }) => {
  const proj = test.info().project.name
  await start(page)
  await goLive(page, 3)
  await expect(page.getByTestId('settlement')).toBeVisible()
  const skip = page.getByRole('button', { name: '跳過' })
  await expect(skip).toBeVisible()
  expect(await page.getByTestId('settle-row').count()).toBeLessThan(3)
  await shot(page, `live-quick-mid-${proj}`)
  await skip.click()
  await expect(page.getByTestId('settle-row')).toHaveCount(3)
  await shot(page, `live-quick-${proj}`)
})

test('看別人直播：留言、按鈕送禮、離開', async ({ page }) => {
  const proj = test.info().project.name
  await start(page, { intent: ['{"commands":[{"type":"wait","params":{"minutes":840}}]}', '{"commands":[]}'] })
  await sendTurn(page, '等到晚上十一點')
  await hold(page, ['crowd'])
  let entered = false
  for (const id of ['bilibili', 'douyin', 'xiaohongshu']) {
    await openApp(page, `platform.app:${id}`)
    await d(page).getByRole('tab', { name: '直播中' }).or(d(page).getByRole('button', { name: '直播中', exact: true })).first().click()
    const go = d(page).getByRole('button', { name: '進去看' })
    if (await go.count()) {
      await hold(page, [])
      await go.first().click()
      entered = true
      break
    }
  }
  expect(entered).toBe(true)
  await expect(stage(page)).toBeVisible()
  await expect(page.getByTestId('device')).toHaveCount(0)
  await allLines(page)
  const before = await lines(page).count()
  await page.getByTestId('stage-bar').locator('button.tool').first().click()
  await expect(lines(page)).toHaveCount(before + 1)
  await expect(lines(page).last()).toHaveAttribute('data-kind', 'me')
  await shot(page, `live-watch-${proj}`)
  await send(page, '主播好')
  await stage(page).getByRole('button', { name: '離開直播間' }).click()
  await expect(stage(page)).toHaveCount(0)
})
