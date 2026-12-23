// 手機外殼（M9p）：桌面、對話氣泡、通知、排進下一輪、側欄的入口、返回。劇本模式、魔都迷途的世界。
import { test, expect, startGame, sendTurn, useScript, saveAndReload, statusPanel, openApp, devicePage, deviceHome, closePanel, showSection, shot } from './fixtures'
import type { Page } from '@playwright/test'

const NONE = '{"commands":[]}'
const MSG = '{"commands":[{"type":"npc_message","params":{"from":"roommate_zhou","reason":"問你晚上回不回來吃飯"}}]}'
const BORROW = '{"commands":[{"type":"borrow","params":{"from":"roommate_zhou","amount":1500,"note":"先應急"}}]}'
const LATE = '{"commands":[{"type":"wait","params":{"minutes":41220}}]}'
const REPLY = '周以寧：好啊，幾點？\n周以寧：我七點下班'
const MESSAGES = 'phone.messages:main'
const zhou = (page: Page) => devicePage(page).locator('[data-testid="device-row"]', { hasText: '周以寧' })
const app = (page: Page, id: string) => page.locator(`[data-testid="device-app"][data-id="${id}"]`)
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
const idle = (page: Page) => expect(page.getByRole('button', { name: '停止' })).toHaveCount(0, { timeout: 30_000 })
const device = (page: Page) => page.getByTestId('device')
const openChat = async (page: Page) => {
  await openApp(page, MESSAGES)
  await zhou(page).locator('.main').click()
}
const say = async (page: Page, text: string) => {
  await devicePage(page).locator('form input').fill(text)
  await devicePage(page).locator('form input').press('Enter')
}

test('桌面：分組、底列、日期；每個 App 打得開、有「‹」與「返回」', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: [NONE], narration: ['（正文）'], extraction: ['{}'] }, 1, { fixtures: false })
  await startGame(page)
  await expect(page.getByTestId('device-card')).toHaveCount(1)
  await deviceHome(page)
  await expect(page.getByTestId('device-date')).toContainText('2025 年 9 月 1 日')
  await expect(page.getByTestId('device-group').filter({ hasText: '生活' })).toContainText('通訊錄')
  await expect(page.getByTestId('device-dock').locator(`[data-id="${MESSAGES}"]`)).toHaveCount(1)
  await shot(page, `shell-home-${proj}`)
  expect(await noOverflow(page)).toBe(true)

  const ids = await page.getByTestId('device-app').evaluateAll((els) => els.map((e) => e.getAttribute('data-id')!))
  expect(ids).toEqual(expect.arrayContaining([MESSAGES, 'shop.online', 'tab:social', 'tab:contracts', 'tab:money', 'tab:calendar']))
  for (const id of ids) {
    await openApp(page, id)
    await expect(devicePage(page).getByTestId('device-up')).toBeVisible()
    await expect(page.getByTestId('device-back')).toBeVisible()
    await expect(devicePage(page).getByTestId('device-title')).not.toBeEmpty()
    await shot(page, `shell-app-${id.replace(/[:.]/g, '-')}-${proj}`)
    expect(await noOverflow(page)).toBe(true)
    await devicePage(page).getByTestId('device-up').click()
    await expect(page.getByTestId('device-home-screen')).toBeVisible()
  }
  await page.getByTestId('device-back').click()
  await expect(device(page)).toHaveCount(0)
})

