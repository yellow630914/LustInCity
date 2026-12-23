// 手機的訊息（ADR 0062）：傳訊息不跑一輪、回覆一則一則出現；「結束」或下一次行動才寫進故事。
// 劇本模式、真模組（fixtures: false）、魔都迷途的世界；對方的回覆是劇本的 crowd。
import { test, expect, startGame, sendTurn, useScript, saveAndReload, quickSave, openApp, devicePage, deviceHome, closePanel, scriptCalls, shot } from './fixtures'
import fs from 'node:fs'
import type { Page } from '@playwright/test'

const NONE = '{"commands":[]}'
const MSG = '{"commands":[{"type":"npc_message","params":{"from":"roommate_zhou","reason":"問你晚上回不回來吃飯"}}]}'
const MESSAGES = 'phone.messages:main'
const line = (text: string) => JSON.stringify({ text })
const TWO = `${line('好啊，幾點？')}\n${line('我七點下班')}`
const zhou = (page: Page) => devicePage(page).locator('[data-testid="device-row"]', { hasText: '周以寧' })
const input = (page: Page) => devicePage(page).locator('form input')
const them = (page: Page) => devicePage(page).getByTestId('bubble-them')
const me = (page: Page) => devicePage(page).getByTestId('bubble-me')
const end = (page: Page) => page.getByTestId('chat-end')
const entries = (page: Page) => page.locator('article.entry')
const chip = (page: Page) => page.getByTestId('first-command')
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
const idle = (page: Page) => expect(page.getByRole('button', { name: '停止' })).toHaveCount(0, { timeout: 30_000 })
const crowdCalls = async (page: Page) => (await scriptCalls(page).catch(() => [])).filter((t) => t === 'crowd').length
const openChat = async (page: Page) => {
  await openApp(page, MESSAGES)
  await zhou(page).locator('.main').click()
}
const say = async (page: Page, text: string) => {
  await input(page).fill(text)
  await input(page).press('Enter')
  await expect(input(page)).toHaveValue('')
}
const start = async (page: Page, replies: Parameters<typeof useScript>[1], crowdDelay?: number) => {
  await useScript(page, { intent: [NONE], narration: ['（正文）'], extraction: ['{}'], ...replies }, 1, { fixtures: false })
  if (crowdDelay) await page.addInitScript((d) => void (window.__LIC_E2E__!.crowdDelay = d), crowdDelay)
  await startGame(page)
}

test('傳三則：不跑一輪；按地點之後故事多一輪、列出三句', async ({ page }) => {
  const proj = test.info().project.name
  await start(page, { crowd: [TWO, line('收到'), line('路上小心')] })
  const before = await entries(page).count()
  await openChat(page)
  await say(page, '晚上一起吃飯？')
  await expect(them(page)).toHaveText(['好啊，幾點？', '我七點下班'])
  await say(page, '那七點半')
  await expect(them(page)).toHaveCount(3)
  await say(page, '我先出門')
  await expect(them(page)).toHaveCount(4)
  await expect(me(page)).toHaveText(['晚上一起吃飯？', '那七點半', '我先出門'])
  await expect(page.getByTestId('chat-note')).toHaveText('下一次行動時寫進故事')
  await expect(end(page)).toBeVisible()
  await expect(page.locator('article.entry')).toHaveCount(before)
  expect(await noOverflow(page)).toBe(true)
  await shot(page, `phone-chat-${proj}`)

  await closePanel(page)
  // 收起不做事
  await expect(entries(page)).toHaveCount(before)
  await expect(chip(page)).toHaveText('會先寫進故事：和周以寧傳訊息')
  await shot(page, `phone-first-${proj}`)
  // 點標籤回到那個對話
  await chip(page).click()
  await expect(devicePage(page).getByTestId('device-title')).toHaveText('周以寧')
  await closePanel(page)

  await page.getByTestId('map-open').click()
  await page.locator('dialog').getByTestId('map-go').first().click()
  await idle(page)
  await expect(entries(page)).toHaveCount(before + 1)
  for (const t of ['晚上一起吃飯？', '那七點半', '我先出門']) await expect(entries(page).last().locator('.input')).toContainText(t)
  await expect(chip(page)).toHaveCount(0)
  await shot(page, `phone-told-${proj}`)

  await openChat(page)
  await expect(them(page)).toHaveCount(4)
  await expect(end(page)).toHaveCount(0)
})

