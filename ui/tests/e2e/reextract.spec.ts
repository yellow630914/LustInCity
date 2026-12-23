// 再記一次（dev/work/M9-reextract.md §3、§4），與手機的幾個小問題（排好的不清掉、錯誤只顯示在自己的對話、草稿不被蓋、跨 App 返回）。假的 AI。
import { test, expect, startGame, useScript, saveAndReload, statusPanel, openApp, devicePage, closePanel, shot } from './fixtures'
import type { Page } from '@playwright/test'

const NONE = '{"commands":[]}'
const BAD = '這一段我不方便整理。'
const note = (line: string, fact: string, energy = 0) =>
  JSON.stringify({ narrativeLine: line, facts: [fact], ...(energy ? { commands: [{ type: 'modify_energy', params: { delta: energy } }] } : {}) })

const story = (page: Page) => page.locator('article.entry').last()
const again = (page: Page) => story(page).getByTestId('reextract')
const missed = (page: Page) => page.getByTestId('reextract-missed')
const idle = (page: Page) => expect(page.getByRole('button', { name: '停止' })).toHaveCount(0, { timeout: 30_000 })
const hold = (page: Page, tasks: string[]) => page.evaluate((t) => void (window.__LIC_E2E__!.hold = t), tasks)
const say = async (page: Page, text: string) => {
  await page.locator('footer.inputbar textarea').fill(text)
  await page.getByRole('button', { name: '送出' }).click()
}
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)

test('沒記到：讀檔後還在；再記一次又失敗保留原樣、顯示原文；成功後紀要出現、正文不動', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: [NONE], narration: ['夜裡的風很涼。'], extraction: [BAD, BAD, note('在陽台吹風', '陽台的門壞了')] })
  await startGame(page)
  await say(page, '到陽台吹風')
  await idle(page)
  await expect(missed(page)).toContainText('這一輪沒有記到')
  await saveAndReload(page)
  await expect(missed(page)).toBeVisible()
  await shot(page, `reextract-missed-${proj}`)

  await missed(page).getByTestId('reextract').click()
  await expect(page.getByTestId('turn-error')).toContainText('沒有重新記錄，原本的留著：')
  await expect(page.getByTestId('turn-error')).not.toContainText('這一輪失敗')
  await expect(story(page)).toContainText('夜裡的風很涼。')
  await expect(missed(page)).toBeVisible()

  // 按停止
  await hold(page, ['extraction'])
  await again(page).click()
  await expect(page.getByTestId('reextract-stage')).toContainText('整理紀要')
  await expect(story(page)).toContainText('夜裡的風很涼。')
  await expect(again(page)).toBeDisabled()
  await expect(again(page)).toHaveAttribute('title', '這一輪還在進行')
  await page.getByTestId('reextract-stage').getByRole('button', { name: '停止' }).click()
  await expect(page.getByTestId('turn-error')).toHaveText('已停止，原本的記錄還在')
  await hold(page, [])

  await again(page).click()
  await expect(missed(page)).toHaveCount(0)
  await expect(page.getByTestId('turn-error')).toHaveCount(0)
  await expect(story(page)).toContainText('在陽台吹風')
  await expect(story(page)).toContainText('夜裡的風很涼。')
  await expect(page.getByTestId('version-switch')).toHaveCount(0)
  expect(await noOverflow(page)).toBe(true)
})

test('記得不對：換成新的那一份，不疊兩次', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: [NONE], narration: ['（正文）'], extraction: [note('第一次記的', '欠周以寧兩百元', -10), note('第二次記的', '欠周以寧五百元', -20)] })
  await startGame(page)
  await say(page, '聊天')
  await idle(page)
  const energy = story(page).getByTestId('change-line').filter({ hasText: '精力' })
  await expect(energy).toHaveText([/精力 -10/])
  await again(page).click()
  await idle(page)
  await expect(story(page)).toContainText('第二次記的')
  await expect(story(page)).not.toContainText('第一次記的')
  await expect(energy).toHaveText([/精力 -20/])
  await expect(statusPanel(page).getByTestId('known-facts')).not.toContainText('兩百元')
  await shot(page, `reextract-done-${proj}`)
})

test('安靜的一輪：灰掉、有理由', async ({ page }) => {
  await useScript(page, { intent: [NONE], narration: ['（正文）'], extraction: ['{}'] })
  await startGame(page)
  // 地圖前往是安靜的一輪
  await page.getByTestId('map-open').click()
  const map = page.locator('dialog').getByTestId('map')
  await map.getByTestId('map-go').first().click()
  await idle(page)
  await expect(story(page)).toHaveAttribute('data-quiet', '1')
  await expect(again(page)).toBeDisabled()
  await expect(again(page)).toHaveAttribute('title', /系統紀錄/)
})

