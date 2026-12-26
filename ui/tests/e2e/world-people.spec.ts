// M7-world-ui：世界書畫面停用、恢復單一角色；資料的警告（ADR 0046 §6）。
import fs from 'node:fs'
import { test, expect, tab, sendTurn, useScript, startGame, shot, type Page } from './fixtures'

async function openWorld(page: Page, pageName: '世界包' | '角色') {
  // 首頁的按鈕列或其他畫面的頂部頁籤
  await page.locator('nav.tools button', { hasText: '世界書' }).or(tab(page, '世界書')).first().click()
  await page.locator('nav.pages button', { hasText: pageName }).click()
}
const list = (page: Page) => page.locator('section.split .list li')
const item = (page: Page, name: string) => list(page).filter({ hasText: name })
const editor = (page: Page) => page.locator('section.split .editor')
const counts = (page: Page) => page.locator('section .item', { hasText: '玩家修改' })
const problems = (page: Page) => page.getByTestId('world-problems')
const button = (page: Page, name: string) => editor(page).getByRole('button', { name, exact: true })

test('停用、恢復內建角色：清單、計數、問題清單、重新整理、匯出', async ({ page }) => {
  const proj = test.info().project.name
  await page.goto('/')
  await openWorld(page, '世界包')
  await expect(problems(page)).toHaveCount(0)
  await expect(counts(page)).not.toContainText('停用')
  await openWorld(page, '角色')
  const total = await list(page).count()
  await item(page, '蔣知予').click()
  await expect(button(page, '還原')).toHaveCount(0)
  await expect(button(page, '刪除')).toHaveCount(0)
  await button(page, '停用').click()
  await expect(list(page)).toHaveCount(total)
  await expect(list(page).last()).toContainText('蔣知予')
  await expect(list(page).last()).toContainText('已停用')
  await expect(page.getByTestId('char-off')).toContainText('新創公司')
  await expect(editor(page).locator('input')).toHaveCount(0)
  await shot(page, `world-disabled-${proj}`)

  await openWorld(page, '世界包')
  await expect(counts(page)).toContainText('停用 1 人')
  await problems(page).locator('summary').click()
  await expect(problems(page)).toContainText('遊戲會略過這些地方，不會壞。')
  await expect(problems(page)).toContainText('蔣知予')
  await expect(problems(page)).not.toContainText('npc startup_jiang')
  await shot(page, `world-packs-${proj}`)
  const download = page.waitForEvent('download')
  await counts(page).getByRole('button', { name: '匯出' }).click()
  const pack = JSON.parse(fs.readFileSync(await (await download).path(), 'utf8'))
  expect(pack.removeCharacters).toEqual(['startup_jiang'])

  await page.reload()
  await openWorld(page, '角色')
  await expect(list(page).last()).toContainText('已停用')
  await list(page).last().click()
  await page.getByTestId('char-off').getByRole('button', { name: '恢復' }).click()
  await expect(item(page, '蔣知予')).not.toContainText('已停用')
  await openWorld(page, '世界包')
  await expect(counts(page)).not.toContainText('停用')
  await expect(problems(page)).toHaveCount(0)
})

test('改過的描述停用再恢復還在；自己新增的角色是「刪除」', async ({ page }) => {
  await page.goto('/')
  await openWorld(page, '角色')
  await item(page, '蔣知予').click()
  await editor(page).locator('textarea').fill('改過的描述。')
  await button(page, '儲存').click()
  await button(page, '停用').click()
  await page.getByTestId('char-off').getByRole('button', { name: '恢復' }).click()
  await expect(editor(page).locator('textarea')).toHaveValue('改過的描述。')
  await expect(button(page, '還原')).toBeVisible()

  await page.getByTitle('新增角色').click()
  await expect(button(page, '停用')).toHaveCount(0)
  await editor(page).getByLabel('名字', { exact: true }).fill('測試角色')
  await button(page, '儲存').click()
  await expect(button(page, '停用')).toHaveCount(0)
  await expect(button(page, '還原')).toHaveCount(0)
  await button(page, '刪除').click()
  await expect(item(page, '測試角色')).toHaveCount(0)
  await expect(page.getByTestId('char-disabled')).toHaveCount(0)
})

test('停用開局名單的人再開新遊戲：進得去、沒有她、玩一輪沒事', async ({ page }) => {
  await useScript(page, { intent: ['{"commands":[]}'], narration: ['（正文）'], extraction: ['{"narrativeLine":"在家","characters":[],"facts":[]}'] })
  await page.goto('/')
  await openWorld(page, '角色')
  await item(page, '周以寧').click()
  await button(page, '停用').click()
  await startGame(page)
  await sendTurn(page, '回房間')
  await expect(page.locator('article.entry')).toHaveCount(1)
  await page.getByRole('button', { name: '人物', exact: true }).click()
  await expect(page.locator('dialog')).toContainText('還沒認識任何人。')
  await expect(page.locator('dialog .people li', { hasText: '周以寧' })).toHaveCount(0)
})

test('角色編輯區：名字欄不被年齡欄蓋住（手機也是）', async ({ page }) => {
  await page.goto('/')
  await openWorld(page, '角色')
  await item(page, '蔣知予').click()
  const name = (await editor(page).getByLabel('名字', { exact: true }).boundingBox())!
  const age = (await editor(page).getByLabel('年齡').boundingBox())!
  expect(name.width).toBeGreaterThanOrEqual(120)
  // 同一行時名字欄的右緣在年齡欄左邊
  if (Math.abs(name.y - age.y) < name.height) expect(name.x + name.width).toBeLessThanOrEqual(age.x)
})