test('傳訊息：氣泡、故事裡也有；重生成換掉、倒回消失、存讀檔後還在', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: [NONE], narration: [REPLY, '周以寧：換一句', REPLY], extraction: ['{}'] }, undefined, { fixtures: false })
  await startGame(page)
  await openChat(page)
  await say(page, '晚上一起吃飯？')
  const them = devicePage(page).getByTestId('bubble-them')
  await expect(them).toHaveCount(2)
  await idle(page)
  await expect(devicePage(page).getByTestId('bubble-me')).toHaveText('晚上一起吃飯？')
  await expect(page.locator('article.entry').last()).toContainText('我七點下班')
  await shot(page, `shell-chat-${proj}`)

  await devicePage(page).getByTestId('chat-regenerate').click()
  await idle(page)
  await expect(them).toHaveText(['換一句'])
  await expect(devicePage(page).getByTestId('bubble-me')).toHaveCount(1)
  await devicePage(page).getByTestId('chat-prev').click()
  await expect(them).toHaveCount(2)

  await closePanel(page)
  await saveAndReload(page)
  await openChat(page)
  await expect(them).toHaveCount(2)
  await closePanel(page)
  await page.getByTestId('rewind').click()
  await openApp(page, MESSAGES)
  await zhou(page).locator('.main').click()
  await expect(devicePage(page).getByTestId('bubble-them')).toHaveCount(0)
})

test('通知：收到訊息跳橫幅、點了到那個對話；讀檔不跳', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: [NONE], narration: [REPLY], extraction: [MSG, '{}'] }, undefined, { fixtures: false })
  await startGame(page)
  await sendTurn(page, '在家看電視')
  const banner = page.getByTestId('device-banner')
  await expect(banner).toContainText('周以寧')
  await shot(page, `shell-banner-${proj}`)
  await saveAndReload(page)
  await expect(banner).toHaveCount(0)
  await expect(page.getByTestId('device-tool-badge')).toHaveText('1')

  // 重新開一局再收一次，點橫幅
  await deviceHome(page)
  await page.getByTestId('device-shade-toggle').click()
  await page.getByTestId('device-notice').filter({ hasText: '周以寧' }).click()
  await expect(devicePage(page).getByTestId('device-title')).toHaveText('周以寧')
  await expect(devicePage(page).getByTestId('bubble-them')).toHaveCount(2)
  await idle(page)
  await expect(page.getByTestId('device-tool-badge')).toHaveCount(0)
})

test('點橫幅直接到對話', async ({ page }) => {
  await useScript(page, { intent: [NONE], narration: [REPLY], extraction: [MSG, '{}'] }, undefined, { fixtures: false })
  await startGame(page)
  await sendTurn(page, '在家看電視')
  await page.getByTestId('device-banner').click()
  await expect(devicePage(page).getByTestId('device-title')).toHaveText('周以寧')
})

test('停在對話頁收起：再打開回到訊息列表，不自動看訊息', async ({ page }) => {
  await useScript(page, { intent: [NONE], narration: ['（正文）'], extraction: [MSG, '{}'] }, undefined, { fixtures: false })
  await startGame(page)
  await openChat(page)
  await expect(devicePage(page).getByTestId('device-chat')).toBeVisible()
  await closePanel(page)
  await sendTurn(page, '在家看電視')
  const entries = await page.locator('article.entry').count()

  await page.getByTestId('device-tool').first().click()
  await expect(zhou(page).getByTestId('device-row-badge')).toHaveText('1')
  await expect(page.getByTestId('device-chat')).toHaveCount(0)
  await idle(page)
  await expect(page.locator('article.entry')).toHaveCount(entries)
  await expect(page.getByTestId('device-tool-badge')).toHaveText('1')

  // 其他頁照舊停在原處
  await openApp(page, 'tab:money')
  await closePanel(page)
  await page.getByTestId('device-tool').first().click()
  await expect(devicePage(page).getByTestId('device-title')).toHaveText('銀行')
})

