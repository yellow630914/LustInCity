// 同一輪好幾張確認卡：各自選好一次送出；只有一張照舊按下就送（假的 AI，真的 economy）。
// 卡用「玩家的話有歧義」的大額花費做（正文寫的花費直接記，不出卡；ADR 0068）
import fs from 'node:fs'
import { test, expect, startGame, sendTurn, useScript, saveAndReload, quickSave, shot, statusPanel, openMap, mapSelect } from './fixtures'
import type { Page } from '@playwright/test'

const spend = (amount: number, what: string) => ({ type: 'spend', params: { amount, what }, ask: true })
const card = (page: Page) => page.getByTestId('confirm-card')
const money = (page: Page, text: string) => expect(statusPanel(page)).toContainText(text)
const idle = (page: Page) => expect(page.getByRole('button', { name: '停止' })).toHaveCount(0, { timeout: 30_000 })
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)

async function start(page: Page, ...commands: unknown[]) {
  await useScript(page, { intent: [JSON.stringify({ commands }), '{"commands":[]}'], narration: ['（正文）'], extraction: ['{}'] })
  await startGame(page)
  await sendTurn(page, '逛了一圈')
}

test('一張：按下就送', async ({ page }) => {
  await start(page, spend(3000, '一支手錶'))
  await expect(card(page)).toHaveCount(1)
  await expect(page.getByTestId('confirm-submit')).toHaveCount(0)
  await card(page).locator('.yes').click()
  await idle(page)
  await expect(card(page)).toHaveCount(0)
  await money(page, '¥100')
})

test('兩張：各自選好，一次送出；存讀檔後卡還在', async ({ page }) => {
  const proj = test.info().project.name
  await start(page, spend(3000, '一支手錶'), spend(3050, '一台相機'))
  await expect(card(page)).toHaveCount(2)
  await saveAndReload(page)
  await expect(card(page)).toHaveCount(2)
  const submit = page.getByTestId('confirm-submit')
  await expect(submit).toBeDisabled()
  await expect(page.getByTestId('confirm-unpicked')).toHaveCount(2)
  await card(page).nth(0).locator('.yes').click()
  await card(page).nth(1).locator('.no').click()
  await expect(card(page)).toHaveCount(2)
  await expect(submit).toHaveText('確定回答（2/2）')
  await expect(page.getByTestId('confirm-unpicked')).toHaveCount(0)
  expect(await noOverflow(page)).toBe(true)
  await submit.scrollIntoViewIfNeeded()
  // 不蓋住輸入框
  const bar = (await submit.boundingBox())!
  expect(bar.y + bar.height).toBeLessThanOrEqual((await page.locator('footer.inputbar').boundingBox())!.y + 1)
  await shot(page, `confirm-two-${proj}`)
  await submit.click()
  await idle(page)
  await expect(card(page)).toHaveCount(0)
  await money(page, '¥100')
})

test('只答一張：另一張寫明會作廢；用輸入框送出也帶上選好的', async ({ page }) => {
  const proj = test.info().project.name
  await start(page, spend(3000, '一支手錶'), spend(3050, '一台相機'))
  await card(page).nth(1).locator('.yes').click()
  await expect(page.getByTestId('confirm-submit')).toHaveText('確定回答（1/2）')
  await expect(card(page).nth(0).getByTestId('confirm-unpicked')).toContainText('這一張作廢')
  // 再按一次取消、再選回來
  await card(page).nth(1).locator('.yes').click()
  await expect(page.getByTestId('confirm-submit')).toBeDisabled()
  await card(page).nth(1).locator('.yes').click()
  await shot(page, `confirm-one-of-two-${proj}`)
  await sendTurn(page, '先回家')
  await idle(page)
  await expect(card(page)).toHaveCount(0)
  await money(page, '¥50')
})

/** 打開地圖並選一個別處的地點（才有「前往」） */
async function openMapAway(page: Page) {
  await openMap(page)
  await mapSelect(page, 'fsic_1f')
  return page.locator('dialog')
}

