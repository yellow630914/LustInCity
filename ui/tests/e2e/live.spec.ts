// 直播的場景畫面（M9-ui-live）：開播、一段一段播、聊天室、下播結算、快速播、看別人直播。真的直播模組，假的 AI。
import { test, expect, startGame, sendTurn, openApp, devicePage, shot, saveAndReload } from './fixtures'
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
/** 按「全部顯示」。留言可能剛好在這時跳完、按鈕自己消失：按不到沒關係，但最後一定要全部列出來了 */
const showAll = async (page: Page) => {
  const all = page.getByTestId('side-all')
  if (await all.count()) await all.click({ timeout: 3000 }).catch(() => {})
  await expect(all).toHaveCount(0)
}
const send = async (page: Page, text: string) => {
  await sendTurn(page, text)
  await showAll(page)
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
  await showAll(page)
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

const gifted = (page: Page) => lines(page).locator('em').allInnerTexts().then((all) => all.reduce((n, t) => n + money(t), 0))
const again = (page: Page) => stage(page).getByRole('button', { name: '重生成' })
const versions = (page: Page) => stage(page).getByTestId('version-switch')
const LINES2 = LINES.replaceAll('晚安呀', '換一批')

test('本場打賞跟著跳出來的打賞列加；直播中存讀檔、切版本、倒回', async ({ page }) => {
  test.setTimeout(150_000)
  await start(page, { crowd: [LINES, LINES, LINES2] })
  await goLive(page)
  await allLines(page)
  await sendTurn(page, '唱一首歌')
  await expect(page.getByTestId('side-all')).toBeVisible()
  // 跳的途中：上方的數字等於畫面上已經出現的打賞
  for (let i = 0; i < 4; i++) {
    await expect.poll(async () => Number(await stat(page, '本場打賞').getAttribute('data-value')) - (await gifted(page))).toBe(0)
    await page.waitForTimeout(400)
  }
  await allLines(page)
  const total = await gifted(page)
  expect(total).toBeGreaterThan(0)
  await expect(stat(page, '本場打賞')).toHaveAttribute('data-value', String(total))
  const all = await lines(page).allTextContents()

  // 存讀檔：整段直接列出、不重播
  await saveAndReload(page)
  await expect(stage(page)).toBeVisible()
  await expect(page.getByTestId('segment')).toHaveCount(2)
  await expect(page.getByTestId('side-all')).toHaveCount(0)
  await expect(lines(page)).toHaveCount(all.length)
  await expect(stat(page, '本場打賞')).toHaveAttribute('data-value', String(total))

  // 重生成、切回原來的版本
  await again(page).click()
  await allLines(page)
  await expect(versions(page)).toContainText('2/2')
  await expect(lines(page).filter({ hasText: '換一批' })).not.toHaveCount(0)
  await versions(page).getByRole('button', { name: /上一|前一/ }).click()
  await expect(versions(page)).toContainText('1/2')
  await expect(page.getByTestId('side-all')).toHaveCount(0)
  await expect(lines(page)).toHaveText(all)

  // 倒回一段，再切回來
  await stage(page).getByTestId('rewind').click()
  await expect(page.getByTestId('segment')).toHaveCount(1)
  await expect(stat(page, '本場打賞')).toHaveAttribute('data-value', String(await gifted(page)))
  await page.getByTestId('unrewind').click()
  await expect(page.getByTestId('segment')).toHaveCount(2)
  await expect(lines(page)).toHaveText(all)
})

test('聊天室再試一次的途中切版本：舊的那次中止，不蓋到別的版本', async ({ page }) => {
  await start(page, { crowd: [LINES, '抱歉，這個我不能寫。', LINES2] })
  await goLive(page)
  await allLines(page)
  const first = await lines(page).allTextContents()
  await again(page).click()
  await allLines(page)
  await expect(page.getByTestId('side-fail')).toBeVisible()
  await hold(page, ['crowd'])
  await page.getByTestId('side-fail').getByTestId('crowd-retry').click()
  await expect(page.getByTestId('side-fail')).toContainText('再試一次中')
  await versions(page).getByRole('button', { name: /上一|前一/ }).click()
  await expect(page.getByTestId('side-fail')).toHaveCount(0)
  await hold(page, [])
  await page.waitForTimeout(500)
  await expect(lines(page)).toHaveText(first)
  await expect(page.getByTestId('turn-error')).toHaveCount(0)
  await versions(page).getByRole('button', { name: /下一|後一/ }).click()
  await expect(page.getByTestId('side-fail')).toContainText('這個我不能寫')
  await expect(lines(page).filter({ hasText: '換一批' })).toHaveCount(0)
})

test('照鏡子看到一半就開播：停掉那一次，聊天室拿到該拿的回覆', async ({ page }) => {
  await start(page, { crowd: [LINES, LINES2] })
  await openLivePage(page)
  await hold(page, ['crowd'])
  await d(page).getByTestId('form-preview').click()
  await d(page).getByRole('button', { name: '開始直播' }).click()
  await expect(stage(page)).toBeVisible()
  await hold(page, [])
  await allLines(page)
  await expect(lines(page).filter({ hasText: '晚安呀' })).toHaveCount(1)
  await expect(page.getByTestId('turn-error')).toHaveCount(0)
})

test('超過尺度：警告、最後警告、斷播，之後不能開播', async ({ page }) => {
  test.setTimeout(120_000)
  const proj = test.info().project.name
  // 尺度是每一段玩家自己選：下一段也照樣播大膽
  await start(page, { intent: ['{"commands":[{"type":"stream_act","params":{"level":4}}]}'] })
  await openLivePage(page)
  await d(page).locator('[data-key="level"]').getByText('大膽', { exact: true }).click()
  await d(page).getByRole('button', { name: '開始直播' }).click()
  await allLines(page)
  await expect(lines(page).filter({ hasText: '平台跳出警告' })).toHaveCount(1)
  await expect(page.getByTestId('stage-card').filter({ hasText: '最後警告' })).toBeVisible()
  await shot(page, `live-lastwarn-${proj}`)
  await send(page, '繼續')
  await expect(page.getByTestId('settlement')).toBeVisible()
  await expect(page.getByTestId('stage-card').filter({ hasText: '這一場的警告' })).toContainText('平台切斷了直播')
  await shot(page, `live-cut-${proj}`)
  await page.getByRole('button', { name: '回到故事' }).click()
  await openApp(page, 'platform.app:douyin')
  await nav(page, 'live').click()
  await expect(d(page)).toContainText('停用中')
  await expect(d(page).getByRole('button', { name: '開始直播' })).toHaveCount(0)
})

test('家裡有電腦才多一個選項；用電腦播到一半出門就結算；快速播完剩下的', async ({ page }) => {
  test.setTimeout(150_000)
  const proj = test.info().project.name
  const pc = '{"commands":[{"type":"create_item","params":{"name":"直播電腦"}},{"type":"create_item","params":{"name":"電容麥克風組"}}]}'
  const out = '{"commands":[{"type":"move","params":{"to":"fsic_1f"}}]}'
  await start(page, { intent: [pc, out, '{"commands":[]}'] })
  await sendTurn(page, '組一台電腦')
  await openLivePage(page)
  await expect(d(page).locator('[data-key="with"]')).toContainText('電腦：直播電腦')
  await expect(d(page)).not.toContainText('這裡沒有直播用的電腦')
  await expect(d(page)).toContainText('會用上：電容麥克風組（多 6%）')
  await shot(page, `live-rig-${proj}`)
  await d(page).getByRole('button', { name: '開始直播' }).click()
  await allLines(page)
  await sendTurn(page, '下樓買東西')
  await expect(page.getByTestId('settlement')).toContainText('直播結束')
  await page.getByRole('button', { name: '回到故事' }).click()

  // 人在外面：沒有電腦那個選項
  await openApp(page, 'platform.app:douyin')
  await nav(page, 'live').click()
  await expect(d(page)).toContainText('這裡沒有直播用的電腦')
  await expect(d(page).locator('[data-key="with"]')).not.toContainText('電腦')
  // 用手機播，打算播三段，第一段之後按快速播完
  await d(page).locator('[data-key="segments"] input').fill('3')
  await d(page).getByRole('button', { name: '開始直播' }).click()
  await allLines(page)
  await expect(page.getByTestId('stage-progress')).toContainText('打算播到')
  await shot(page, `live-rest-${proj}`)
  await stage(page).getByRole('button', { name: '快速播完剩下的' }).click()
  await expect(page.getByTestId('settlement')).toBeVisible()
  await page.getByRole('button', { name: '跳過' }).click()
  await expect(page.getByTestId('settle-row')).toHaveCount(3)
})

test('UI-01：下播結算的數字每一項都是一行', async ({ page }) => {
  await start(page)
  await goLive(page)
  await allLines(page)
  const box = page.locator('footer.inputbar textarea')
  await box.fill('跟大家說晚安')
  await stage(page).getByRole('button', { name: '下播' }).click()
  await expect(page.getByTestId('settlement')).toBeVisible()
  await expect(stage(page).locator('.input').last()).toHaveText('下播：跟大家說晚安')
  await expect(box).toHaveValue('')
  const stats = stage(page).getByTestId('stage-stat')
  expect(await stats.count()).toBeGreaterThan(4)
  for (const s of await stats.all()) expect((await s.boundingBox())!.height).toBeLessThan(36)
  expect(await noOverflow(page)).toBe(true)
  await shot(page, `b2-settle-${test.info().project.name}`)
})
