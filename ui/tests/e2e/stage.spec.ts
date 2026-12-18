// M4-stage-ui 的驗收：真的 M4 模組（門禁、營業時段、偶遇）與四季國際中心資料在介面上的樣子；回到這一輪之前（ADR 0040）。
// 一律用真模組（fixtures: false）與魔都迷途的預設世界；文字照引擎給的比對，不寫死引擎沒給的字。
import { test, expect, startGame, sendTurn, useScript, statusPanel, shot, saveAndReload } from './fixtures'
import type { Page } from '@playwright/test'

const NONE = '{"commands":[]}'
const dlg = (page: Page) => page.locator('dialog')
const node = (page: Page, id: string) => dlg(page).locator(`[data-testid="map-node"][data-id="${id}"]`)
const REAL = { fixtures: false } as const
/** 打字的一輪：萃取結果把時間與地點定在某處（讓「等到晚上」成立） */
const at = (location: string, time: string) => `{"narrativeLine":"時間過去了","scene":{"location":"${location}","time":"${time}"}}`

async function openMap(page: Page) {
  await page.getByTestId('map-open').click()
  await expect(dlg(page).getByTestId('map')).toBeVisible()
  const folds = dlg(page).locator('[data-testid="map-fold"][aria-expanded="false"]')
  for (let i = 0; i < 30 && (await folds.count()); i++) await folds.first().click()
}
const closeDlg = async (page: Page) => {
  await dlg(page).getByRole('button', { name: '關閉' }).click()
  await expect(dlg(page)).toHaveCount(0)
}
const when = (page: Page) => statusPanel(page).locator('.when').innerText()
const where = (page: Page) => statusPanel(page).locator('.where')
const notes = (page: Page, id: string) => node(page, id).getByTestId('map-note').first()
const reasonOf = (page: Page, id: string) => node(page, id).getByTestId('map-reason').first()
const go = (page: Page, id: string) => node(page, id).getByTestId('map-go').first()

test('A 門禁：41F 灰掉，理由是高區的那一句；打字去 41 樓同一句被拒絕', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: ['{"commands":[{"type":"move","params":{"to":"fsic_41f"}}]}'], narration: ['她在電梯前停下。'], extraction: ['{}'] }, undefined, REAL)
  await startGame(page)
  await openMap(page)
  const f41 = node(page, 'fsic_41f')
  await expect(go(page, 'fsic_41f')).toBeDisabled()
  const reason = (await reasonOf(page, 'fsic_41f').innerText()).trim()
  expect(reason.length).toBeGreaterThan(0)
  // 區域本身（高區）、居住層、酒店也標了門禁與理由
  for (const id of ['fsic_high', 'fsic_residential', 'fsic_hotel']) {
    const n = node(page, id)
    if (await n.count()) {
      await expect(n.getByTestId('map-reason').first()).toContainText(/\S/)
      await expect(go(page, id)).toBeDisabled()
    }
  }
  await expect(node(page, 'fsic_1f').getByTestId('map-go').first()).toBeEnabled()
  await shot(page, `stage-map-locked-${proj}`)
  await f41.scrollIntoViewIfNeeded()
  await closeDlg(page)
  // 打字：拒絕的是同一句
  await sendTurn(page, '去 41 樓')
  await expect(page.locator('main').getByText(reason).first()).toBeVisible()
  await expect(where(page)).toContainText('合租房')
})

test('B 營業時段：白天與晚上開的單位不同，註記與灰掉的理由一致', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: [NONE], narration: ['時間過去了。'], extraction: [at('old_compound', '21:00')] }, undefined, REAL)
  await startGame(page)
  expect(await when(page)).toContain('09:00')
  await openMap(page)
  // 白天：新創公司開、KTV 沒開
  await expect(notes(page, 'fsic_15f_startup')).toContainText('營業中')
  await expect(go(page, 'fsic_15f_startup')).toBeEnabled()
  const ktvNote = (await notes(page, 'fsic_15f_ktv').innerText()).trim()
  expect(ktvNote).toContain('到達時沒開')
  await expect(go(page, 'fsic_15f_ktv')).toBeDisabled()
  await expect(reasonOf(page, 'fsic_15f_ktv')).toContainText(ktvNote)
  await shot(page, `stage-map-hours-day-${proj}`)
  await closeDlg(page)
  // 等到晚上（一輪把時間定在 21:00），反過來
  await sendTurn(page, '一直待到晚上')
  expect(await when(page)).toContain('21:00')
  await openMap(page)
  await expect(go(page, 'fsic_15f_ktv')).toBeEnabled()
  await expect(notes(page, 'fsic_15f_ktv')).toContainText('營業中')
  await expect(notes(page, 'fsic_15f_startup')).toContainText('到達時沒開')
  await expect(go(page, 'fsic_15f_startup')).toBeDisabled()
  await expect(reasonOf(page, 'fsic_15f_startup')).toContainText(await notes(page, 'fsic_15f_startup').innerText())
  await shot(page, `stage-map-hours-night-${proj}`)
})

test('C 卡包面板在「物品」頁；沒有卡時寫沒有門禁卡', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: [NONE], narration: ['x'], extraction: ['{}'] }, undefined, REAL)
  await startGame(page)
  // 手機版要先展開狀態欄
  const toggle = page.getByRole('button', { name: '狀態欄', exact: true })
  if (await toggle.isVisible()) await toggle.click()
  const tabBtn = statusPanel(page).getByTestId('status-tabs-tab').filter({ hasText: '物品' })
  await tabBtn.click()
  const open = statusPanel(page).getByTestId('status-panel-open').filter({ hasText: /卡/ })
  await expect(open).toHaveCount(1)
  await open.click()
  await expect(dlg(page)).toContainText('沒有門禁卡')
  await shot(page, `stage-cards-${proj}`)
})