test('手機對話裡也有；失敗只顯示在送出的那個對話', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: [NONE], narration: ['周以寧：好啊'], extraction: [note('約吃飯', '約了晚飯'), BAD, note('約了晚上吃飯', '約了晚飯')] }, undefined, { fixtures: false })
  await startGame(page)
  // 主輸入框那一輪停掉：對話裡不顯示這句錯誤
  await openApp(page, 'phone.messages:main')
  await closePanel(page)
  await hold(page, ['narration'])
  await say(page, '發呆')
  await page.locator('footer.inputbar').getByRole('button', { name: '停止' }).click()
  await expect(page.getByTestId('turn-error')).toContainText('已停止')
  await hold(page, [])
  await openApp(page, 'phone.messages:main')
  await devicePage(page).locator('[data-testid="device-row"]', { hasText: '周以寧' }).locator('.main').click()
  await expect(devicePage(page).getByTestId('device-chat')).toBeVisible()
  await expect(devicePage(page).getByTestId('chat-error')).toHaveCount(0)

  await devicePage(page).locator('form input').fill('晚上一起吃飯？')
  await devicePage(page).locator('form input').press('Enter')
  await expect(devicePage(page).getByTestId('bubble-them')).toHaveCount(1)
  await idle(page)
  await devicePage(page).getByTestId('reextract').click()
  await expect(devicePage(page).getByTestId('chat-error')).toContainText('沒有重新記錄')
  await shot(page, `reextract-chat-${proj}`)
  await devicePage(page).getByTestId('reextract').click()
  await idle(page)
  await expect(devicePage(page).getByTestId('chat-error')).toHaveCount(0)
  await expect(devicePage(page).getByTestId('bubble-them')).toHaveText('好啊')
  expect(await noOverflow(page)).toBe(true)
})

test('一輪跑到一半排進下一輪的，成功後還在', async ({ page }) => {
  // 讓房租到期，銀行才有「付清」可以排
  await useScript(page, { intent: ['{"commands":[{"type":"wait","params":{"minutes":41220}}]}', '{"commands":[{"type":"borrow","params":{"from":"roommate_zhou","amount":1500,"note":"先應急"}}]}', NONE], narration: ['（正文）'], extraction: ['{}'] }, undefined, { fixtures: false })
  await startGame(page)
  await say(page, '回家躺著，一直到月底')
  await idle(page)
  await say(page, '跟周以寧借錢')
  await idle(page)
  await hold(page, ['narration'])
  await say(page, '發呆')
  await openApp(page, 'tab:money')
  await devicePage(page).locator('[data-testid="panel-section"][data-id="bills"]').getByRole('button', { name: '付清' }).click()
  await expect(page.getByTestId('device-staged')).toContainText('已排 1 件')
  await hold(page, [])
  await idle(page)
  await expect(page.getByTestId('device-staged')).toContainText('已排 1 件')
})

test('失敗時不蓋掉等待中新放進輸入框的字', async ({ page }) => {
  await useScript(page, { intent: [NONE], narration: ['（正文）'], extraction: ['{}'] }, undefined, { fixtures: false })
  await page.addInitScript(() => void (window.__LIC_E2E__!.fixtures = 'feed'))
  await startGame(page)
  const box = page.locator('footer.inputbar textarea')
  await hold(page, ['narration'])
  await say(page, '舊的那一句')
  await openApp(page, 'uidemo.app')
  await devicePage(page).locator('[data-testid="app-nav"][data-page="group"]').click()
  // 附件鍵把一句話放進主輸入框並收起手機
  await devicePage(page).getByTestId('chat-attach').click()
  await expect(box).toHaveValue('傳一張照片到群裡')
  await page.locator('footer.inputbar').getByRole('button', { name: '停止' }).click()
  await expect(page.getByTestId('turn-error')).toContainText('已停止')
  await expect(box).toHaveValue('傳一張照片到群裡')
})

test('從一個 App 跳到另一個：返回回到原來那一頁', async ({ page }) => {
  await useScript(page, { intent: [NONE], narration: ['（正文）'], extraction: ['{}'] }, undefined, { fixtures: false })
  await startGame(page)
  await openApp(page, 'tab:social')
  await devicePage(page).getByTestId('panel-person').filter({ hasText: '周以寧' }).first().click()
  const contact = devicePage(page).getByTestId('device-contact')
  await contact.getByRole('button', { name: '傳訊息' }).click()
  await expect(devicePage(page).getByTestId('device-chat')).toBeVisible()
  await devicePage(page).getByTestId('device-up').click()
  await expect(devicePage(page).getByTestId('device-contact')).toContainText('周以寧')
  await devicePage(page).getByTestId('device-up').click()
  await expect(devicePage(page).getByTestId('device-title')).toHaveText('通訊錄')
})
