// M2-fixes-ui 批 B：已經不成立的已知事實、整理的那一行
import { test, expect, startGame, sendTurn, useScript, saveAndReload, statusPanel, shot, type Page, type Script } from './fixtures'

const small = Array.from({ length: 19 }, (_, i) => `合租房的小事${i + 1}`)
const zhou = { id: 'roommate_zhou', name: '周以寧', role: 'present' }
const script: Script = {
  intent: ['{"commands":[]}'],
  narration: ['（正文）'],
  extraction: [
    JSON.stringify({ narrativeLine: '和周以寧聊了很多', characters: [zhou], facts: ['主角欠周以寧兩百元', '周以寧約主角週六去看展', ...small] }),
    JSON.stringify({ narrativeLine: '主角還了周以寧一百元', characters: [zhou], facts: ['主角還了周以寧一百元'] }),
  ],
  summarization: ['{"expired":["{{id:周以寧約主角週六去看展}}"],"merged":[{"from":["{{id:合租房的小事1}}","{{id:合租房的小事2}}"],"text":"合租房的小事1、2都處理好了"}]}'],
}

/** 手機版狀態欄收在側欄：切換開關（桌機沒有按鈕，什麼都不做） */
async function togglePanel(page: Page) {
  const toggle = page.getByRole('button', { name: '狀態欄', exact: true })
  if (await toggle.isVisible()) await toggle.click()
}
const isOpen = (page: Page) => page.locator('aside.status').evaluate((e) => e.getBoundingClientRect().width > 0 && getComputedStyle(e).visibility !== 'hidden')
async function openPanel(page: Page) {
  if (!(await isOpen(page).catch(() => false))) await togglePanel(page)
}
async function closePanel(page: Page) {
  if (page.viewportSize()!.width < 700 && (await isOpen(page))) await togglePanel(page)
}

test('已知事實：已經不成立的、整理的那一行', async ({ page }) => {
  test.setTimeout(120_000)
  const proj = test.info().project.name
  await useScript(page, script)
  await startGame(page)
  await sendTurn(page, '和周以寧聊天')
  await openPanel(page)
  const panel = statusPanel(page)
  await panel.locator('summary', { hasText: '已知事實（21）' }).click()
  await expect(panel.getByTestId('known-facts')).toContainText('周以寧約主角週六去看展')
  await expect(panel.getByTestId('facts-past')).toHaveCount(0)

  await closePanel(page)
  await sendTurn(page, '還她一百元')
  const lines = page.getByTestId('change-line')
  const tidy = lines.filter({ hasText: '整理已知事實：1 條已經不成立、2 條合併成 1 條' })
  await expect(tidy).toHaveCount(1)
  await expect(tidy.getByRole('button', { name: '撤銷', exact: true })).toHaveCount(0)
  await expect(lines.filter({ hasText: '主角還了周以寧一百元' }).getByRole('button', { name: '撤銷', exact: true })).toBeVisible()

  await openPanel(page)
  await expect(panel.locator('summary', { hasText: '已知事實（20）' })).toBeVisible()
  const facts = panel.getByTestId('known-facts')
  await expect(facts).toContainText('合租房的小事1、2都處理好了（整理過）')
  await expect(facts).toContainText('主角還了周以寧一百元')
  await expect(facts).not.toContainText('周以寧約主角週六去看展')
  await expect(facts).not.toContainText('合租房的小事1，')
  const past = panel.getByTestId('facts-past')
  await past.locator('summary').click()
  await expect(past.locator('summary')).toHaveText('已經不成立的（3）')
  const rows = past.getByTestId('fact-past')
  await expect(rows).toHaveCount(3)
  const exp = rows.filter({ hasText: '周以寧約主角週六去看展' })
  await expect(exp).toContainText('已過期')
  expect(await exp.locator('s').evaluate((e) => getComputedStyle(e).textDecorationLine)).toContain('line-through')
  const merged = rows.filter({ hasText: '合租房的小事2' })
  await expect(merged).toContainText('已合併')
  await expect(merged).toHaveAttribute('title', '合租房的小事1、2都處理好了')
  await shot(page, `facts-past-${proj}`)

  // 撤銷最新一條事實
  await closePanel(page)
  await lines.filter({ hasText: '主角還了周以寧一百元' }).getByRole('button', { name: '撤銷', exact: true }).click()
  await openPanel(page)
  await expect(panel.locator('summary', { hasText: '已知事實（19）' })).toBeVisible()
  await expect(panel.getByTestId('facts-past').locator('summary')).toHaveText('已經不成立的（3）')

  await saveAndReload(page)
  await openPanel(page)
  await expect(panel.locator('summary', { hasText: '已知事實（19）' })).toBeVisible()
  await expect(panel.getByTestId('facts-past').locator('summary')).toHaveText('已經不成立的（3）')

  // 窄螢幕不溢出
  await page.setViewportSize({ width: 375, height: 800 })
  await openPanel(page)
  const ok = await panel.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)
  expect(ok).toBe(true)
  await shot(page, `facts-narrow-${proj}`)
})
