// 開局選劇本、「這一局」的開關、照常過幾天（M10-ui B、C 段）。假的 AI。
import { test, expect, shot } from './fixtures'
import type { Page } from '@playwright/test'

async function open(page: Page, fixtures: false | 'clash' = false) {
  await page.addInitScript((f) => {
    window.__LIC_E2E__ = { replies: { intent: ['{"commands":[]}'], narration: ['（正文）'], extraction: ['{"narrativeLine":"過日子","commands":[],"facts":[]}'] }, seed: 3, fixtures: f }
  }, fixtures)
  await page.goto('/')
  await page.locator('nav.menu button', { hasText: '新遊戲' }).click()
  await expect(page.getByTestId('scenarios')).toBeVisible()
}
const card = (page: Page, id: string) => page.locator(`[data-testid="scenario"][data-id="${id}"]`)
const background = (page: Page) => page.getByLabel('背景與其他')
async function begin(page: Page) {
  const auto = page.getByLabel('開局後直接寫出第一段')
  if (await auto.isEnabled()) await auto.setChecked(false)
  await page.getByRole('button', { name: '開始' }).click()
  await expect(page.locator('footer.inputbar textarea')).toBeVisible()
}
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
const routine = (page: Page) => page.getByTestId('routine')
async function openRoutine(page: Page, days: number) {
  await page.getByTestId('routine-open').click()
  await page.getByTestId('routine-days').fill(String(days))
}

test('劇本卡：背景跟著換、改過的不換；每一張都能開局', async ({ page }) => {
  test.setTimeout(180_000)
  const proj = test.info().project.name
  await open(page)
  const ids = (await page.getByTestId('scenario').evaluateAll((els) => els.map((e) => e.getAttribute('data-id')!))).filter(Boolean)
  expect(ids).toHaveLength(6)
  const plain = await background(page).inputValue()
  await card(page, 'poor_student').click()
  await expect(background(page)).not.toHaveValue(plain)
  // 劇本只留它要挑的
  await expect(page.locator('[data-testid="start-option"] > .check')).toHaveCount(0)
  await expect(page.getByTestId('start-options')).toBeVisible()
  await expect(page.getByTestId('start-number-bank')).toHaveCount(0)
  expect(await noOverflow(page)).toBe(true)
  await shot(page, `m10-scenario-${proj}`)
  await card(page, '').click()
  await expect(background(page)).toHaveValue(plain)
  await background(page).fill('我自己寫的')
  await card(page, 'laid_off').click()
  await expect(background(page)).toHaveValue('我自己寫的')
  for (const id of ids) {
    await open(page)
    await card(page, id).click()
    await begin(page)
  }
})

test('自己來：改銀行的錢；開局先選、設定裡再改「這一局」', async ({ page }) => {
  const proj = test.info().project.name
  await open(page)
  await page.getByTestId('start-number-bank').fill('123456')
  await page.getByTestId('more-start').locator('summary').click()
  const atStart = page.getByTestId('switch').first().getByRole('switch')
  const was = await atStart.isChecked()
  await atStart.setChecked(!was)
  await shot(page, `m10-start-more-${proj}`)
  await begin(page)
  await expect(page.locator('aside.status')).toContainText('¥123,906')
  await page.locator('header nav button', { hasText: '設定' }).or(page.getByRole('button', { name: '設定' })).first().click()
  await page.locator('dialog .pages button', { hasText: '這一局' }).click()
  const inGame = page.locator('dialog').getByRole('switch').first()
  await expect(inGame).toBeChecked({ checked: !was })
  await inGame.setChecked(was)
  await expect(inGame).toBeChecked({ checked: was })
  await shot(page, `m10-switches-${proj}`)
})

test('照常過幾天：一天一輪，結果列出來；途中可以停', async ({ page }) => {
  const proj = test.info().project.name
  await open(page)
  await begin(page)
  await openRoutine(page, 2)
  await expect(page.getByTestId('routine-clash')).toHaveCount(0)
  await routine(page).getByRole('button', { name: '開始' }).click()
  await expect(page.getByTestId('routine-summary')).toContainText('過了 2 天')
  // 錢照方向與項目合成一行
  await expect(page.getByTestId('routine-money').locator('li').filter({ hasText: '生活費' })).toHaveCount(1)
  await expect(page.getByTestId('routine-money')).toContainText(/付出 .+：生活費（2 天）/)
  await shot(page, `m10-routine-${proj}`)
  await page.locator('dialog').getByRole('button', { name: '好' }).click()
  await expect(page.locator('main.story .entry')).toHaveCount(2)
  await openRoutine(page, 14)
  // 安靜的日子不等網路，幾毫秒就過完：停止鍵一畫出來就按
  await page.evaluate(() => {
    const watch = new MutationObserver(() => {
      const stop = document.querySelector<HTMLButtonElement>('[data-testid="routine"] button.danger')
      if (!stop) return
      watch.disconnect()
      stop.click()
    })
    watch.observe(document.body, { childList: true, subtree: true })
  })
  await routine(page).getByRole('button', { name: '開始' }).click()
  await expect(page.getByTestId('routine-stopped')).toHaveText('你按了停止。')
  expect(await page.locator('main.story .entry').count()).toBeLessThan(16)
})

test('照常過幾天：會撞時才問先哪一類，預設先上課，記住上次選的', async ({ page }) => {
  const proj = test.info().project.name
  await open(page, 'clash')
  await begin(page)
  await openRoutine(page, 3)
  const clash = page.getByTestId('routine-clash')
  await expect(clash.getByRole('radio', { name: '先上課' })).toBeChecked()
  await clash.getByRole('radio', { name: '先打掃' }).check()
  await shot(page, `m10-clash-${proj}`)
  await routine(page).getByRole('button', { name: '開始' }).click()
  await expect(page.getByTestId('routine-missed')).toContainText('上課')
  await page.reload()
  await page.locator('nav.menu button', { hasText: '新遊戲' }).click()
  await begin(page)
  await openRoutine(page, 3)
  await expect(clash.getByRole('radio', { name: '先打掃' })).toBeChecked()
})

test('起始衣物：預設照稱呼，改過就照選的', async ({ page }) => {
  await open(page)
  const group = page.getByTestId('start-group')
  await expect(group).toHaveValue('clothes_female')
  await page.getByLabel('稱呼').selectOption('他')
  await expect(group).toHaveValue('clothes_male')
  await page.getByLabel('稱呼').selectOption('祂')
  await expect(group).toHaveValue('clothes_both')
  await group.selectOption('clothes_male')
  await page.getByLabel('稱呼').selectOption('她')
  await expect(group).toHaveValue('clothes_male')
  expect(await noOverflow(page)).toBe(true)
  await shot(page, `m10-clothes-${test.info().project.name}`)
  await card(page, 'laid_off').click()
  await begin(page)
})
