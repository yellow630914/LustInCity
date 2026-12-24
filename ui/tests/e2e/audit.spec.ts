// 覆盤的畫面（ADR 0069）：開關在檢視對話框（預設關）；可能沒記到的列在本輪變化，按補記才記；背景跑，不擋下一輪。

import type { Page } from '@playwright/test'
import { test, expect, useScript, startGame, sendTurn, closePanel, shot } from './fixtures'

const NAR = '阿傑把信封推過來，說：「先拿去用。」主角收下五千塊，又答應週六去幫他顧攤。'
const FIRST = '{"narrativeLine":"阿傑借了一筆錢給主角","commands":[]}'
const MISSED = JSON.stringify({
  missed: [
    { quote: '主角收下五千塊', what: '向阿傑借了五千', command: { type: 'demo_lend', params: { from: '阿傑', amount: 5000 } } },
    { quote: '又答應週六去幫他顧攤', what: '週六幫阿傑顧攤' },
  ],
})

const line = (page: Page, text: string) => page.getByTestId('change-line').filter({ hasText: text })
const calls = (page: Page) => page.evaluate(() => (window.__LIC_E2E__?.calls ?? []).filter((c) => c.user.includes('可能漏掉的')).length)

async function start(page: Page, extraction: string[]) {
  await useScript(page, { intent: ['{"commands":[]}'], narration: [NAR], extraction }, 3, { fixtures: 'story' as never })
  await startGame(page)
}

async function turnOn(page: Page) {
  await page.getByRole('button', { name: '檢視' }).click()
  await page.getByTestId('trial').locator('summary').click()
  const box = page.getByTestId('extraction-audit')
  await expect(box).not.toBeChecked()
  await box.check()
  await shot(page, `audit-switch-${test.info().project.name}`)
  await closePanel(page)
}

test('預設關：一輪跑完不多呼叫', async ({ page }) => {
  await start(page, [FIRST])
  await sendTurn(page, '聽他說')
  await page.waitForTimeout(500)
  expect(await calls(page)).toBe(0)
})

test('可能沒記到：一行提醒，按補記換成真的記錄、可以撤銷', async ({ page }) => {
  const proj = test.info().project.name
  await start(page, [FIRST, MISSED])
  await turnOn(page)
  await sendTurn(page, '聽他說')
  await expect(page.getByTestId('missed-count')).toContainText('可能沒記到 2 件')
  await expect(page.getByTestId('missed-quote').first()).toHaveText('「主角收下五千塊」')
  // 做得到的才有補記
  await expect(page.getByTestId('record-again')).toHaveCount(1)
  await page.getByTestId('record-again').scrollIntoViewIfNeeded()
  await shot(page, `audit-missed-${proj}`)
  await page.getByTestId('record-again').click()
  await expect(page.getByTestId('record-again')).toHaveCount(0)
  await expect(page.getByTestId('missed-count')).toContainText('可能沒記到 1 件')
  const done = line(page, '向阿傑借了 ¥5000')
  await expect(done).toHaveCount(1)
  await shot(page, `audit-done-${proj}`)
  await done.getByRole('button', { name: '撤銷' }).click()
  await expect(done).toContainText('已撤銷')
  // 收合時的標題也看得到
  await page.getByTestId('changes-panel').locator('summary').click()
  await expect(page.getByTestId('missed-count')).toBeVisible()
  await shot(page, `audit-folded-${proj}`)
})

test('還沒看完就送下一輪：不卡、不顯示忙碌，看到一半的丟掉', async ({ page }) => {
  await start(page, [FIRST, FIRST, '{"missed":[]}'])
  await turnOn(page)
  await page.evaluate(() => (window.__LIC_E2E__!.hold = ['audit']))
  await sendTurn(page, '聽他說')
  await expect(page.getByRole('button', { name: '停止' })).toHaveCount(0)
  await sendTurn(page, '再聊兩句', 20_000)
  await page.evaluate(() => (window.__LIC_E2E__!.hold = []))
  await expect.poll(() => calls(page)).toBe(1)
  await expect(page.getByTestId('missed-count')).toHaveCount(0)
})

test('漏的很多：先列三件，按了才全部列出', async ({ page }) => {
  const missed = ['阿傑把信封推過來', '先拿去用', '主角收下五千塊', '又答應週六', '幫他顧攤'].map((quote) => ({ quote, what: quote }))
  await start(page, [FIRST, JSON.stringify({ missed })])
  await turnOn(page)
  await sendTurn(page, '聽他說')
  await expect(page.getByTestId('missed-count')).toContainText('可能沒記到 5 件')
  await expect(page.getByTestId('change-line')).toHaveCount(3)
  await shot(page, `audit-many-${test.info().project.name}`)
  await page.getByTestId('more-flags').click()
  await expect(page.getByTestId('change-line')).toHaveCount(5)
})
