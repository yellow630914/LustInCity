// M8 的介面：開局的勾選項目、主角的部位、療程卡、課程與選修清單（劇本模式）。
import { test, expect, startGame, sendTurn, useScript, scriptCalls, statusPanel, statusTab, actionButton, shot } from './fixtures'
import type { Page } from '@playwright/test'

const NONE = '{"commands":[]}'
const BODY = '你在合租房裡坐了一會兒，想著接下來要做的事。'.repeat(3)
const dlg = (page: Page) => page.locator('dialog')
const lines = (page: Page) => page.getByTestId('change-line')

async function toNewGame(page: Page) {
  await page.goto('/')
  await page.locator('nav.menu button', { hasText: '新遊戲' }).click()
}
const option = (page: Page, id: string) => page.locator(`[data-testid="start-option"][data-id="${id}"]`)
const checkOption = (page: Page, id: string) => option(page, id).locator('label.check input')
const pick = (page: Page, name: string) => page.locator('label.pick', { hasText: name }).locator('input')
const background = (page: Page) => page.getByLabel('背景與其他')
const location = (page: Page) => page.getByLabel('開局地點')

/** 從開局畫面開始（不自動寫第一段） */
async function begin(page: Page) {
  const auto = page.getByLabel('開局後直接寫出第一段')
  if (await auto.isEnabled()) await auto.setChecked(false)
  await page.getByRole('button', { name: '開始' }).click()
  await expect(page.locator('footer.inputbar textarea')).toBeVisible()
}

/** 狀態欄裡逐頁找這個面板的按鈕並打開（手機版側欄收著：用程式點） */
async function openPanel(page: Page, id: string) {
  const tabs = statusPanel(page).getByTestId('status-tabs-tab')
  const entry = statusPanel(page).locator(`[data-testid="status-panel-open"][data-id="${id}"]`)
  for (let i = 0; i < (await tabs.count()); i++) {
    await tabs.nth(i).evaluate((el) => (el as HTMLElement).click())
    if (await entry.count()) break
  }
  await entry.evaluate((el) => (el as HTMLElement).click())
  await expect(dlg(page)).toBeVisible()
}
const hasPanel = async (page: Page, id: string) => {
  const tabs = statusPanel(page).getByTestId('status-tabs-tab')
  for (let i = 0; i < (await tabs.count()); i++) {
    await tabs.nth(i).evaluate((el) => (el as HTMLElement).click())
    if (await statusPanel(page).locator(`[data-testid="status-panel-open"][data-id="${id}"]`).count()) return true
  }
  return false
}
async function closeDlg(page: Page) {
  await dlg(page).getByRole('button', { name: '關閉', exact: true }).click()
  await expect(dlg(page)).toHaveCount(0)
}
const row = (page: Page, id: string) => dlg(page).locator(`[data-testid="panel-row"][data-id="${id}"]`)

test('開局勾選：前提、背景與地點跟著換，改過的不動', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { narration: [BODY] })
  await toNewGame(page)
  const before = await background(page).inputValue()
  await expect(option(page, 'dorm')).toHaveCount(0)
  await expect(page.locator('label.pick')).toHaveCount(0)
  await checkOption(page, 'student').check()
  await expect(background(page)).toHaveValue(/廣告系大三/)
  await expect(pick(page, '攝影史')).toBeChecked()
  await expect(option(page, 'student')).toContainText('週二 19:00-21:00')
  await checkOption(page, 'dorm').check()
  await expect(location(page)).toHaveValue('university_dorm')
  await shot(page, `m8-start-${proj}`)
  // 取消學生：宿舍一起藏起來，背景與地點換回來
  await checkOption(page, 'student').uncheck()
  await expect(option(page, 'dorm')).toHaveCount(0)
  await expect(background(page)).toHaveValue(before)
  await expect(location(page)).toHaveValue('old_compound')
  // 玩家改過、選過的不動
  await background(page).fill('我自己寫的背景')
  await location(page).selectOption('university')
  await checkOption(page, 'student').check()
  await expect(background(page)).toHaveValue('我自己寫的背景')
  await expect(location(page)).toHaveValue('university')
})