test('選好還沒送：休息、上班、移動、照常過幾天灰掉；沒選就照舊', async ({ page }) => {
  await start(page, spend(3000, '一支手錶'), spend(3050, '一台相機'))
  const actions = page.getByTestId('action-bar').locator('[data-action-id]')
  const routine = page.getByTestId('routine-open')
  await expect(routine).toBeEnabled()
  await expect(page.getByTestId('pick-hold')).toHaveCount(0)
  const open = await actions.evaluateAll((all) => all.filter((b) => !(b as HTMLButtonElement).disabled).length)
  expect(open).toBeGreaterThan(0)

  await card(page).nth(0).locator('.yes').click()
  await expect(routine).toBeDisabled()
  await expect(routine).toHaveAttribute('title', '先按「確定回答」')
  for (const b of await actions.all()) await expect(b).toBeDisabled()
  await expect(page.getByTestId('action-bar').getByTestId('pick-hold')).toHaveText('先按「確定回答」')
  const map = await openMapAway(page)
  await expect(map.getByTestId('pick-hold')).toHaveText('先按「確定回答」')
  for (const b of await map.getByTestId('map-go').all()) await expect(b).toBeDisabled()
  await map.getByRole('button', { name: '關閉', exact: true }).click()

  // 取消選擇就恢復
  await card(page).nth(0).locator('.yes').click()
  await expect(routine).toBeEnabled()
  await expect(page.getByTestId('pick-hold')).toHaveCount(0)
  await expect((await openMapAway(page)).getByTestId('map-go').first()).toBeEnabled()
})

test('選好後打字送出：打的字照樣做意圖解析；送出失敗時選好的還在', async ({ page }) => {
  await start(page, spend(3000, '一支手錶'), spend(3050, '一台相機'))
  const parsed = () => page.evaluate(() => window.__LIC_E2E__!.calls!.filter((c) => c.task === 'intent' && c.user.includes('先回家躺一下')).length)
  await card(page).nth(0).locator('.yes').click()
  await page.evaluate(() => void (window.__LIC_E2E__!.hold = ['narration']))
  await page.locator('footer.inputbar textarea').fill('先回家躺一下')
  await page.locator('footer.inputbar').getByRole('button', { name: '送出' }).click()
  await expect.poll(parsed).toBe(1)
  await page.locator('footer.inputbar').getByRole('button', { name: '停止' }).click()
  await expect(page.getByTestId('turn-error')).toContainText('已停止')
  await expect(card(page)).toHaveCount(2)
  await expect(page.getByTestId('confirm-submit')).toHaveText('確定回答（1/2）')
  await expect(page.locator('footer.inputbar textarea')).toHaveValue('先回家躺一下')

  await page.evaluate(() => void (window.__LIC_E2E__!.hold = []))
  await page.locator('footer.inputbar').getByRole('button', { name: '送出' }).click()
  await idle(page)
  await expect(card(page)).toHaveCount(0)
  await expect.poll(parsed).toBe(2)
  await money(page, '¥100')
})

/** 把快速存檔匯出、加一張舊版的付款卡（新的遊戲不會再出）、再匯入 */
async function importOldPayCard(page: Page, amount: number) {
  await quickSave(page)
  await page.locator('nav').getByRole('button', { name: '存讀檔' }).click()
  const dlg = page.locator('dialog')
  const download = page.waitForEvent('download')
  await dlg.locator('li.row', { hasText: '快速存檔' }).first().getByRole('button', { name: /匯出/ }).click()
  const data = JSON.parse(fs.readFileSync(await (await download).path(), 'utf8'))
  const { turn, time } = data.state
  const command = { id: 'old0', type: 'story_pay', tier: 2, source: 'system', params: { amount, what: '一支手錶', category: '購物', kind: 'spend', turn, items: [] } }
  const request = { id: 'cfold0', turn, command, title: `付款 ¥${amount}（一支手錶）`, summary: `故事裡花了 ¥${amount}，要付嗎？`, consequences: [], confirmLabel: '付', declineLabel: '不付', unanswered: '不回答就是不付' }
  data.state.pending.push(request)
  data.state.events.push({ id: 'eold0', type: 'confirmation_requested', turn, time, source: 'system', payload: { request } })
  const chooser = page.waitForEvent('filechooser')
  await dlg.getByRole('button', { name: '匯入存檔' }).click()
  await (await chooser).setFiles({ name: 'old.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) })
  await expect(dlg).toHaveCount(0)
}

test('舊存檔裡還在等回答的付款卡：按鈕寫付、不付，寫明不回答會怎樣，仍能回答', async ({ page }) => {
  const proj = test.info().project.name
  await start(page)
  await importOldPayCard(page, 3000)
  await expect(card(page).locator('.yes')).toHaveText('付')
  await expect(card(page).locator('.no')).toHaveText('不付')
  await expect(page.getByTestId('confirm-hint')).toContainText('不回答就是不付')
  await page.getByTestId('confirm-hint').scrollIntoViewIfNeeded()
  expect(await noOverflow(page)).toBe(true)
  await shot(page, `confirm-pay-${proj}`)
  await card(page).locator('.yes').click()
  await idle(page)
  await expect(card(page)).toHaveCount(0)
  await money(page, '¥100')
})
