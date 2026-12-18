// M4 白箱找到的 bug 的重現（假 AI，不花錢）。修好之前標 test.fail（預期失敗）；修好後這個測試會「意外通過」而變紅，
// 那時拿掉 test.fail 轉成一般的回歸測試。
// M4-WB-01：dev/bugs/2026-12-18-M4-WB-01.md
import { test, expect, startGame, sendTurn, useScript, statusPanel, shot } from './fixtures'
import type { Page } from '@playwright/test'

const dlg = (page: Page) => page.locator('dialog')
const node = (page: Page, id: string) => dlg(page).locator(`[data-testid="map-node"][data-id="${id}"]`)
const go = (page: Page, id: string) => node(page, id).locator(':scope > .main [data-testid="map-go"]')
const where = (page: Page) => statusPanel(page).locator('.where')

async function openMap(page: Page) {
  await page.getByTestId('map-open').click()
  await expect(dlg(page).getByTestId('map')).toBeVisible()
  const folds = dlg(page).locator('[data-testid="map-fold"][aria-expanded="false"]')
  for (let i = 0; i < 40 && (await folds.count()); i++) await folds.first().click()
}

test('M4-WB-01 在 23F 照正文新建的地點（萃取）進去之後，地圖回得了 23F 與大堂', async ({ page }) => {
  test.fail(true, 'M4-WB-01：萃取的 arrive 新建地點時丟掉 parentId，新地點沒有上層；回 23F 要「進入」居住層而被門禁擋下')
  const proj = test.info().project.name
  await useScript(page, {
    intent: ['{"commands":[]}'],
    narration: ['（正文）'],
    extraction: [
      // 第 1 輪：被帶上 23F（萃取照記）
      '{"narrativeLine":"被帶上 23F","scene":{"location":"fsic_23f"}}',
      // 第 2 輪：正文寫她推門進了走廊盡頭沒有門牌的儲藏室（萃取照正文新建地點並到達）
      '{"narrativeLine":"進了 23F 的儲藏室","scene":{"location":"23F 走廊盡頭的儲藏室","tags":["儲藏室"]}}',
    ],
  }, 7, { fixtures: false })
  await startGame(page)
  await sendTurn(page, '跟著室友上樓')
  await expect(where(page)).toContainText('23F')
  await sendTurn(page, '我在 23 樓走廊盡頭發現一間沒有門牌的小儲藏室，推門進去看看')
  await expect(where(page)).toContainText('儲藏室')
  await openMap(page)
  await shot(page, `wb-m4-01-trapped-${proj}`)
  // 期望：新地點掛在 23F 底下（04 §6.4「敘事新建的地點掛在哪一層，就在哪一層、承接那一層的門禁」），
  // 至少要走得回 23F 與大堂（只是走出一間儲藏室）
  await expect(go(page, 'fsic_23f')).toBeEnabled()
  await expect(go(page, 'fsic_1f')).toBeEnabled()
})

// M4-WB-02：dev/bugs/2026-12-18-M4-WB-02.md
test('M4-WB-02 萃取的 note_access 區域寫成地點 id 被拒絕時，本輪變化不出現程式用的 id', async ({ page }) => {
  test.fail(true, 'M4-WB-02：validateNote 用 echo 回顯原文，「沒有「fsic_1f」這個區域」把地點 id 顯示給玩家（INV-21）')
  await useScript(page, {
    intent: ['{"commands":[]}'],
    narration: ['阿Ken說他的員工卡只刷得開後場。'],
    extraction: ['{"narrativeLine":"問阿Ken住哪","commands":[{"type":"note_access","params":{"npc":"bartender_ken","level":"fsic_1f"}}]}'],
  }, 7, { fixtures: false })
  await startGame(page)
  await sendTurn(page, '我問阿Ken住在哪裡')
  const lines = (await page.locator('article.entry').last().getByTestId('change-line').allInnerTexts()).join('｜')
  expect(lines).toContain('記下門禁')
  expect(lines).not.toMatch(/fsic_|[a-z]+_[a-z0-9]+/)
})