test('付帳單：排進下一輪、手機底部顯示、送出後銀行更新；側欄點經濟打開銀行', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: [LATE, '{"commands":[{"type":"borrow","params":{"from":"roommate_zhou","amount":1500,"note":"先應急"}}]}'], narration: ['（正文）'], extraction: ['{}'] }, undefined, { fixtures: false })
  await startGame(page)
  await sendTurn(page, '回家躺著，一直到月底', 60_000)
  await sendTurn(page, '跟周以寧借錢')

  await statusPanel(page).locator('[data-testid="status-group-open"][data-panel="economy.finance"]').evaluate((e) => (e as HTMLElement).click())
  await expect(devicePage(page).getByTestId('device-title')).toHaveText('銀行')
  await devicePage(page).locator('[data-testid="panel-section"][data-id="bills"]').getByRole('button', { name: '付清' }).click()
  await expect(page.getByTestId('device-staged')).toContainText('已排 1 件')
  await shot(page, `shell-staged-${proj}`)
  await page.getByTestId('device-send').click()
  await idle(page)
  await expect(page.getByTestId('device-staged')).toHaveCount(0)
  await expect(devicePage(page).locator('[data-testid="panel-section"][data-id="bills"]')).toHaveCount(0)

  // 收起來的節點進去看
  await showSection(page, 'recent')
  await expect(devicePage(page)).toContainText('房租')
  await shot(page, `shell-section-${proj}`)
})

test('通訊錄：點人名開人物頁、按鈕直達對話；桌機開著手機時照樣能打字', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: [NONE], narration: ['（正文）'], extraction: ['{}'] }, undefined, { fixtures: false })
  await startGame(page)
  await openApp(page, 'tab:social')
  await devicePage(page).getByTestId('panel-person').filter({ hasText: '周以寧' }).first().click()
  const contact = devicePage(page).getByTestId('device-contact')
  await expect(contact).toContainText('周以寧')
  await shot(page, `shell-contact-${proj}`)
  if (proj === 'desktop') {
    await page.locator('footer.inputbar textarea').fill('打字中')
    await expect(page.locator('footer.inputbar textarea')).toHaveValue('打字中')
  }
  await contact.getByRole('button', { name: '傳訊息' }).click()
  await expect(devicePage(page).getByTestId('device-title')).toHaveText('周以寧')
  await expect(devicePage(page).getByTestId('device-chat')).toBeVisible()
})

test('一輪正在跑：不能送、可以看、可以停止', async ({ page }) => {
  const proj = test.info().project.name
  await page.addInitScript(() => {
    localStorage.setItem('lustincity.settings', JSON.stringify({ sources: [{ name: '來源 1', provider: 'anthropic', configs: { anthropic: { apiKey: 'test-key', model: 'claude-test' } } }], routes: { narration: 0, intent: 0, extraction: 0, summarization: 0, tags: 0 }, fontSize: 17 }))
  })
  // 服務一直不回：這一輪停在進行中
  await page.route(/api\.anthropic\.com/, () => {})
  await startGame(page)
  await openChat(page)
  await say(page, '在嗎')
  await expect(devicePage(page).getByTestId('typing')).toBeVisible()
  await expect(devicePage(page).getByTestId('bubble-me')).toHaveText('在嗎')
  await devicePage(page).locator('form input').fill('第二句')
  await devicePage(page).locator('form input').press('Enter')
  await expect(devicePage(page).getByTestId('bubble-me')).toHaveCount(1)
  await shot(page, `shell-busy-${proj}`)
  // 退得出去，那一輪繼續
  await page.getByTestId('device-back').click()
  await expect(zhou(page)).toBeVisible()
  await zhou(page).locator('.main').click()
  await expect(devicePage(page).getByTestId('typing')).toBeVisible()
  await devicePage(page).getByRole('button', { name: '停止' }).click()
  await expect(devicePage(page).getByTestId('typing')).toHaveCount(0)
  await expect(devicePage(page).getByTestId('chat-error')).toContainText('已停止')
})

