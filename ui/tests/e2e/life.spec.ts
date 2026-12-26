// M3-life-ui 的驗收（附錄 C 階段 3）：真的 M3 模組（身體、經濟、衣著、物品、人際）在介面上能用；狀態欄與人物頁依分頁（ADR 0035）。
// 劇本模式、fixtures: false：只有魔都迷途自己的模組，沒有測試模組。
import { test, expect, startGame, sendTurn, useScript, saveAndReload, statusPanel, inspectBrief, deviceHome, openApp, devicePage, openPanel, closePanel, showSection, shot, openHero, pickSlot } from './fixtures'
import type { Page } from '@playwright/test'

const dlg = (page: Page) => page.locator('dialog')
const staged = (page: Page) => page.getByTestId('staged-command')
const lines = (page: Page) => page.getByTestId('change-line')
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
const tabBtn = (page: Page, title: string) => statusPanel(page).getByTestId('status-tabs-tab').filter({ hasText: title })
const group = (page: Page, id: string) => statusPanel(page).locator(`[data-testid="status-group"][data-id="${id}"]`)
const section = (page: Page, id: string) => page.locator('dialog, [data-testid="device-page"]').locator(`[data-testid="panel-section"][data-id="${id}"]`)

/** 狀態欄切到某一頁（手機版狀態欄收在側欄裡：用程式點） */
async function goTab(page: Page, title: string) {
  await tabBtn(page, title).evaluate((el) => (el as HTMLElement).click())
  await expect(tabBtn(page, title)).toHaveAttribute('aria-selected', 'true')
}
async function closeDlg(page: Page) {
  await dlg(page).getByRole('button', { name: '關閉' }).click()
  await expect(dlg(page)).toHaveCount(0)
}
async function openPeople(page: Page) {
  await page.getByRole('button', { name: '人物', exact: true }).click()
  await expect(dlg(page)).toBeVisible()
}
/** 手機版狀態欄收在側欄裡：截圖時打開、拍完收起（桌機直接拍） */
async function shotStatus(page: Page, name: string) {
  const mobile = test.info().project.name === 'mobile'
  if (mobile) await page.getByRole('button', { name: '狀態欄', exact: true }).click()
  expect(await noOverflow(page), '狀態欄不能撐破版面').toBe(true)
  await shot(page, name)
  if (mobile) await page.getByRole('button', { name: '狀態欄', exact: true }).click()
}
const MOVE = '{"commands":[{"type":"move","params":{"to":"riverside_office"}}]}'
const WAIT = '{"commands":[{"type":"wait","params":{"minutes":41220}}]}'
const BORROW = '{"commands":[{"type":"borrow","params":{"from":"roommate_zhou","amount":1500,"note":"先應急"}}]}'
const NONE = '{"commands":[]}'

