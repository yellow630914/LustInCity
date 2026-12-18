import { test, expect, startGame, sendTurn, useScript, saveAndReload, shot, tab, type Script, type Page } from './fixtures'

/** 回合紀要沒有工具列按鈕：從狀態欄的「更早的紀要」進入（手機版要先展開側欄） */
async function openRecords(page: Page) {
  const toggle = page.getByRole('button', { name: '狀態欄', exact: true })
  if (await toggle.isVisible()) await toggle.click()
  await page.getByRole('button', { name: /更早的紀要/ }).click()
}

const script: Script = {
  intent: ['{"commands":[]}'],
  narration: ['（正文）'],
  extraction: ['{"narrativeLine":"主角在合租房裡和周以寧聊天","characters":[{"id":"roommate_zhou","name":"周以寧"}],"facts":[]}'],
  summarization: ['{"text":"這半個月主角都待在合租房，和室友周以寧漸漸熟了起來。","keyFacts":["周以寧在濱江金融區當行政助理"]}'],
}

test.describe('章節摘要', () => {
  test('設定、提示詞、世界書認得新任務', async ({ page }) => {
    await page.goto('/')
    await page.locator('nav.tools button', { hasText: '設定' }).click()
    const row = page.locator('dialog table.routes tr', { hasText: '章節摘要' })
    await expect(row).toBeVisible()
    await expect(row.locator('select')).toHaveValue('0')
    await page.locator('dialog').getByRole('button', { name: '關閉' }).click()
    await page.locator('nav.tools button', { hasText: '提示詞' }).click()
    await page.getByRole('button', { name: '任務', exact: true }).click()
    await page.getByRole('button', { name: '章節摘要', exact: true }).click()
    await expect(page.locator('.item .chip', { hasText: '鎖定' }).first()).toBeVisible()
    await tab(page, '世界書').click()
    await page.getByRole('button', { name: '條目', exact: true }).click()
    await page.getByTitle('新增條目').click()
    await expect(page.getByLabel('摘要', { exact: true })).toBeVisible()
  })

  test('16 輪後出現章節、檢視、讀檔、手機版', async ({ page }) => {
    test.setTimeout(180_000)
    await useScript(page, script)
    await startGame(page)
    for (let i = 1; i <= 16; i++) await sendTurn(page, `聊天 ${i}`)
    await expect(page.getByText(/章節摘要失敗/)).toHaveCount(0)

    await openRecords(page)
    const dlg = page.locator('dialog')
    await dlg.getByRole('button', { name: '章節', exact: true }).click()
    const card = dlg.getByTestId('chapter')
    await expect(card).toHaveCount(1)
    await expect(card).toContainText('第 1–15 輪')
    await expect(card).toContainText('周以寧漸漸熟了起來')
    await expect(card).toContainText('行政助理')
    await expect(card.getByText('#周以寧')).toBeVisible()
    await shot(page, 'chapter-card')
    const wide = page.viewportSize()!
    await page.setViewportSize({ width: 375, height: 700 })
    const box = await card.boundingBox()
    const dbox = await dlg.boundingBox()
    expect(box!.x + box!.width).toBeLessThanOrEqual(dbox!.x + dbox!.width + 1)
    expect(await card.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true)
    await shot(page, 'chapter-card-mobile')
    // 手機模擬的視窗被縮小後，固定定位的側欄會比看得到的區域高，捲動點不到最下面的按鈕：後面的步驟換回原本的視窗
    await page.setViewportSize(wide)
    await dlg.getByRole('button', { name: '關閉' }).click()

    await page.getByRole('button', { name: '檢視', exact: true }).click()
    const insp = page.locator('dialog')
    await insp.locator('nav.tabs button', { hasText: '章節摘要' }).click()
    await expect(insp).toContainText('要壓縮的回合紀要')
    await expect(insp).toContainText('第 15 輪')
    await insp.getByRole('button', { name: '關閉' }).click()

    await saveAndReload(page)
    await openRecords(page)
    await page.locator('dialog').getByRole('button', { name: '章節', exact: true }).click()
    await expect(page.locator('dialog').getByTestId('chapter')).toHaveCount(1)
  })

  test('舊設定沒有章節摘要路由時沿用記憶萃取的來源', async ({ page }) => {
    await page.addInitScript(() => {
      if (sessionStorage.getItem('__old')) return
      sessionStorage.setItem('__old', '1')
      const src = (n: string) => ({ name: n, provider: 'anthropic', configs: {} })
      localStorage.setItem('lustincity.settings', JSON.stringify({
        sources: [src('來源 1'), src('來源 2'), src('來源 3')],
        routes: { narration: 0, intent: 0, extraction: 1, tags: 0 }, fontSize: 17,
      }))
    })
    await page.goto('/')
    await page.locator('nav.tools button', { hasText: '設定' }).click()
    const dlg = page.locator('dialog')
    await expect(dlg.locator('table.routes tr', { hasText: '章節摘要' }).locator('select')).toHaveValue('1')
    await shot(page, 'chapter-settings')
  })
})
