// packs/ 裡的完整世界：匯入後開關就換世界；開得了局；存檔記住自己的世界（ADR 0076）。
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, expect, tab, sendTurn, useScript, quickSave, leaveGame, loadSave, savedText, startGame, shot, statusPanel, type Page } from './fixtures'

const FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../packs/shen-yi-18f.json')
const NAME = '沈頤：十八樓的工作室'
const script = { intent: ['{"commands":[]}'], narration: ['（正文）'], extraction: ['{"narrativeLine":"在家","characters":[],"facts":[]}'] }
const slot = (page: Page) => page.locator('section .item').filter({ has: page.locator('strong', { hasText: NAME }) })
async function openPacks(page: Page) {
  await page.locator('nav.tools button', { hasText: '世界書' }).or(tab(page, '世界書')).first().click()
  await page.locator('nav.pages button', { hasText: '世界包' }).click()
}
async function importPack(page: Page) {
  await openPacks(page)
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: '匯入世界書或世界包' }).click()
  await (await chooser).setFiles(FILE)
  await expect(slot(page)).toHaveCount(1)
}
const newGame = (page: Page) => page.getByRole('button', { name: /新遊戲|新的故事|開始新/ }).first().click()

test('匯入、開局、關掉換回原本的世界；每個存檔用自己的世界', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, script)
  await page.goto('/')
  await importPack(page)
  await expect(page.getByText(/個問題/)).toHaveCount(0)
  await expect(slot(page)).toContainText('7 個角色')
  await shot(page, `shenyi-pack-${proj}`)

  await newGame(page)
  await expect(page.getByLabel('名字', { exact: true })).toHaveValue('沈頤')
  await expect(page.getByTestId('scenario')).toHaveCount(3)
  await page.getByTestId('scenario').filter({ hasText: '搬進四季的第一晚' }).click()
  await shot(page, `shenyi-new-${proj}`)
  await page.getByText('開局後直接寫出第一段').click()
  await page.getByRole('button', { name: '開始', exact: true }).click()
  await sendTurn(page, '看看四周')
  await shot(page, `shenyi-game-${proj}`)
  await quickSave(page)
  await leaveGame(page)

  await openPacks(page)
  await slot(page).locator('input[type=checkbox]').uncheck()
  await newGame(page)
  await expect(page.getByLabel('名字', { exact: true })).toHaveValue('林夏')
  await page.getByRole('button', { name: '取消', exact: true }).click()
  // 沒勾也讀得回這個世界的存檔；勾選沒有被動到；玩到一半去世界書再回來也一樣
  const home = () => page.locator('button.brand').click()
  const right = () => expect(statusPanel(page)).toContainText('2316 墨小凝的套房')
  await loadSave(page)
  await sendTurn(page, '看看四周')
  await right()
  await tab(page, '世界書').click()
  await page.locator('nav.pages button', { hasText: '世界包' }).click()
  await expect(slot(page).locator('input[type=checkbox]')).not.toBeChecked()
  await slot(page).locator('input[type=checkbox]').check()
  await slot(page).locator('input[type=checkbox]').uncheck()
  await tab(page, '遊戲').click()
  await sendTurn(page, '再看看')
  await right()
  await quickSave(page)

  // 昨天的存檔沒有記：從名單認出來
  const old = JSON.parse(await savedText(page, 'quick'))
  expect(old.worlds.map((w: { name: string }) => w.name)).toEqual(['魔都迷途', NAME])
  delete old.worlds
  await savedText(page, 'quick', JSON.stringify(old))
  await leaveGame(page)
  await loadSave(page)
  await right()

  // 世界包刪掉：打得開、有提醒；匯回來就恢復
  await quickSave(page)
  await leaveGame(page)
  await openPacks(page)
  page.once('dialog', (d) => d.accept())
  await slot(page).locator('button.danger').click()
  await expect(slot(page)).toHaveCount(0)
  await home()
  await loadSave(page)
  await expect(page.getByText(/這一局用的世界包「沈頤.*不在清單裡/)).toBeVisible()
  await shot(page, `shenyi-missing-${proj}`)
  await quickSave(page)
  await leaveGame(page)
  await importPack(page)
  await home()
  await loadSave(page)
  await right()

  // 勾著它讀原本世界的存檔：不會混進來
  await leaveGame(page)
  await openPacks(page)
  await slot(page).locator('input[type=checkbox]').uncheck()
  await startGame(page)
  await sendTurn(page, '看看四周')
  await quickSave(page)
  await leaveGame(page)
  await openPacks(page)
  await slot(page).locator('input[type=checkbox]').check()
  await home()
  await loadSave(page)
  expect(JSON.parse(await savedText(page, 'quick')).worlds.map((w: { name: string }) => w.name)).toEqual(['魔都迷途'])
  await page.locator('header.topbar').getByRole('button', { name: '地圖', exact: true }).click()
  await expect(page.locator('dialog')).toContainText('四季國際中心')
  await expect(page.locator('dialog')).not.toContainText('德昌商貿')
})

test('角色頁：看得到作息，加一段、改星期與時段、刪掉', async ({ page }) => {
  await useScript(page, script)
  await page.goto('/')
  await importPack(page)
  await page.locator('nav.pages button', { hasText: '角色' }).click()
  const open = () => page.locator('section.split .list li').filter({ hasText: '魏德昌' }).click()
  await open()
  const box = page.getByTestId('char-schedule')
  await expect(box.locator('.slot')).toHaveCount(1)
  await expect(box.locator('.slot input:checked')).toHaveCount(6)
  await box.getByRole('button', { name: '加一段作息' }).click()
  const added = box.locator('.slot').nth(1)
  await added.locator('select').selectOption('fsic_2316')
  await added.getByLabel('週六').check()
  await added.getByLabel('深夜').check()
  await box.scrollIntoViewIfNeeded()
  await shot(page, `shenyi-schedule-${test.info().project.name}`)
  await page.getByRole('button', { name: '儲存', exact: true }).click()
  await page.locator('section.split .list li').filter({ hasText: '娜娜' }).click()
  await open()
  await expect(added.locator('select')).toHaveValue('fsic_2316')
  await expect(added.locator('input:checked')).toHaveCount(2)
  await added.locator('button').click()
  await expect(box.locator('.slot')).toHaveCount(1)
})
