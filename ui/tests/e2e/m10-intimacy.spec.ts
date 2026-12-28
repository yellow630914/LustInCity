// M10 A 段：挑怎麼寫的視窗、場景的數值條、故事偏好
import { test, expect, startGame, sendTurn, saveAndReload, statusPanel, shot, type Page } from './fixtures'

const START = '{"commands":[{"type":"start_intimate","params":{"with":"周以寧","price":2000,"style":"steps"}}]}'
const STEP = '{"commands":[{"type":"intimate_step","params":{"initiative":2,"intensity":2,"fit":1,"mine":1}}]}'
const NONE = '{"commands":[]}'

async function open(page: Page, intent: string[]) {
  await page.addInitScript((i) => {
    window.__LIC_E2E__ = { replies: { intent: i, narration: ['（正文）'], extraction: ['{"narrativeLine":"在房間裡","commands":[],"facts":[]}'] }, seed: 3 }
  }, intent)
  await startGame(page)
  await keepHome(page)
}
/** 周以寧平日白天照作息在濱江上班（ADR 0077）：把她的作息清掉，讓她待在合租房 */
async function keepHome(page: Page) {
  await page.getByRole('button', { name: '人物', exact: true }).click()
  const dlg = page.locator('dialog')
  await dlg.locator('.people li', { hasText: '周以寧' }).click()
  await dlg.getByTestId('edit-toggle').click()
  const slots = dlg.getByTestId('routine-edit').locator('.slot')
  while (await slots.count()) await slots.first().getByTitle('刪除作息第 1 段').click()
  await dlg.getByTestId('person-form').getByRole('button', { name: '儲存' }).click()
  await dlg.getByRole('button', { name: '關閉', exact: true }).click()
  await expect(dlg).toHaveCount(0)
}
const input = (page: Page) => page.locator('footer.inputbar textarea')
async function ask(page: Page) {
  await input(page).fill('我靠過去。')
  await page.getByRole('button', { name: '送出' }).click()
  await expect(page.getByTestId('choice')).toBeVisible()
}
const idle = (page: Page) => expect(page.getByRole('button', { name: '送出' })).toBeVisible()
const openSettings = async (page: Page) => {
  const bar = page.locator('header.topbar').getByRole('button', { name: '設定', exact: true })
  if (await bar.isVisible()) await bar.click()
  else await page.locator('nav.tools button', { hasText: '設定' }).click()
  await page.locator('dialog nav.pages button', { hasText: '這一局' }).click()
  return page.locator('dialog')
}

test('挑怎麼寫：標好的那一個有焦點、按 Enter；數值條會動，結束後消失', async ({ page }) => {
  const proj = test.info().project.name
  await open(page, [START, STEP, NONE])
  await ask(page)
  const card = page.getByTestId('choice')
  await expect(card.locator('[data-option]')).toHaveCount(3)
  await expect(card.locator('[data-preset]')).toHaveAttribute('data-option', 'steps')
  await expect(card.locator('[data-preset]')).toBeFocused()
  await expect(page.getByTestId('choice-field')).toHaveValue('2000')
  await expect(card).toBeInViewport({ ratio: 1 })
  await shot(page, `m10-choice-${proj}`)
  await page.keyboard.press('Enter')
  await idle(page)
  await expect(card).toHaveCount(0)
  const group = statusPanel(page).locator('[data-testid="status-group"][data-id="intimacy.intimate"]')
  await expect(group.locator('.meter')).toHaveCount(5)
  await expect(group).toContainText('¥2,000')
  const before = await group.textContent()
  await sendTurn(page, '我抱住她。')
  await expect(group).not.toHaveText(before!)
  if (proj === 'mobile') {
    await page.getByTestId('scene-status').click()
    const open = page.locator('.scene-group')
    await expect(open.locator('.meter')).toHaveCount(5)
    await expect(page.getByTestId('action-bar').getByRole('button', { name: /結束/ })).toBeInViewport()
  }
  await shot(page, `m10-gauges-${proj}`)
  // 輸入框的字跟著結束一起送（ADR 0082）
  await page.locator('.inputbar textarea').fill('幫她蓋好被子再起身')
  await page.getByTestId('action-bar').getByRole('button', { name: /結束/ }).click()
  await idle(page)
  await expect(group).toHaveCount(0)
  await expect(page.locator('.entry .input').last()).toHaveText(/結束.*：幫她蓋好被子再起身$/)
})

test('挑怎麼寫：改價錢、先不要、等的時候按停止', async ({ page }) => {
  await open(page, [START])
  await ask(page)
  await page.getByRole('button', { name: '停止' }).click()
  await idle(page)
  await expect(page.getByTestId('choice')).toHaveCount(0)
  await expect(page.locator('main')).toContainText('已停止')
  await ask(page)
  await page.getByTestId('choice-none').click()
  await idle(page)
  await expect(page.getByTestId('scene-banner')).toHaveCount(0)
  await ask(page)
  await page.getByTestId('choice-field').fill('1500')
  await page.getByTestId('choice').locator('[data-option="steps"]').click()
  await idle(page)
  await expect(statusPanel(page).locator('[data-id="intimacy.intimate"]')).toContainText('¥1,500')
})

test('故事偏好：改了立刻生效、進下一輪的提示、存讀檔後還在、開新局帶入', async ({ page }) => {
  const proj = test.info().project.name
  await open(page, [NONE])
  let dlg = await openSettings(page)
  await dlg.getByRole('radio', { name: '少' }).check()
  await dlg.getByTestId('story-avoid').fill('下雨')
  await dlg.getByTestId('story-avoid').blur()
  await dlg.getByTestId('story-dual').check()
  await dlg.getByTestId('story-direction').locator('summary').click()
  await shot(page, `m10-prefs-${proj}`)
  await dlg.getByRole('button', { name: '關閉' }).click()
  await sendTurn(page, '發呆')
  const seen = () => page.evaluate(() => window.__LIC_E2E__!.calls!.filter((c) => c.task === 'narration').at(-1)!.user)
  expect(await seen()).toContain('下雨')
  expect(await seen()).toContain('玩家開著雙視角')
  await saveAndReload(page)
  dlg = await openSettings(page)
  await expect(dlg.getByTestId('story-avoid')).toHaveValue('下雨')
  await expect(dlg.getByRole('radio', { name: '少' })).toBeChecked()
  await dlg.getByRole('button', { name: '關閉' }).click()
  await page.getByRole('button', { name: '離開', exact: true }).click()
  await page.locator('nav.menu button', { hasText: '新遊戲' }).click()
  await page.getByTestId('start-prefs').locator('summary').click()
  await expect(page.getByTestId('story-avoid')).toHaveValue('下雨')
  await expect(page.getByTestId('story-dual')).toBeChecked()
  await page.getByTestId('story-wish').fill('晴天')
  await page.getByTestId('story-wish').blur()
  await shot(page, `m10-start-prefs-${proj}`)
  await page.getByLabel('背景與其他').fill('')
  await page.getByRole('button', { name: '開始' }).click()
  await expect(input(page)).toBeVisible()
  dlg = await openSettings(page)
  await expect(dlg.getByTestId('story-wish')).toHaveValue('晴天')
})
