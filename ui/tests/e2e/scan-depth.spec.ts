// M2-fixes-ui 批 A：掃描深度的設定、檢索紀錄的「分數太低」、「只給敘事」鎖定
import { test, expect, startGame, sendTurn, useScript, inspectRecall, saveAndReload, shot, type Page, type Script } from './fixtures'

const script: Script = {
  intent: ['{"commands":[]}'],
  narration: ['周以寧窩在沙發上滑小紅書，笑得很開心。', '窗外下起了小雨。'],
  extraction: ['{}'],
}
const kn = async (page: Page) => (await inspectRecall(page)).items.filter((i) => i.id.startsWith('kn:st13#'))
const openSettings = async (page: Page) => {
  const bar = page.locator('header.topbar').getByRole('button', { name: '設定', exact: true })
  if (await bar.isVisible()) await bar.click()
  else await page.locator('nav.tools button', { hasText: '設定' }).click()
  return page.locator('dialog')
}
const closeDlg = async (page: Page) => {
  await page.locator('dialog').getByRole('button', { name: '關閉' }).click()
  await expect(page.locator('dialog')).toHaveCount(0)
}

test('掃描深度：設定、預設、玩家輸入、分數太低、存在設定不在存檔', async ({ page }) => {
  test.setTimeout(120_000)
  const proj = test.info().project.name
  await useScript(page, script)
  await startGame(page)
  for (const t of ['看看她在幹嘛', '發呆', '發呆']) await sendTurn(page, t)
  expect(await kn(page)).toHaveLength(0)

  let dlg = await openSettings(page)
  const def = dlg.getByTestId('scan-depth-default')
  const num = dlg.getByTestId('scan-depth')
  await expect(def).toBeChecked()
  await expect(num).toBeDisabled()
  await expect(dlg).toContainText('用世界的預設（1）')
  await def.uncheck()
  await num.fill('3')
  await num.blur()
  await dlg.getByTestId('scan-depth').scrollIntoViewIfNeeded()
  await shot(page, `scan-depth-settings-${proj}`)
  await closeDlg(page)
  await sendTurn(page, '發呆')
  const a = await kn(page)
  expect(a.find((i) => i.id === 'kn:st13#0')?.status).toBe('included')

  dlg = await openSettings(page)
  await dlg.getByTestId('scan-depth').fill('0')
  await dlg.getByTestId('scan-depth').blur()
  await closeDlg(page)
  await sendTurn(page, '發呆')
  expect(await kn(page)).toHaveLength(0)
  await sendTurn(page, '我也打開小紅書分享生活')
  const b = await kn(page)
  expect(b.find((i) => i.id === 'kn:st13#0')).toBeTruthy()

  // 分數太低
  await page.getByRole('button', { name: '檢視', exact: true }).click()
  const insp = page.locator('dialog')
  await insp.locator('nav.tabs button', { hasText: '敘事正文' }).click()
  const low = insp.locator('[data-testid=recall-item][data-id="kn:st13#1"]')
  await expect(low).toHaveAttribute('data-status', 'low')
  await expect(low).toContainText('分數太低')
  expect(Number(await low.evaluate((e) => getComputedStyle(e).opacity))).toBeLessThan(1)
  await shot(page, `scan-depth-low-${proj}`)
  await insp.getByLabel('只看載入的').check()
  await expect(low).toHaveCount(0)
  await insp.getByRole('button', { name: '關閉' }).click()

  await saveAndReload(page)
  dlg = await openSettings(page)
  await expect(dlg.getByTestId('scan-depth')).toHaveValue('0')
  await dlg.getByTestId('scan-depth-default').check()
  await closeDlg(page)
  await page.reload()
  dlg = await openSettings(page)
  await expect(dlg.getByTestId('scan-depth-default')).toBeChecked()
})

test('「只給敘事」鎖定只送正文、只有敘事看得到', async ({ page }) => {
  test.setTimeout(120_000)
  const proj = test.info().project.name
  await useScript(page, { intent: ['{"commands":[]}'], narration: ['（正文）'], extraction: ['{}'] })
  await page.goto('/')
  await page.locator('nav.tools button', { hasText: '世界書' }).click()
  await page.getByRole('button', { name: '條目', exact: true }).click()
  await page.getByTitle('新增條目').click()
  await page.getByLabel('常駐').check()
  const aud = page.getByTestId('lore-audience')
  await aud.check()
  const tasks = ['narration', 'intent', 'extraction', 'summarization'] as const
  for (const t of tasks) {
    const c = page.getByTestId(`lore-task-${t}`)
    if (await c.count()) {
      await expect(c).toBeDisabled()
      if (t === 'narration') await expect(c).toBeChecked()
      else await expect(c).not.toBeChecked()
    }
  }
  await aud.uncheck()
  await expect(page.getByTestId('lore-task-narration')).toBeEnabled()
  await aud.check()
  await page.getByLabel('內容').fill('地下室有一扇不對外開放的門。')
  await page.getByRole('button', { name: '儲存' }).click()
  await shot(page, `lore-narrator-only-${proj}`)

  await startGame(page)
  await sendTurn(page, '在家')
  await page.getByRole('button', { name: '檢視', exact: true }).click()
  const dlg = page.locator('dialog')
  await dlg.locator('nav.tabs button', { hasText: '敘事正文' }).click()
  await expect(dlg).toContainText('（敘事背景：主角目前不知道這件事，正文不要讓主角或旁白說破）')
  await expect(dlg).toContainText('地下室有一扇不對外開放的門。')
  await dlg.locator('nav.tabs button', { hasText: '意圖解析' }).click()
  await expect(dlg).not.toContainText('地下室有一扇')
})

test('設定的世界書一區在窄螢幕不溢出', async ({ page }) => {
  const proj = test.info().project.name
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto('/')
  await page.locator('nav.tools button', { hasText: '設定' }).click()
  const dlg = page.locator('dialog')
  const sec = dlg.locator('section', { hasText: '世界書' }).last()
  await sec.scrollIntoViewIfNeeded()
  expect(await dlg.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true)
  await shot(page, `scan-depth-narrow-${proj}`)
})