test('主角的部位：開局填、私密收起、直接改；第一輪分欄', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, {
    intent: [NONE], narration: [BODY], extraction: ['{}'],
    summarization: ['{"parts":[{"part":"build","text":"纖細，腿很長","from":["D"]}]}'],
  })
  await toNewGame(page)
  await page.getByLabel('身高').fill('一百六十五公分')
  await page.getByTestId('more-parts').locator('> summary').click()
  await page.getByLabel('頭髮').fill('黑色長直髮')
  await expect(page.getByLabel('胸部')).toBeHidden()
  await page.getByTestId('intimate-parts').locator('summary').click()
  await page.getByLabel('胸部').fill('小巧')
  await shot(page, `m8-start-parts-${proj}`)
  await begin(page)

  await sendTurn(page, '坐一會兒')
  expect(await scriptCalls(page)).toContain('summarization')
  await expect(lines(page).filter({ hasText: '外貌更新：體型' })).toHaveCount(1)

  await openPerson(page)
  const view = dlg(page).getByTestId('pc-body')
  await expect(view).toContainText('黑色長直髮')
  await expect(view).toContainText('纖細，腿很長')
  await expect(view.getByText('小巧')).toBeHidden()
  await expect(view.getByTestId('pc-intimate').locator('summary')).toHaveText('私密（1 欄）')
  await shot(page, `m8-pc-${proj}`)

  await dlg(page).getByTestId('edit-toggle').first().click()
  const form = dlg(page).getByTestId('pc-form')
  await expect(form.getByLabel('胸部')).toBeHidden()
  await form.getByLabel('頭髮').fill('黑色齊耳短髮')
  await shot(page, `m8-pc-edit-${proj}`)
  await form.getByRole('button', { name: '儲存' }).click()
  await expect(form.getByTestId('pc-error')).toHaveCount(0)
  await dlg(page).getByTestId('edit-toggle').first().click()
  await expect(dlg(page).getByTestId('pc-body')).toContainText('黑色齊耳短髮')
  await closeDlg(page)

  await page.getByRole('button', { name: '重生成' }).click()
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 30_000 })
  await openPerson(page)
  await expect(dlg(page).getByTestId('pc-body')).toContainText('黑色齊耳短髮')
})

async function openPerson(page: Page) {
  const bar = page.getByRole('button', { name: '人物', exact: true })
  await bar.click()
  await expect(dlg(page)).toBeVisible()
}

const offer = (name: string, price: number) =>
  `{"commands":[{"type":"record_treatment","params":{"name":"${name}","effect":"鼻樑更挺一點","parts":["expression"],"price":${price},"status":"proposed"}}]}`

test('療程：打聽 → 卡片 → 同意；改一欄後重生成還在；不做', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: [NONE], narration: [BODY], extraction: [offer('鼻型微調', 18000), '{}'] })
  await startGame(page)
  expect(await hasPanel(page, 'treatment.cards')).toBe(false)
  await sendTurn(page, '問問鼻子能怎麼弄')

  await openPanel(page, 'treatment.cards')
  const card = dlg(page).getByTestId('panel-section').filter({ hasText: '鼻型微調' })
  await expect(card).toContainText('等你決定')
  await expect(card).toContainText('18,000')
  // 編輯預設收起
  await expect(card.getByRole('button', { name: '改' })).toHaveCount(0)
  await shot(page, `m8-treatment-proposed-${proj}`)
  await card.getByRole('button', { name: '同意' }).click()
  await closeDlg(page)
  await page.getByRole('button', { name: '送出' }).click()
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 30_000 })

  await openPanel(page, 'treatment.cards')
  await expect(card).not.toContainText('等你決定')
  await expect(card.getByRole('button', { name: '同意' })).toHaveCount(0)
  await dlg(page).getByTestId('edit-toggle').click()
  await row(page, 'effect').getByRole('button', { name: '改' }).click()
  await dlg(page).getByTestId('panel-ask').locator('input').fill('鼻樑挺，鼻頭小一圈')
  await dlg(page).getByTestId('panel-ask').getByRole('button', { name: '確定' }).click()
  await expect(row(page, 'effect')).toContainText('鼻頭小一圈')
  await shot(page, `m8-treatment-edit-${proj}`)
  await closeDlg(page)

  await page.getByRole('button', { name: '重生成' }).click()
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 30_000 })
  await openPanel(page, 'treatment.cards')
  await expect(row(page, 'effect')).toContainText('鼻頭小一圈')
})

