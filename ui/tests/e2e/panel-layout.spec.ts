// 面板的一列又有字又有按鈕：放不下時按鈕換行，字不會被擠成一欄一個字。
import { test, expect, openPanel, shot, showSection, startGame, useScript } from './fixtures'

for (const width of [320, 390, 1280])
  test(`寬 ${width}：生活檔次的字不被按鈕擠扁`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await useScript(page, { intent: ['{"commands":[]}'], narration: ['（正文）'], extraction: ['{"narrativeLine":"在家","characters":[],"facts":[]}'] })
    await startGame(page)
    await openPanel(page, 'economy.finance')
    await showSection(page, 'lifestyle')
    const rows = page.getByTestId('panel-row').filter({ has: page.getByTestId('panel-button') })
    await expect(rows.filter({ hasText: '飲食' })).toBeVisible()
    await rows.filter({ hasText: '飲食' }).scrollIntoViewIfNeeded()
    await shot(page, `panel-layout-${width}-${test.info().project.name}`)
    const texts = await rows.locator('.ptext').evaluateAll((els) => els.map((e) => ({ text: e.textContent ?? '', w: e.getBoundingClientRect().width, em: parseFloat(getComputedStyle(e).fontSize) })))
    expect(texts.length).toBeGreaterThan(1)
    for (const t of texts) expect(t.w, t.text).toBeGreaterThanOrEqual(Math.min(t.text.length, 10) * t.em - 1)
    expect(await page.getByTestId('panel-section').evaluateAll((els) => els.every((e) => e.scrollWidth <= e.clientWidth))).toBe(true)
  })
