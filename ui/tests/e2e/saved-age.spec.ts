// 存檔裡有人的年齡不合格：整份不開，寫出是誰，留在原本的畫面；別的存檔照開（16 章 §1；ADR 0074）
import { test, expect, sendTurn, useScript, startGame, quickSave, leaveGame, loadSave, savedText, shot, type Page } from './fixtures'

type Saved = { state: { turn: number; protagonist: { age: number }; npcs: Record<string, { name: string; age: number }> } }
const WHO = '「蔣知予」年齡要 18 歲以上（寫的是 16）'
const toast = (page: Page) => page.locator('.toast')
const slots = async (page: Page) => {
  await page.getByRole('button', { name: '讀取存檔' }).click()
  const rows = page.locator('dialog li.row')
  await expect(rows.first()).toBeVisible()
  const n = await rows.count()
  await page.locator('dialog').getByRole('button', { name: '關閉' }).click()
  return n
}

test('重新整理後繼續、讀取、匯入：不合格的存檔不開，寫出是誰；內容沒有被改，別的存檔照開', async ({ page }) => {
  await useScript(page, {
    intent: ['{"commands":[]}'], narration: ['（正文）'],
    extraction: ['{"narrativeLine":"遇到人","characters":[{"id":"startup_jiang","role":"present"}],"facts":[]}'],
  })
  await startGame(page)
  await sendTurn(page, '看看四周')
  await quickSave(page)
  await expect.poll(async () => (await savedText(page, 'quick')).length).toBeGreaterThan(100)
  await sendTurn(page, '去樓上走走')
  await expect.poll(async () => (JSON.parse(await savedText(page, 'auto')) as Saved).state.turn).toBe(2)
  const good = await savedText(page, 'auto')
  const data = JSON.parse(good) as Saved
  Object.values(data.state.npcs).find((n) => n.name === '蔣知予')!.age = 16
  const bad = JSON.stringify(data)

  // 重新整理 → 繼續遊戲（最新的是自動存檔）：留在首頁
  await page.reload()
  await savedText(page, 'auto', bad)
  await page.getByRole('button', { name: /繼續遊戲/ }).click()
  await expect(toast(page)).toHaveText(`讀檔失敗：${WHO}`)
  await shot(page, `saved-age-home-${test.info().project.name}`)
  await expect(page.getByRole('button', { name: /繼續遊戲/ })).toBeVisible()
  await expect(page.locator('footer.inputbar')).toHaveCount(0)
  expect(await savedText(page, 'auto')).toBe(bad)

  // 匯入同一份：不開，也不多一個存檔
  const before = await slots(page)
  const upload = async (text: string) => {
    await page.getByRole('button', { name: '讀取存檔' }).click()
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: '匯入存檔' }).click()])
    await chooser.setFiles({ name: 'save.json', mimeType: 'application/json', buffer: Buffer.from(text) })
  }
  await upload(bad)
  await expect(toast(page)).toHaveText(`匯入失敗：${WHO}`)
  await page.locator('dialog').getByRole('button', { name: '關閉' }).click()
  expect(await slots(page)).toBe(before)

  // 別的存檔照開；沒改過的那一份匯入也照開
  await loadSave(page)
  await leaveGame(page)
  await upload(good)
  await expect(page.locator('footer.inputbar textarea')).toBeVisible()
  await expect(page.locator('main')).toContainText('去樓上走走')
})