test('結束：收起手機、只把對話寫進故事；讀檔後往來還在', async ({ page }) => {
  await start(page, { crowd: [TWO] })
  const before = await entries(page).count()
  await openChat(page)
  await say(page, '在嗎')
  await expect(them(page)).toHaveCount(2)
  await end(page).click()
  await expect(page.getByTestId('device')).toHaveCount(0)
  await idle(page)
  await expect(entries(page)).toHaveCount(before + 1)
  await expect(entries(page).last().locator('.input')).toContainText('在嗎')
  await saveAndReload(page)
  await openChat(page)
  await expect(them(page)).toHaveCount(2)
  await expect(end(page)).toHaveCount(0)
})

test('收回把字放回輸入框；換個回覆只換對方的', async ({ page }) => {
  await start(page, { crowd: [line('第一版'), line('第二版'), line('第三版')] })
  await openChat(page)
  await say(page, '週末有空嗎')
  await expect(them(page)).toHaveText(['第一版'])
  await devicePage(page).getByRole('button', { name: '換個回覆' }).click()
  await expect(them(page)).toHaveText(['第二版'])
  await expect(me(page)).toHaveText(['週末有空嗎'])
  await devicePage(page).getByRole('button', { name: '收回' }).click()
  await expect(me(page)).toHaveCount(0)
  await expect(them(page)).toHaveCount(0)
  await expect(input(page)).toHaveValue('週末有空嗎')
  await expect(end(page)).toHaveCount(0)
})

test('回覆在寫：可以打字、不能送；停止之後不自動再要，按「再試一次」才要', async ({ page }) => {
  await start(page, { crowd: [`${line('一')}\n${line('二')}\n${line('三')}`] }, 1500)
  await openChat(page)
  await say(page, '說話')
  await expect(devicePage(page).getByTestId('placeholder')).toBeVisible()
  await input(page).fill('第二句')
  await expect(devicePage(page).getByRole('button', { name: '傳送' })).toHaveCount(0)
  await input(page).press('Enter')
  await expect(me(page)).toHaveCount(1)
  await devicePage(page).getByRole('button', { name: '停止' }).click()
  await expect(devicePage(page).getByTestId('crowd-reason')).toHaveText('已停止')
  await expect(devicePage(page).getByRole('button', { name: '傳送' })).toBeVisible()
  await page.waitForTimeout(500)
  expect(await crowdCalls(page)).toBe(1)
  // 返回再打開也不自動要
  await devicePage(page).getByTestId('device-up').click()
  await zhou(page).locator('.main').click()
  await expect(devicePage(page).getByTestId('crowd-reason')).toHaveText('已停止')
  expect(await crowdCalls(page)).toBe(1)
  await devicePage(page).getByTestId('crowd-retry').click()
  await expect(them(page)).toHaveCount(3, { timeout: 15_000 })
  expect(await crowdCalls(page)).toBe(2)
})

test('有兩則未讀時按停止：寫好的那一則存著，剩下的不自動再要', async ({ page }) => {
  const two = JSON.stringify({ commands: ['回不回來吃飯', '鑰匙放哪'].map((reason) => ({ type: 'npc_message', params: { from: 'roommate_zhou', reason } })) })
  await start(page, { extraction: [two, '{}'], crowd: [`${line('一')}\n${line('二')}`] }, 1500)
  await sendTurn(page, '在家看電視')
  await openChat(page)
  await expect(them(page)).toHaveCount(1)
  await devicePage(page).getByRole('button', { name: '停止' }).click()
  await expect(devicePage(page).getByTestId('crowd-reason')).toHaveText('已停止')
  await expect(them(page)).toHaveCount(1)
  await page.waitForTimeout(2000)
  expect(await crowdCalls(page)).toBe(1)
})

test('AI 寫的一則都用不上：不把原始內容列出來', async ({ page }) => {
  await start(page, { crowd: ['{"foo":"raw-json"}'] })
  await openChat(page)
  await say(page, '在嗎')
  await expect(devicePage(page).getByTestId('crowd-reason')).toHaveText('AI 寫的內容一則都用不上')
  await expect(devicePage(page).getByTestId('crowd-detail')).toHaveCount(0)
  await expect(devicePage(page)).not.toContainText('raw-json')
})