test('療程：不做', async ({ page }) => {
  await useScript(page, { intent: [NONE], narration: [BODY], extraction: [offer('唇形調整', 6000), '{}'] })
  await startGame(page)
  await sendTurn(page, '打聽一下')
  await openPanel(page, 'treatment.cards')
  await dlg(page).getByRole('button', { name: '不做' }).click()
  await closeDlg(page)
  await page.getByRole('button', { name: '送出' }).click()
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 30_000 })
  if (await hasPanel(page, 'treatment.cards')) {
    await openPanel(page, 'treatment.cards')
    await expect(dlg(page).getByRole('button', { name: '同意' })).toHaveCount(0)
  }
})

test('課程：學生開局、到學校上課、到課 1', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: [NONE], narration: [BODY], extraction: ['{}'] })
  await toNewGame(page)
  await checkOption(page, 'student').check()
  // 改選兩門：週一上午的品牌企劃、週二晚上的攝影史
  await pick(page, '短影音剪輯').uncheck()
  await pick(page, '品牌企劃實務').check()
  await background(page).fill('')
  await location(page).selectOption('university')
  await page.getByLabel('第幾天').fill('1')
  await page.getByLabel('幾點').fill('10')
  await begin(page)

  await openPanel(page, 'courses.cards')
  await expect(dlg(page)).toContainText('廣告系大三')
  await expect(dlg(page)).toContainText('攝影史')
  await expect(dlg(page)).toContainText('品牌企劃實務')
  await closeDlg(page)
  await actionButton(page, '上課').click()
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 30_000 })
  await openPanel(page, 'courses.cards')
  await expect(dlg(page)).toContainText('到課 1／1')
  await shot(page, `m8-courses-${proj}`)
  await closeDlg(page)
  // 時間走過之後，這一週接下來的課排進行事曆
  await statusTab(page, '其他')
  await expect(statusPanel(page)).toContainText('攝影史')
})

test('課程：選修清單上選一門；不勾學生沒有課程面板', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: [NONE], narration: [BODY], extraction: ['{}'] })
  await startGame(page)
  expect(await hasPanel(page, 'courses.cards')).toBe(false)

  await toNewGameFromGame(page)
  await checkOption(page, 'student').check()
  await pick(page, '攝影史').uncheck()
  await pick(page, '短影音剪輯').uncheck()
  await background(page).fill('')
  await begin(page)

  await openPanel(page, 'courses.cards')
  const offerBox = dlg(page).locator('[data-testid="panel-section"][data-id="offer"]')
  if ((await offerBox.evaluate((e) => e.tagName)) === 'DETAILS') await offerBox.locator('summary').click()
  await expect(offerBox).toContainText('消費心理學')
  await shot(page, `m8-offer-${proj}`)
  await offerBox.locator('[data-testid="panel-row"][data-id="el_consumer"]').getByRole('button', { name: '選' }).click()
  await closeDlg(page)
  await page.getByRole('button', { name: '送出' }).click()
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 30_000 })
  await openPanel(page, 'courses.cards')
  await expect(dlg(page).locator('[data-testid="panel-section"]', { hasText: '消費心理學' }).first()).toContainText('到課 0／0')
})

/** 遊戲中再開一局 */
async function toNewGameFromGame(page: Page) {
  await page.getByRole('button', { name: '離開', exact: true }).click()
  await page.locator('nav.menu button', { hasText: '新遊戲' }).click()
}