test.describe('M3 生活基盤（真的模組）', () => {
  test('頁籤：分頁、群組、物品入口、經歷、記住上次的頁、人物對話框', async ({ page }) => {
    const proj = test.info().project.name
    await useScript(page, { intent: [NONE], narration: ['（正文）'.repeat(4)], extraction: ['{}'] }, undefined, { fixtures: false })
    await startGame(page)

    // 頁籤順序來自引擎：角色狀態、衣著、物品、經歷（經濟、合約、人際、行事曆在手機裡）
    const names = (await statusPanel(page).getByTestId('status-tabs-tab').allInnerTexts()).map((n) => n.trim())
    expect(names).toEqual(expect.arrayContaining(['角色狀態', '衣著', '物品', '經歷']))
    for (const n of ['經濟', '合約', '人際', '手機']) expect(names).not.toContain(n)
    const order = ['角色狀態', '衣著', '物品', '經歷'].map((n) => names.indexOf(n))
    expect(order).toEqual([...order].sort((a, b) => a - b))
    // 預設第一頁：身體群組（精力、壓力）、主角的「身體」卡片、錢那一行
    await expect(tabBtn(page, '角色狀態')).toHaveAttribute('aria-selected', 'true')
    await expect(group(page, 'body')).toContainText('75')
    await expect(group(page, 'body')).toContainText('35')
    await expect(group(page, 'body')).toContainText('尚可')
    await expect(group(page, 'body')).toContainText('有點緊繃')
    await expect(statusPanel(page).getByTestId('status-person-panel').filter({ hasText: '沒有特別的狀況' })).toHaveCount(0)
    // 狀態欄只有一個「身體」（群組）；詳情在人物對話框
    await expect(group(page, 'body').locator('h4')).toContainText('身體')
    await expect(statusPanel(page).getByTestId('status-person-panel').filter({ hasText: '身體' })).toHaveCount(0)
    await expect(group(page, 'economy')).toContainText('¥3,100｜捉襟見肘')
    await shotStatus(page, `life-tab-condition-${proj}`)
    await deviceHome(page)
    for (const [id, title] of [['tab:social', '通訊錄'], ['tab:contracts', '合約'], ['tab:money', '銀行'], ['tab:calendar', '行事曆']]) await expect(page.locator(`[data-testid="device-app"][data-id="${id}"]`)).toContainText(title!)
    await closePanel(page)

    await goTab(page, '衣著')
    await expect(group(page, 'wardrobe')).toContainText('T 恤')
    await expect(group(page, 'wardrobe').locator('h4')).toContainText('形象')

    // 物品：入口按鈕打開物品面板
    await goTab(page, '物品')
    await statusPanel(page).getByTestId('status-panel-open').first().evaluate((el) => (el as HTMLElement).click())
    await expect(dlg(page).getByRole('heading', { name: '物品' }).first()).toBeVisible()
    await closeDlg(page)

    await goTab(page, '經歷')
    await expect(statusPanel(page).getByTestId('status-person-panel').filter({ hasText: '經歷' })).toContainText('還沒有')

    // 通訊錄：直接看得到周以寧（不預設收起）
    await openApp(page, 'tab:social')
    await expect(devicePage(page).getByTestId('panel-person').filter({ hasText: '周以寧' })).toBeVisible()
    await shot(page, `life-tab-social-${proj}`)
    expect(await noOverflow(page)).toBe(true)
    await closePanel(page)

    // 記住上次的頁（重新整理、讀檔後仍在「經歷」）
    await goTab(page, '經歷')
    expect(await page.evaluate(() => localStorage.getItem('lustincity.ui.statusTab'))).toBeTruthy()
    await saveAndReload(page)
    await expect(tabBtn(page, '經歷')).toHaveAttribute('aria-selected', 'true')

    // 主角頁：穿著、身體、刺青紋身之後是「角色狀態」「經歷」
    await openHero(page, '角色狀態')
    const ptabs = dlg(page).getByTestId('hero-tabs-tab')
    expect((await ptabs.allInnerTexts()).map((n) => n.trim()).slice(3)).toEqual(['角色狀態', '經歷'])
    await expect(dlg(page).getByTestId('person-panel')).toHaveCount(1)
    await expect(dlg(page).getByTestId('person-panel').first().locator('h4').first()).toHaveText('身體')
    await expect(dlg(page).getByTestId('person-panel').first()).toContainText('沒有特別的狀況')
    await ptabs.filter({ hasText: '經歷' }).click()
    await expect(dlg(page).getByTestId('person-panel').first().locator('h4').first()).toHaveText('經歷')
    await expect(dlg(page).getByTestId('person-panel').first()).toContainText('還沒有')
    await shot(page, `life-person-pc-${proj}`)
    // 周以寧在人物對話框
    await closeDlg(page)
    await openPeople(page)
    await dlg(page).locator('.people li', { hasText: '周以寧' }).click()
    // 人際頁（關係）與手機頁（訊息，phone.thread）兩個分頁；用 data-id 找面板，不靠順序
    await expect(dlg(page).getByTestId('person-tabs-tab')).toHaveCount(2)
    await dlg(page).getByTestId('person-tabs-tab').filter({ hasText: '人際' }).click()
    await expect(dlg(page).getByTestId('person-panel')).toHaveCount(1)
    await expect(dlg(page).getByTestId('person-panel').first().locator('h4').first()).toHaveText('關係')
    await shot(page, `life-person-zhou-${proj}`)
    expect(await noOverflow(page)).toBe(true)
  })

  test('附錄 C 階段 3：換裝出門面試、月底房租逾期、借錢、付清（驗證一、二）', async ({ page }) => {
    const proj = test.info().project.name
    await useScript(page, { intent: [MOVE, WAIT, BORROW], narration: ['（正文）'.repeat(4)], extraction: ['{}'] }, undefined, { fixtures: false })
    await startGame(page)

    // 衣櫃：現在穿著、套裝；換上「上班裝」
    await goTab(page, '衣著')
    await openPanel(page, 'wardrobe.closet')
    await expect(dlg(page)).toContainText('T 恤')
    for (const n of ['上班裝', '休假裝', '睡衣']) await expect(dlg(page)).toContainText(n)
    await shot(page, `life-wardrobe-${proj}`)
    expect(await noOverflow(page)).toBe(true)
    await dlg(page).getByRole('button', { name: '換上' }).first().evaluate((e) => (e as HTMLElement).click())
    await closeDlg(page)
    await expect(staged(page)).toHaveCount(1)
    await expect(staged(page).first()).toContainText('換上')

    // 3 換好衣服出門面試：換裝的小標籤＋打字，意圖解析回 move
    await page.locator('footer.inputbar textarea').fill('我換好衣服，出門去濱江金融區面試')
    await page.getByRole('button', { name: '送出' }).click()
    await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 30_000 })
    await expect(page.getByText(/這一輪失敗|已停止，這一輪沒有寫入/)).toHaveCount(0)
    const brief1 = await inspectBrief(page)
    // 附錄 C 驗證一：敘事正文的 prompt 看得到上班裝的衣物
    await page.getByRole('button', { name: '檢視', exact: true }).click()
    await dlg(page).locator('nav.tabs button', { hasText: '敘事正文' }).click()
    await expect(dlg(page)).toContainText('白色襯衫')
    await closeDlg(page)
    expect(brief1.facts.join('；')).toBeTruthy()
    await goTab(page, '衣著')
    await expect(group(page, 'wardrobe')).toContainText('襯衫')
    await expect(group(page, 'wardrobe')).not.toContainText('T 恤')
    await openPanel(page, 'wardrobe.closet')
    // 換下來的日常衣物放進合租房的衣櫃（沒有包；脫下的規則見 ADR 0031 §2 修訂），出門後和睡衣、風衣一樣不在身邊
    await pickSlot(page, 'top')
    await expect(section(page, 'away')).toContainText('T 恤')
    await expect(section(page, 'away')).toContainText('合租房的衣櫃')
    await shot(page, `life-wardrobe-after-${proj}`)
    await closeDlg(page)

    // 4 回家躺到月底：房租逾期（附錄 C 驗證二）
    await sendTurn(page, '回家躺著，一直到月底', 60_000)
    const brief2 = await inspectBrief(page)
    const facts2 = brief2.facts.join('；')
    expect(facts2).toContain('房租')
    expect(facts2).toContain('逾期')
    await expect(lines(page).filter({ hasText: '房租逾期' }).first()).toBeVisible()
    await expect(lines(page).filter({ hasText: '生活費' }).first()).toBeVisible()
    await goTab(page, '角色狀態')
    await expect(group(page, 'economy')).toContainText('逾期')
    await openPanel(page, 'economy.finance')
    await expect(devicePage(page).getByTestId('device-title')).toHaveText('銀行')
    await expect(section(page, 'bills')).toContainText('房租')
    const pay = section(page, 'bills').getByRole('button', { name: '付清' })
    await expect(pay).toHaveAttribute('aria-disabled', 'true')
    await expect(pay).toHaveAttribute('title', /錢不夠/)
    await shot(page, `life-finance-overdue-${proj}`)
    expect(await noOverflow(page)).toBe(true)
    await closePanel(page)

    // 5 借錢：帳務面板的「欠款」有周以寧 ¥1,500；周以寧的「把柄與人情」有欠款那一條
    await sendTurn(page, '我跟周以寧借一千五，說好下個月還', 60_000)
    await expect(page.getByTestId('confirm-card')).toHaveCount(0)
    await openPanel(page, 'economy.finance')
    await showSection(page, 'debts')
    await expect(section(page, 'debts')).toContainText('周以寧')
    await expect(section(page, 'debts')).toContainText('1,500')
    await closePanel(page)
    await openPeople(page)
    await dlg(page).locator('.people li', { hasText: '周以寧' }).click()
    await dlg(page).getByTestId('person-tabs-tab').filter({ hasText: '人際' }).click()
    const rel = dlg(page).locator('[data-testid="person-panel"][data-id="relations.person"]')
    await expect(rel).toContainText('把柄與人情')
    await expect(rel).toContainText('你欠周以寧 ¥1,500')
    await closeDlg(page)

    // 6 付清房租（借來的錢夠了）：小標籤 → 空輸入送出 → 逾期消失；最近收支有「繳清房租」
    await openPanel(page, 'economy.finance')
    await section(page, 'bills').getByRole('button', { name: '付清' }).evaluate((e) => (e as HTMLElement).click())
    await closePanel(page)
    await expect(staged(page)).toHaveCount(1)
    await page.getByRole('button', { name: '送出' }).click()
    await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 30_000 })
    await openPanel(page, 'economy.finance')
    await expect(section(page, 'bills')).toHaveCount(0)
    await showSection(page, 'recent')
    await expect(devicePage(page)).toContainText(/房租\s*-¥2,500/)
    await closePanel(page)

    // 8 存讀檔後與存檔前相同
    await saveAndReload(page)
    await openPanel(page, 'economy.finance')
    await expect(section(page, 'bills')).toHaveCount(0)
    await showSection(page, 'debts')
    await expect(section(page, 'debts')).toContainText('周以寧')
    await closePanel(page)
    await goTab(page, '衣著')
    await expect(group(page, 'wardrobe')).toContainText('襯衫')
  })
})
