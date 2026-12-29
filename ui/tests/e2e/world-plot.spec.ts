// 世界書的「劇情」頁：看、改、加、刪劇情節點（新遊戲與這一局），點秘密跳到條目（ADR 0086）。
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, expect, tab, sendTurn, useScript, startGame, saveAndReload, shot, type Page } from './fixtures'

test.use({ cast: false })
const FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../packs/shen-yi-18f.json')
const row = (page: Page, day: number) => page.getByTestId('plot-row').filter({ has: page.locator(`input[type=number]`) }).nth(day)
const text = (page: Page, i: number) => row(page, i).getByLabel('會發生什麼')
const openPlot = async (page: Page) => {
  await page.locator('nav.tools button', { hasText: '世界書' }).or(tab(page, '世界書')).first().click()
  await page.locator('nav.pages button', { hasText: '劇情' }).click()
}

test('劇情節點：打開就看得到；改開局的、帶進新遊戲；這一局的也能改；秘密跳到條目', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: ['{"commands":[]}'], narration: ['（正文）'], extraction: ['{"narrativeLine":"在家","characters":[],"facts":[]}'] }, undefined, { fixtures: false })
  await page.goto('/')
  await page.locator('nav.tools button', { hasText: '世界書' }).click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: '匯入世界書或世界包' }).click()
  await (await chooser).setFiles(FILE)
  await page.locator('nav.pages button', { hasText: '劇情' }).click()
  await expect(page.getByTestId('plot-row')).toHaveCount(5)
  await expect(text(page, 0)).toHaveValue(/舒姐泡了茶/)
  await shot(page, `plot-${proj}`)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)

  // 改、刪、加
  await text(page, 1).fill('')
  await row(page, 1).getByRole('button', { name: '儲存' }).click()
  await expect(row(page, 1)).toContainText('要寫會發生什麼')
  await text(page, 1).fill('魏德昌只是點頭經過。')
  await row(page, 1).getByRole('button', { name: '儲存' }).click()
  await expect(row(page, 1)).toContainText('改')
  await row(page, 2).getByTitle('刪除這個節點').click()
  await expect(row(page, 2)).toContainText('已刪掉')
  await page.getByTestId('plot-new').click()
  const draft = page.getByTestId('plot-draft')
  await draft.getByLabel('第幾天').fill('3')
  await draft.getByLabel('會發生什麼').fill('下大雨，地鐵停了。')
  await draft.getByRole('button', { name: '儲存' }).click()
  await expect(page.getByTestId('plot-row')).toHaveCount(6)
  // 別的劇本不受影響
  await page.getByTestId('plot-where').selectOption('the_offer')
  await expect(page.getByTestId('plot-row').filter({ hasText: /改|新增|已刪掉/ })).toHaveCount(0)

  // 重新整理還在，新遊戲帶得進去
  await page.reload()
  await startGame(page)
  await sendTurn(page, '看看四周')
  await openPlot(page)
  await expect(page.getByTestId('plot-where').locator('option:checked')).toContainText('正在玩的這一局')
  await expect(page.getByTestId('plot-row')).toHaveCount(5)
  await expect(text(page, 1)).toHaveValue('下大雨，地鐵停了。')
  await expect(text(page, 2)).toHaveValue('魏德昌只是點頭經過。')
  // 改這一局的：存檔重開還在，新遊戲的不變
  await text(page, 2).fill('這一局才有的事。')
  await row(page, 2).getByRole('button', { name: '儲存' }).click()
  await tab(page, '遊戲').click()
  await sendTurn(page, '再看看')
  await saveAndReload(page)
  await openPlot(page)
  await expect(text(page, 2)).toHaveValue('這一局才有的事。')
  await page.getByTestId('plot-where').selectOption('')
  await expect(text(page, 2)).toHaveValue('魏德昌只是點頭經過。')

  await page.getByTestId('plot-secret').filter({ hasText: '沈頤這筆債的真相' }).click()
  await expect(page.locator('.editor textarea').first()).toHaveValue(/墨小凝/)
  await expect(page.getByTestId('lore-audience')).toBeChecked()
})