test('舊版本存的那一輪不能重新判定：按下時顯示理由', async ({ page }) => {
  await start(page, {})
  await sendTurn(page, '在家看電視')
  await quickSave(page)
  await page.locator('header.topbar').getByRole('button', { name: '存讀檔', exact: true }).click()
  const dlg = page.locator('dialog')
  await dlg.locator('nav.tabs button', { hasText: '讀檔' }).click()
  const [download] = await Promise.all([page.waitForEvent('download'), dlg.locator('li.row', { hasText: '快速存檔' }).getByRole('button', { name: '匯出' }).click()])
  const data = JSON.parse(fs.readFileSync(await download.path(), 'utf8'))
  // 舊版本：那一輪排的指令是現在已經沒有的那一種
  for (const e of data.state.events) if (e.type === 'turn_started') e.payload.commands = [{ type: 'read_messages', params: { with: 'roommate_zhou' } }]
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), dlg.getByRole('button', { name: '匯入存檔' }).click()])
  await chooser.setFiles({ name: 'old.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) })
  await expect(dlg).toHaveCount(0)
  const rejudge = page.getByRole('button', { name: '重新判定' })
  await expect(rejudge).toHaveAttribute('aria-disabled', 'true')
  const before = (await scriptCalls(page)).length
  await rejudge.click({ force: true })
  await expect(page.getByText('這一輪是在舊版本存的，不能重新判定')).toBeVisible()
  await shot(page, `rejudge-old-${test.info().project.name}`)
  expect((await scriptCalls(page)).length).toBe(before)
})

test('AI 拒答照原文顯示', async ({ page }) => {
  await start(page, { crowd: ['這一段我寫不了。', line('好')] })
  await openChat(page)
  await say(page, '在嗎')
  await expect(devicePage(page).getByTestId('crowd-reason')).toHaveText('這一段我寫不了。')
  await expect(devicePage(page).getByTestId('crowd-detail')).toHaveCount(0)
  await devicePage(page).getByTestId('crowd-retry').click()
  await expect(them(page)).toHaveText(['好'])
})

test('服務錯誤：附上原始錯誤', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('lustincity.settings', JSON.stringify({ sources: [{ name: '來源 1', provider: 'anthropic', configs: { anthropic: { apiKey: 'test-key', model: 'claude-test' } } }], routes: { narration: 0, intent: 0, extraction: 0, summarization: 0, tags: 0 }, fontSize: 17 }))
  })
  await page.route(/api\.anthropic\.com/, (r) => r.fulfill({ status: 400, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"type":"error","error":{"type":"invalid_request_error","message":"raw-upstream-message"}}' }))
  await startGame(page)
  await openChat(page)
  await say(page, '在嗎')
  await expect(devicePage(page).getByTestId('crowd-detail')).toContainText('raw-upstream-message')
  await expect(me(page)).toHaveText(['在嗎'])
  await shot(page, `phone-error-${test.info().project.name}`)
})

test('重新判定：有還沒寫進故事的訊息時先問', async ({ page }) => {
  await start(page, { crowd: [line('嗯')] })
  await sendTurn(page, '在家看電視')
  await openChat(page)
  await say(page, '在嗎')
  await expect(them(page)).toHaveCount(1)
  await closePanel(page)
  const rejudge = page.getByRole('button', { name: '重新判定' })
  let asked = ''
  page.once('dialog', (d) => { asked = d.message(); void d.dismiss() })
  await rejudge.click()
  expect(asked).toContain('還沒寫進故事的 2 則訊息')
  await expect(chip(page)).toBeVisible()
  page.once('dialog', (d) => void d.accept())
  await rejudge.click()
  await idle(page)
  await expect(chip(page)).toHaveCount(0)
})

test('NPC 主動傳訊息：出現角標，打開對話才寫、角標消失', async ({ page }) => {
  const proj = test.info().project.name
  await start(page, { extraction: [MSG, '{}'], crowd: [line('晚上回來吃嗎？')] })
  await sendTurn(page, '在家看電視')

  await expect(page.getByTestId('device-tool-badge')).toHaveText('1')
  await deviceHome(page)
  const icon = page.locator(`[data-testid="device-app"][data-id="${MESSAGES}"]`)
  await expect(icon.getByTestId('device-badge')).toHaveText('1')
  await shot(page, `phone-badge-${proj}`)

  await openApp(page, MESSAGES)
  await expect(zhou(page).getByTestId('device-row-badge')).toHaveText('1')
  expect(await crowdCalls(page)).toBe(0)
  await zhou(page).locator('.main').click()
  await expect(them(page)).toHaveText(['晚上回來吃嗎？'])
  await expect(page.getByTestId('device-tool-badge')).toHaveCount(0)
})