test('D 從地圖回大堂：不呼叫正文，系統紀錄，地點是大堂', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: [NONE], narration: ['不該被用到。'], extraction: ['{"narrativeLine":"被帶上 23F","scene":{"location":"fsic_23f"}}'] }, 7, REAL)
  await startGame(page)
  await sendTurn(page, '跟著室友上樓')
  await expect(where(page)).toContainText('23F')
  const calls0 = await page.evaluate(() => window.__LIC_E2E__!.calls!.length)
  await openMap(page)
  await go(page, 'fsic_1f').click()
  await expect(dlg(page)).toHaveCount(0)
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 30_000 })
  await expect(where(page)).toContainText('大堂')
  const calls = await page.evaluate(() => window.__LIC_E2E__!.calls!.map((c) => c.task))
  // 偶遇是短場景時會多一次正文與萃取：沒有偶遇或只是一句描寫時，一次都沒有
  const extra = calls.length - calls0
  expect([0, 2]).toContain(extra)
  // 種子 7：這一趟沒有偶遇的短場景，所以是一筆系統紀錄；偶遇若是一句話，會寫在同一筆紀錄裡
  if (extra === 0) await expect(page.locator('article.entry[data-quiet="1"]')).toHaveCount(1)
  console.log(`stage D seed 7: 正文與萃取多呼叫 ${extra} 次`)
  await shot(page, `stage-lobby-${proj}`)
})

test('E 回到這一輪之前：地圖移動後倒回，地點與時間回原樣，並能切回原本那一輪', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: [NONE], narration: ['正文。'], extraction: ['{}'] }, 3, REAL)
  await startGame(page)
  const t0 = await when(page)
  const w0 = await where(page).innerText()
  await openMap(page)
  await go(page, 'fsic_1f').click()
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 30_000 })
  const t1 = await when(page)
  expect(t1).not.toBe(t0)
  await expect(where(page)).toContainText('大堂')
  const btn = page.getByTestId('rewind')
  await expect(btn).toBeEnabled()
  await shot(page, `stage-rewind-btn-${proj}`)
  await btn.click()
  await expect(page.getByTestId('rewound')).toBeVisible()
  expect(await when(page)).toBe(t0)
  expect(await where(page).innerText()).toBe(w0)
  await expect(page.locator('article.entry')).toHaveCount(0)
  // 地圖也回到原樣
  await openMap(page)
  await expect(node(page, 'old_compound').getByTestId('map-here')).toBeVisible()
  await closeDlg(page)
  await shot(page, `stage-rewound-${proj}`)
  // 讀檔後還在
  await saveAndReload(page)
  expect(await when(page)).toBe(t0)
  // 照既有的分支切換：重新走同一輪，版本切換看得到原本那一版
  await openMap(page)
  await go(page, 'fsic_1f').click()
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('version-switch')).toContainText('2/2')
  await page.getByTestId('version-prev').click()
  await expect(page.getByTestId('version-switch')).toContainText('1/2')
  expect(await when(page)).toBe(t1)
})

test('F 倒回後按「切回原本那一輪」；沒有可倒回的一輪時沒有按鈕', async ({ page }) => {
  await useScript(page, { intent: [NONE], narration: ['正文。'], extraction: ['{}'] }, 3, REAL)
  await startGame(page)
  await expect(page.getByTestId('rewind')).toHaveCount(0)
  await openMap(page)
  await go(page, 'fsic_1f').click()
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 30_000 })
  const t1 = await when(page)
  await page.getByTestId('rewind').click()
  await page.getByTestId('unrewind').click()
  await expect(page.getByTestId('rewound')).toHaveCount(0)
  expect(await when(page)).toBe(t1)
  await expect(where(page)).toContainText('大堂')
  await expect(page.locator('article.entry')).toHaveCount(1)
})

test('G 連續倒回兩次，再一步一步切回', async ({ page }) => {
  await useScript(page, { intent: [NONE], narration: ['正文。'], extraction: ['{}'] }, 3, REAL)
  await startGame(page)
  const t0 = await when(page)
  await openMap(page)
  await go(page, 'fsic_1f').click()
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 30_000 })
  const t1 = await when(page)
  await sendTurn(page, '在大堂坐一會')
  const t2 = await when(page)
  await expect(page.locator('article.entry')).toHaveCount(2)
  await page.getByTestId('rewind').click()
  expect(await when(page)).toBe(t1)
  await expect(page.locator('article.entry')).toHaveCount(1)
  await page.getByTestId('rewind').click()
  expect(await when(page)).toBe(t0)
  await expect(page.locator('article.entry')).toHaveCount(0)
  await expect(page.getByTestId('rewound')).toContainText('2 次')
  await page.getByTestId('unrewind').click()
  expect(await when(page)).toBe(t1)
  await expect(page.locator('article.entry')).toHaveCount(1)
  await page.getByTestId('unrewind').click()
  expect(await when(page)).toBe(t2)
  await expect(page.locator('article.entry')).toHaveCount(2)
  await expect(page.getByTestId('rewound')).toHaveCount(0)
})
