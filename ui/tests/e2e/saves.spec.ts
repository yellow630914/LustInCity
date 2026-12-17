// 存檔放 IndexedDB：舊存檔搬家、大存檔、重新整理、匯出匯入。
import fs from 'node:fs'
import { test, expect, startGame, sendTurn, useScript, quickSave, leaveGame, loadSave, saveAndReload, shot, type Script } from './fixtures'

const script = (body: string): Script => ({ intent: ['{"commands":[]}'], narration: [body], extraction: ['{}'] })
const lastBody = (page: import('@playwright/test').Page) => page.locator('.story').getByText(/\S/).last()

/** 讀 IndexedDB 裡 data 的字串長度 */
const idbLength = (page: import('@playwright/test').Page, slot: string) =>
  page.evaluate(
    (sl) =>
      new Promise<number>((resolve, reject) => {
        const req = indexedDB.open('lustincity-saves')
        req.onerror = () => reject(req.error)
        req.onsuccess = () => {
          const g = req.result.transaction('data').objectStore('data').get(sl)
          g.onsuccess = () => resolve(typeof g.result === 'string' ? g.result.length : -1)
          g.onerror = () => reject(g.error)
        }
      }),
    slot,
  )

test('舊的 localStorage 存檔第一次啟動時搬進 IndexedDB', async ({ page, browser }) => {
  // 先跑一輪取得真實的存檔 JSON（用 localStorage 的舊格式不存在了，所以從 IndexedDB 讀）
  await useScript(page, script('（舊存檔的正文）'))
  await startGame(page, { name: '搬家測試' })
  await sendTurn(page, '看看四周')
  await quickSave(page)
  await expect.poll(() => idbLength(page, 'quick')).toBeGreaterThan(0)
  const json = await page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        const req = indexedDB.open('lustincity-saves')
        req.onsuccess = () => {
          const g = req.result.transaction('data').objectStore('data').get('quick')
          g.onsuccess = () => resolve(g.result as string)
        }
      }),
  )
  // 改成 M2 之前的格式：人物的 facts 換回 notes，沒有時間線
  const data = JSON.parse(json)
  for (const n of Object.values(data.state.npcs) as any[]) {
    n.notes = ['舊筆記一']
    delete n.facts
    delete n.lastSeenTime
  }
  delete data.timeline
  const oldJson = JSON.stringify(data)
  const ctx = await browser.newContext()
  const p2 = await ctx.newPage()
  const meta = [{ slot: 'old1', title: '舊的存檔', savedAt: 1, turn: 1, time: '第 1 天 09:05', location: '老小區合租房', gameId: 'gold' }]
  await p2.addInitScript(([m, j]) => {
    if (sessionStorage.getItem('__seeded')) return
    sessionStorage.setItem('__seeded', '1')
    localStorage.setItem('lustincity.saves', m)
    localStorage.setItem('lustincity.save.old1', j)
  }, [JSON.stringify(meta), oldJson] as const)
  await p2.goto('/')
  await p2.getByRole('button', { name: '讀取存檔' }).click()
  await expect(p2.locator('dialog li.row', { hasText: '舊的存檔' })).toBeVisible()
  await p2.locator('dialog li.row', { hasText: '舊的存檔' }).getByRole('button', { name: '讀取' }).click()
  await expect(p2.locator('footer.inputbar textarea')).toBeVisible()
  await expect(p2.getByText('（舊存檔的正文）').first()).toBeVisible()
  expect(await p2.evaluate(() => localStorage.getItem('lustincity.save.old1'))).toBeNull()
  expect(await p2.evaluate(() => localStorage.getItem('lustincity.saves'))).toBeNull()
  await ctx.close()
})

test('大存檔、重新整理、讀回後可以繼續', async ({ page }) => {
  const big = '大'.repeat(20_000)
  await useScript(page, script(big))
  await startGame(page, { name: '大存檔' })
  for (let i = 0; i < 3; i++) await sendTurn(page, `第 ${i + 1} 輪`)
  await quickSave(page)
  await expect(page.getByText('已快速存檔')).toBeVisible()
  await expect(page.getByText(/存檔失敗/)).toHaveCount(0)
  await expect.poll(() => idbLength(page, 'quick')).toBeGreaterThan(100_000)
  console.log('storage estimate', JSON.stringify(await page.evaluate(async () => { const e = await navigator.storage.estimate(); return { quota: e.quota, usage: e.usage } })))

  await leaveGame(page)
  await loadSave(page)
  await expect(page.getByText(big.slice(0, 50)).last()).toBeVisible()
  await sendTurn(page, '再一輪')
  await expect(page.locator('footer.inputbar textarea')).toBeVisible()

  // saveAndReload 流程
  await saveAndReload(page)
  await expect(page.getByText(big.slice(0, 50)).last()).toBeVisible()

  // 重新整理 → 繼續遊戲
  await page.reload()
  const cont = page.getByRole('button', { name: /繼續遊戲/ })
  await expect(cont).toBeVisible()
  await cont.click()
  await expect(page.locator('footer.inputbar textarea')).toBeVisible()
  await expect(page.getByText(big.slice(0, 50)).last()).toBeVisible()
})

test('匯出再匯入；存檔對話框有說明', async ({ page }, info) => {
  await useScript(page, script('（匯出測試的正文）'))
  await startGame(page, { name: '匯出測試' })
  await sendTurn(page, '看看四周')
  await quickSave(page)
  await page.getByRole('button', { name: '存讀檔' }).click()
  const dlg = page.locator('dialog')
  await expect(dlg.getByText('存檔在這個瀏覽器裡；清除網站資料會一起刪掉，重要的進度請「匯出」備份。')).toBeVisible()
  await shot(page, `saves-dialog-${info.project.name}`)
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dlg.locator('li.row', { hasText: '快速存檔' }).getByRole('button', { name: '匯出' }).click(),
  ])
  const file = await download.path()
  const text = fs.readFileSync(file!, 'utf8')
  expect(JSON.parse(text).version).toBe(2)
  await dlg.getByRole('button', { name: '關閉' }).click()
  await leaveGame(page)
  // 匯入
  await page.getByRole('button', { name: '讀取存檔' }).click()
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: '匯入存檔' }).click(),
  ])
  await chooser.setFiles({ name: 'save.json', mimeType: 'application/json', buffer: Buffer.from(text) })
  await expect(page.locator('footer.inputbar textarea')).toBeVisible()
  await expect(page.getByText('（匯出測試的正文）').first()).toBeVisible()
})
