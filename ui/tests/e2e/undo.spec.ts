// 單項撤銷與可能重複（ADR 0070）：可能重複的一筆撤掉就消失；撤一個決定前看得到會一起退什麼；不能單獨撤的有理由與退回。假的 AI、真的模組。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import { test, expect, useScript, startGame, sendTurn, actionBar, shot } from './fixtures'

const here = path.dirname(fileURLToPath(import.meta.url))
const NONE = '{"commands":[]}'
const extract = (...commands: object[]) => JSON.stringify({ narrativeLine: '在現場', commands })
const spend = (amount: number, what: string, account = 'bank') => ({ type: 'spend', params: { amount, what, account } })

const rows = (page: Page) => page.getByTestId('change-line')
const row = (page: Page, text: string) => rows(page).filter({ hasText: text })
const undoIn = (line: ReturnType<typeof row>) => line.getByRole('button', { name: '撤銷', exact: true })
const idle = (page: Page) => expect(page.getByRole('button', { name: '停止' })).toHaveCount(0, { timeout: 30_000 })

const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width)

test('可能重複：放在同一區、附撤銷；撤掉之後提醒消失、標題跟著變', async ({ page }) => {
  const proj = test.info().project.name
  const course = { type: 'record_course', params: { name: '攝影課', status: 'taking', weeks: 8, paid: 100, account: 'bank' } }
  await useScript(page, { intent: [NONE], narration: ['（正文）'], extraction: [extract(spend(100, '交給老師的錢')), extract(course)] })
  await startGame(page)
  await sendTurn(page, '交錢')
  await sendTurn(page, '報名')
  const panel = page.getByTestId('changes-panel').last()
  await expect(panel.getByTestId('dup-count')).toContainText('可能重複 1 件')
  const dup = row(page, '可能重複：')
  await expect(dup).toHaveCount(1)
  await expect(dup.getByTestId('maybe-same')).toContainText('可能是同一筆')
  // 不在清單裡重複列一次
  await expect(panel.locator('[data-testid="change-line"] > .text', { hasText: '花了 ¥100' })).toHaveCount(1)
  await dup.scrollIntoViewIfNeeded()
  await shot(page, `undo-dup-${proj}`)
  await fits(page)
  await undoIn(dup).click()
  await expect(panel.getByTestId('dup-count')).toHaveCount(0)
  await expect(row(page, '可能重複：')).toHaveCount(0)
  await expect(panel.locator('.tagline', { hasText: '已撤銷' })).toHaveCount(1)
})

/** 內建 base 的開局，銀行卡改成 ¥40000（付得起 2307 的押金與預付） */
function richWorld() {
  const base = JSON.parse(fs.readFileSync(path.join(here, '../../../engine/src/worlds/lustincity/data/base.json'), 'utf8'))
  const eco = base.start.modules.economy
  return {
    enabled: {},
    userPacks: [{
      format: base.format, version: base.version, kind: 'base', meta: base.meta, setting: base.setting, calendar: base.calendar, scanDepth: base.scanDepth,
      lore: [], locations: [], characters: [],
      start: { ...base.start, modules: { ...base.start.modules, economy: { ...eco, accounts: eco.accounts.map((a: { id: string }) => (a.id === 'bank' ? { ...a, balance: 40000 } : a)) } } },
    }],
  }
}

for (const where of ['通知', '清單'] as const) {
  test(`簽約：撤之前看得到會一起退什麼；從${where}撤掉後各行標已撤銷、通知收起來`, async ({ page }) => {
    const proj = test.info().project.name
    await page.addInitScript((saved) => localStorage.setItem('lustincity.worlds', JSON.stringify(saved)), richWorld())
    await useScript(page, { intent: ['{"commands":[{"type":"sign_contract","params":{"offer":"2307 小開間租約"}}]}'], narration: ['（正文）'], extraction: ['{}'] }, 1, { fixtures: false })
    await page.goto('/')
    await page.locator('nav.menu button', { hasText: '新遊戲' }).click()
    await page.getByTestId('more-start').locator('summary').click()
    await page.getByLabel('開局地點').selectOption('fsic_2307')
    await page.getByLabel('幾點').fill('10')
    const auto = page.getByLabel('開局後直接寫出第一段')
    if (await auto.isEnabled()) await auto.setChecked(false)
    await page.getByRole('button', { name: '開始' }).click()
    await actionBar(page).getByRole('button', { name: '看房', exact: true }).click()
    await idle(page)
    await sendTurn(page, '這間我租了')

    const notice = page.getByTestId('sign-notice')
    await expect(notice).toBeVisible()
    const panel = page.getByTestId('changes-panel').last()
    const sign = panel.getByTestId('change-line').filter({ hasText: '簽下' }).filter({ has: page.getByTestId('undo-also') })
    await expect(sign.getByTestId('undo-also')).toContainText('撤銷會一起退：')
    // 超過三項先寫前三項，點開看全部
    const also = sign.getByTestId('undo-also')
    await expect(also).toContainText('等 ')
    await also.click()
    await expect(also).not.toContainText('等 ')
    await expect(also).toContainText('押金')
    await also.click()
    await sign.scrollIntoViewIfNeeded()
    await shot(page, `undo-sign-${where}-${proj}`)
    await fits(page)
    if (where === '通知') {
      await notice.scrollIntoViewIfNeeded()
      await shot(page, `undo-notice-${proj}`)
      await notice.getByTestId('notice-undo').first().click()
    } else await undoIn(sign).click()
    await expect(notice).toHaveCount(0)
    await expect(sign).toHaveCount(0)
    await expect(panel.getByTestId('change-line').filter({ hasText: '簽下' }).locator('.tagline')).toHaveText('已撤銷')
    await expect(panel.getByTestId('change-line').filter({ hasText: '押金' }).locator('.tagline')).toHaveText('已撤銷')
  })
}

test('不能單獨撤：理由收著，點開有「回到這一輪之前」', async ({ page }) => {
  const proj = test.info().project.name
  const got = { type: 'earn', params: { amount: 500, what: '小費', account: 'cash' } }
  await useScript(page, { intent: [NONE], narration: ['（正文）'], extraction: [extract(got, spend(800, '一桌菜', 'cash'))] })
  await startGame(page)
  await sendTurn(page, '收下，然後全部花掉')
  const line = row(page, '小費')
  await expect(undoIn(line)).toHaveCount(0)
  await expect(page.getByTestId('undo-why')).toHaveCount(0)
  await line.getByTestId('undo-why-toggle').click()
  await expect(line.getByTestId('undo-why')).toContainText('不能單獨撤銷：')
  await line.scrollIntoViewIfNeeded()
  await shot(page, `undo-why-${proj}`)
  await fits(page)
  await line.getByTestId('why-rewind').click()
  await expect(page.getByTestId('rewound')).toBeVisible()
  await expect(page.locator('footer.inputbar textarea')).toHaveValue('收下，然後全部花掉')
})
