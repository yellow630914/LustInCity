// M1-changes-ui 的驗收：本輪變化面板與撤銷（劇本模式）。
import { test, expect, startGame, sendTurn, useScript, useFixtures, saveAndReload, statusPanel, statusTab, shot, type Script } from './fixtures'
import type { Page } from '@playwright/test'

const script: Script = {
  intent: ['{"commands":[{"type":"fly","params":{}}]}', '{"commands":[]}'],
  narration: ['你在房間裡坐了很久，累得眼皮打架。', '你起身走走。'],
  extraction: [
    '{"narrativeLine":"枯坐","characters":[],"facts":["大堂酒吧晚上八點後才營業"],"commands":[{"type":"modify_energy","params":{"delta":-20}},{"type":"try_luck","params":{}}]}',
    '{}',
  ],
}
const ASK = '{"commands":[{"type":"test_sign_contract","params":{},"ask":true}]}'
const panels = (page: Page) => page.getByTestId('changes-panel')
const lines = (page: Page) => page.getByTestId('change-line')
const recordTitle = (page: Page, n = 0) => page.locator('footer.meta .record').nth(n).getAttribute('title')
const undoBtn = (line: ReturnType<Page['locator']>) => line.getByRole('button', { name: '撤銷', exact: true })

test('本輪變化：四行、撤銷連動狀態欄與紀要、存讀檔、舊的一輪不能撤銷', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, script)
  await startGame(page)
  await statusTab(page, '其他')
  await expect(statusPanel(page)).toContainText('80/100')

  await sendTurn(page, '坐一下')
  await expect(panels(page)).toHaveCount(1)
  await expect(panels(page).locator('summary')).toHaveText('本輪變化（4）')
  await expect(lines(page)).toHaveCount(4)
  await expect(lines(page).nth(0)).toContainText('沒有發生：這個行動：遊戲裡沒有對應的規則')
  await expect(lines(page).nth(1)).toContainText('大堂酒吧晚上八點後才營業')
  await expect(lines(page).nth(2)).toContainText('精力 -20')
  await expect(lines(page).nth(3)).toContainText('沒有記錄：碰運氣：結果要在寫正文之前由遊戲判定，正文寫的結果沒有記錄')
  await expect(lines(page).nth(0)).not.toContainText('AI 嘗試')
  await expect(lines(page).nth(3)).not.toContainText('已拒絕')
  await expect(undoBtn(lines(page).nth(0))).toHaveCount(0)
  await expect(undoBtn(lines(page).nth(1))).toBeVisible()
  await expect(undoBtn(lines(page).nth(2))).toBeVisible()
  await expect(undoBtn(lines(page).nth(3))).toHaveCount(0)
  await expect(statusPanel(page)).toContainText('60/100')
  expect(await recordTitle(page)).toContain('大堂酒吧晚上八點後才營業')
  await shot(page, `changes-2-${proj}`)

  await undoBtn(lines(page).nth(2)).click()
  await expect(lines(page).nth(2)).toContainText('已撤銷')
  await expect(lines(page).nth(2)).toHaveClass(/undone/)
  await expect(undoBtn(lines(page).nth(2))).toHaveCount(0)
  await expect(statusPanel(page)).toContainText('80/100')

  await undoBtn(lines(page).nth(1)).click()
  await expect(lines(page).nth(1)).toContainText('已撤銷')
  expect(await recordTitle(page)).toBe('[9/1（週一，第 1 天）09:05｜老小區合租房] 枯坐')
  await shot(page, `changes-4-${proj}`)

  await saveAndReload(page)
  await expect(lines(page)).toHaveCount(4)
  await expect(lines(page).filter({ hasText: '已撤銷' })).toHaveCount(2)
  await expect(page.getByRole('button', { name: '撤銷', exact: true })).toHaveCount(0)
  await expect(statusPanel(page)).toContainText('80/100')

  await sendTurn(page, '起來走走')
  await expect(panels(page)).toHaveCount(1)
  const first = panels(page).first()
  await expect(first.locator('summary')).toHaveText('本輪變化（4）')
  await expect(first).not.toHaveAttribute('open', '')
  await first.locator('summary').click()
  await expect(first).toHaveAttribute('open', '')
  await expect(page.getByRole('button', { name: '撤銷', exact: true })).toHaveCount(0)
  await shot(page, `changes-6-${proj}`)
})

test('本輪變化：等待確認的那一行', async ({ page }) => {
  await useScript(page, { intent: [ASK, '{"commands":[]}'], narration: ['經理把合約推到你面前。', '你在合約上簽了名。'], extraction: ['{}'] })
  await startGame(page)
  await sendTurn(page, '好吧……')
  await expect(lines(page)).toHaveCount(1)
  await expect(lines(page).first()).toContainText('需要確認：簽署：測試合約')
  await expect(lines(page).first()).toContainText('等待回答')
  await expect(page.getByRole('button', { name: '撤銷', exact: true })).toHaveCount(0)
})

test('真 AI：疲勞與新消息被萃取成變化，可撤銷 @ai', async ({ page }) => {
  await useFixtures(page)
  await startGame(page)
  await sendTurn(page, '我去健身房跑了一小時，累得不行。')
  await shot(page, 'ai-changes')
  const n = await lines(page).count()
  if (n) {
    const undoable = page.getByRole('button', { name: '撤銷', exact: true })
    if (await undoable.count()) {
      await undoable.first().click()
      await expect(lines(page).filter({ hasText: '已撤銷' })).toHaveCount(1)
    }
  }
})