const ways = [
  { name: '畫面上的返回', go: (page: Page) => page.getByTestId('device-back').click() },
  { name: '瀏覽器返回', go: (page: Page) => page.goBack() },
  { name: 'Esc', go: (page: Page) => page.keyboard.press('Escape') },
]
for (const way of ways) {
  test(`返回一次退一層（${way.name}）`, async ({ page }) => {
    await useScript(page, { intent: [BORROW], narration: ['（正文）'], extraction: ['{}'] }, undefined, { fixtures: false })
    await startGame(page)
    const url = page.url()
    const home = page.getByTestId('device-home-screen')
    const title = () => devicePage(page).getByTestId('device-title')
    const step = async () => {
      await way.go(page)
    }

    // 對話 → 訊息列表 → 桌面 → 收起；打到一半的字留著
    await openChat(page)
    await devicePage(page).locator('form input').fill('打到一半')
    await step()
    await expect(zhou(page)).toBeVisible()
    await zhou(page).locator('.main').click()
    await expect(devicePage(page).locator('form input')).toHaveValue('打到一半')
    await step()
    await expect(zhou(page)).toBeVisible()
    await step()
    await expect(home).toBeVisible()

    // 銀行收起來的一節 → 銀行 → 桌面（先借一筆錢，銀行超過三節才會收）
    await closePanel(page)
    await sendTurn(page, '跟周以寧借錢')
    await openApp(page, 'tab:money')
    const rows = devicePage(page).getByTestId('device-section')
    await expect(rows.first()).toBeVisible()
    await rows.first().click()
    await expect(rows).toHaveCount(0)
    await step()
    await expect(title()).toHaveText('銀行')
    await expect(rows.first()).toBeVisible()
    await step()
    await expect(home).toBeVisible()

    // 通訊錄的人物頁 → 通訊錄 → 桌面；問句框先關
    await openApp(page, 'tab:social')
    await devicePage(page).getByTestId('panel-person').first().click()
    await expect(devicePage(page).getByTestId('device-contact')).toBeVisible()
    await step()
    await expect(title()).toHaveText('通訊錄')
    await step()
    await expect(home).toBeVisible()

    // 通知清單是彈出的東西：先關它
    await page.getByTestId('device-shade-toggle').click()
    await expect(page.getByTestId('device-shade')).toBeVisible()
    await step()
    await expect(page.getByTestId('device-shade')).toHaveCount(0)
    await expect(home).toBeVisible()

    await step()
    await expect(device(page)).toHaveCount(0)
    expect(page.url()).toBe(url)
    await expect(page.locator('footer.inputbar textarea')).toBeVisible()
  })
}

test('用按鈕收起手機不留多餘的瀏覽紀錄', async ({ page }) => {
  await useScript(page, { intent: [NONE], narration: ['（正文）'], extraction: ['{}'] }, undefined, { fixtures: false })
  await startGame(page)
  await deviceHome(page)
  await closePanel(page)
  await deviceHome(page)
  await page.goBack()
  await expect(device(page)).toHaveCount(0)
  await expect(page.locator('footer.inputbar textarea')).toBeVisible()
})

test('橫幅：一次一則；手機裡不蓋標題與返回；人在那個 App 裡不跳它的', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: [NONE], narration: [REPLY], extraction: [MSG] }, undefined, { fixtures: false })
  await startGame(page)
  await sendTurn(page, '在家看電視')
  await openApp(page, 'tab:calendar')
  const banner = page.getByTestId('device-banner')
  await expect(banner).toHaveCount(1)
  const head = (await devicePage(page).getByTestId('device-title').boundingBox())!
  const box = (await banner.boundingBox())!
  expect(box.y).toBeGreaterThanOrEqual(head.y + head.height)
  await shot(page, `shell-banner-open-${proj}`)
  await expect(banner).toHaveCount(0, { timeout: 6_000 })
})

test('橫幅：打開那個 App 時，它自己的橫幅收掉', async ({ page }) => {
  await useScript(page, { intent: [NONE], narration: [REPLY], extraction: [MSG] }, undefined, { fixtures: false })
  await startGame(page)
  await sendTurn(page, '在家看電視')
  await expect(page.getByTestId('device-banner')).toHaveCount(1)
  await openApp(page, MESSAGES)
  // 比自己收起（3 秒）快
  await expect(page.getByTestId('device-banner')).toHaveCount(0, { timeout: 1_000 })
})
