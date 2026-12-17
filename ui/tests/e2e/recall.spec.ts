// M2-recall-ui：「檢視」看得到每一輪送了哪些記憶、分數與理由
import { test, expect, startGame, sendTurn, useScript, inspectRecall, shot } from './fixtures'

const MOVE_BAR = '{"commands":[{"type":"move","params":{"to":"fsic_1f"}}],"summary":"去大堂酒吧"}'
const MOVE_HOME = '{"commands":[{"type":"move","params":{"to":"old_compound"}}],"summary":"回家"}'
const RECALL = '{"commands":[],"summary":"問阿Ken錢的事","recall":["阿Ken","欠的錢"]}'
// 每輪約 15000 token：最近正文只裝得下最後三輪，第 1 輪的紀要才會以記憶段載入
const LONG_BODY = '（正文）' + '雨從傍晚一直下到現在，窗玻璃上的水痕慢慢往下爬。'.repeat(600)
const script = {
  intent: [MOVE_BAR, MOVE_HOME, '{"commands":[]}', MOVE_BAR, RECALL],
  narration: [LONG_BODY],
  extraction: [
    '{"narrativeLine":"主角在大堂酒吧向阿Ken借了兩百元，說好月底還","characters":[{"id":"bartender_ken","role":"present"}],"facts":["主角欠阿Ken兩百元，說好月底還"],"importance":4}',
    '{"narrativeLine":"主角回到合租房","characters":[{"id":"roommate_zhou","role":"present"}],"facts":[]}',
    '{"narrativeLine":"主角和周以寧一起吃晚飯","characters":[{"id":"roommate_zhou","role":"present"}],"facts":[]}',
    '{"narrativeLine":"主角又來到大堂酒吧","characters":[{"id":"bartender_ken","role":"present"}],"facts":[]}',
    '{}',
  ],
}

test('檢視：每一輪送出的記憶、分數與理由', async ({ page }) => {
  test.setTimeout(120_000)
  await useScript(page, script)
  await startGame(page)
  for (const t of ['去大堂酒吧找阿Ken借錢', '回家', '和周以寧吃晚飯', '再去酒吧', '問阿Ken：上次借的錢，月底還可以嗎？']) await sendTurn(page, t)

  await page.getByRole('button', { name: '檢視', exact: true }).click()
  const dlg = page.locator('dialog')
  await dlg.locator('nav.tabs button', { hasText: '敘事正文' }).click()
  const box = dlg.getByTestId('recall')
  await expect(box.locator('summary')).toHaveText(/送出的記憶（載入 [1-9]\d*／候選 \d+）/)
  await shot(page, `recall-${test.info().project.name}`)

  const q = dlg.getByTestId('recall-query')
  await expect(q).toContainText('回想線索：阿Ken、欠的錢')
  await expect(q).toContainText('在場：阿Ken')
  await expect(q).toContainText('地點：四季國際中心 1F 大堂')
  await expect(q).toContainText('提到：無') // ADR 0025：提到的人只從玩家這一輪的話與回想線索找，不再看最近的正文

  const r1 = dlg.locator('[data-testid=recall-item][data-id="rec:rec1"]')
  await expect(r1).toHaveAttribute('data-status', 'included')
  await expect(r1).toContainText('載入')
  await expect(r1).toContainText('回想線索')
  await expect(r1).toContainText('在場：阿Ken')
  await expect(dlg.locator('[data-testid=recall-item][data-id="rec:rec4"]')).toHaveAttribute('data-status', 'covered')

  await dlg.getByLabel('只看載入的').check()
  const statuses = await dlg.getByTestId('recall-item').evaluateAll((els) => els.map((e) => e.getAttribute('data-status')))
  expect(statuses.length).toBeGreaterThan(0)
  expect(new Set(statuses)).toEqual(new Set(['included']))
  await dlg.getByLabel('只看載入的').uncheck()

  // 不溢出對話框
  const overflow = await dlg.getByTestId('recall').evaluate((el) => el.scrollWidth > el.clientWidth + 1)
  expect(overflow).toBe(false)

  await dlg.locator('nav.tabs button', { hasText: '意圖解析' }).click()
  await expect(dlg.locator('pre.text').first()).toBeVisible() // 不報錯；有 recall 就畫，沒有就不畫
  await dlg.getByRole('button', { name: '關閉' }).click()

  const rec = await inspectRecall(page)
  expect(rec.focus).toContain('回想線索')
  expect(rec.items.find((i) => i.id === 'rec:rec1')?.status).toBe('included')
})
