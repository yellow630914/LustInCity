// M5-work-ui 的驗收：應徵 → 合約分頁的邀約 → 簽字（確認卡）→ 工作分頁 → 安靜的「上班」→ 設定「上班時寫正文」。
// 劇本模式、真模組（fixtures: false）、魔都迷途的世界；文字照引擎給的比對。
import { test, expect, startGame, sendTurn, useScript, statusPanel, openPanel, showSection, closePanel, deviceHome, shot, actionBar, scriptCalls, openMap, mapGo, mapSelect } from './fixtures'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'

const here = path.dirname(fileURLToPath(import.meta.url))

const WAIT = '{"commands":[{"type":"wait","params":{"minutes":700}}]}'
const NONE = '{"commands":[]}'
const ASK = '{"commands":[{"type":"sign_contract","params":{"offer":"助理勞務協議"},"ask":true}]}'
const dlg = (page: Page) => page.locator('dialog')
const staged = (page: Page) => page.getByTestId('staged-command')
const card = (page: Page) => page.getByTestId('confirm-card')
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
const send = (page: Page) => page.getByRole('button', { name: '送出' })
const done = async (page: Page) => {
  await expect(send(page)).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText(/這一輪失敗|已停止，這一輪沒有寫入/)).toHaveCount(0)
}
const box = (page: Page) => page.locator('dialog, [data-testid="device-page"]')
const closeDlg = async (page: Page) => {
  await dlg(page).getByRole('button', { name: '關閉' }).click()
  await expect(dlg(page)).toHaveCount(0)
}
async function goStudio(page: Page) {
  await openMap(page)
  await mapGo(page, 'fsic_15f_studio')
  await expect(dlg(page)).toHaveCount(0)
  await done(page)
}

test('M5 工作：應徵、邀約、簽字、上班（安靜）、設定「上班時寫正文」', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: [WAIT, NONE, '{"commands":[{"type":"wait","params":{"until":"明天 12:00"}}]}'], narration: ['（正文）'], extraction: ['{}'] }, 1, { fixtures: false })
  await startGame(page)

  // 星橋晚上才開：等到晚上再去（地圖移動是安靜的一輪）
  await sendTurn(page, '等到晚上')
  await goStudio(page)
  await expect(actionBar(page).getByRole('button', { name: '應徵', exact: true })).toBeEnabled()
  await actionBar(page).getByRole('button', { name: '應徵', exact: true }).click()
  await done(page)

  // 合約分頁：邀約的條文、細讀／簽字／拒絕；生效中的老小區租約
  await openPanel(page, 'contract.list')
  const d = box(page)
  await expect(d).toContainText('助理勞務協議')
  await expect(d).toContainText('第 1.1 條')
  // 助理約沒有隱藏條款：沒有摺疊的附件就沒有「細讀」（INV-63，M5 修正批）
  await expect(d.getByRole('button', { name: '細讀' })).toHaveCount(0)
  await expect(d.getByRole('button', { name: '拒絕' }).first()).toBeVisible()
  await expect(d).toContainText('老小區合租房租約')
  await expect(d).toContainText('生效中')
  expect(await noOverflow(page)).toBe(true)
  await shot(page, `work-contract-${proj}`)

  // 簽字：排進下一輪（小標籤），送出後出確認卡
  await d.getByRole('button', { name: '簽字' }).first().click()
  await expect(page.getByTestId('device-staged')).toContainText('已排 1 件')
  await closePanel(page)
  await expect(staged(page)).toHaveCount(1)
  await expect(staged(page).first()).toContainText('簽字')
  await page.locator('footer.inputbar textarea').fill('我簽')
  await send(page).click()
  await done(page)
  // 按鈕就是玩家自己的決定：不再出確認卡，直接簽下
  await expect(card(page)).toHaveCount(0)
  await expect(page.getByTestId('change-line').filter({ hasText: '簽下助理勞務協議' })).toHaveCount(1)

  // 手機桌面有「工作」
  await deviceHome(page)
  await expect(page.locator('[data-testid="device-app"][data-id="tab:work"]')).toContainText('工作')
  await openPanel(page, 'organization.jobs')
  await expect(box(page)).toContainText('星橋直播工作室')
  await expect(box(page)).toContainText('助理')
  expect(await noOverflow(page)).toBe(true)
  await shot(page, `work-job-${proj}`)
  await closePanel(page)

  // 按「上班」：安靜的一輪，沒有正文請求，故事區多一則系統紀錄
  const before = (await scriptCalls(page)).filter((t) => t === 'narration').length
  const entries = await page.locator('article.entry').count()
  await actionBar(page).getByRole('button', { name: '上班', exact: true }).click()
  await done(page)
  expect((await scriptCalls(page)).filter((t) => t === 'narration').length).toBe(before)
  expect(await page.locator('article.entry').count()).toBe(entries + 1)
  await expect(page.locator('article.entry').last()).toContainText(/上了 \d+ 小時的班/)
  // 助理每月發薪：當場記進薪水，銀行看得到已累積多少、哪一天發
  await expect(page.locator('article.entry').last()).toContainText('記進薪水')
  await shot(page, `work-quiet-${proj}`)
  const bank = await openPanel(page, 'economy.finance')
  await expect(bank).toContainText('已累積 ¥')
  await closePanel(page)

  // 設定「上班時寫正文」打開再按一次：有正文請求
  await page.getByRole('button', { name: '設定', exact: true }).click()
  await dlg(page).locator('nav.pages button', { hasText: '顯示' }).click()
  await dlg(page).getByTestId('work-narration').check()
  await closeDlg(page)
  const btn = actionBar(page).getByRole('button', { name: '上班', exact: true })
  if (await btn.isDisabled()) test.info().annotations.push({ type: 'note', description: '上班按鈕灰掉（今天沒有剩下的時數）' })
  await expect(btn).toBeEnabled()
  await btn.click()
  await done(page)
  expect((await scriptCalls(page)).filter((t) => t === 'narration').length).toBe(before + 1)
  await expect(page.locator('article.entry').last()).toContainText('（正文）')

  // 上班會等到開門才開始（AI-56），所以先過到中午、工作室沒開的時候
  await sendTurn(page, '等到明天中午')
  // 地圖：住處標「你的住處」；成員在營業時間外不灰掉，註記寫主角在那裡工作
  await openMap(page)
  await expect((await mapSelect(page, 'old_compound')).getByTestId('map-note').first()).toContainText('你的住處')
  const studio = await mapSelect(page, 'fsic_15f_studio')
  await expect(studio.getByTestId('map-note').filter({ hasText: '主角在星橋直播工作室工作' })).toHaveCount(1)
  await shot(page, `work-map-${proj}`)
  await closeDlg(page)
})

test('M5 確認卡：猶豫時簽約出確認卡；拒絕、沒回答（下一輪作廢）、都不簽', async ({ page }) => {
  const proj = test.info().project.name
  // 按確認卡的「拒絕」（沒打字）那一輪不做意圖解析（ADR 0043），不佔劇本的回應
  await useScript(page, { intent: [WAIT, ASK, ASK, NONE], narration: ['（正文）'], extraction: ['{}'] }, undefined, { fixtures: false })
  await startGame(page)
  await sendTurn(page, '等到晚上')
  await goStudio(page)
  await actionBar(page).getByRole('button', { name: '應徵', exact: true }).click()
  await done(page)

  await sendTurn(page, '嗯……好吧')
  await expect(card(page)).toHaveCount(1)
  await expect(card(page)).toContainText('助理勞務協議')
  await expect(card(page).getByRole('button', { name: '確認', exact: true })).toBeVisible()
  await expect(card(page).getByRole('button', { name: '拒絕', exact: true })).toBeVisible()
  expect(await noOverflow(page)).toBe(true)
  await shot(page, `work-confirm-${proj}`)
  // 拒絕：卡片消失，沒簽
  await card(page).getByRole('button', { name: '拒絕', exact: true }).click()
  await done(page)
  await expect(card(page)).toHaveCount(0)

  // 再問一次，這一輪沒回答（打字做別的事）：下一輪作廢
  await sendTurn(page, '再想想……')
  await expect(card(page)).toHaveCount(1)
  await sendTurn(page, '先去倒杯水')
  await expect(card(page)).toHaveCount(0)

  // 邀約還在、沒有簽成：工作分頁沒有星橋
  await openPanel(page, 'contract.list')
  await expect(box(page)).toContainText('助理勞務協議')
  await expect(box(page).getByRole('button', { name: '簽字' }).first()).toBeVisible()
})

/** 世界覆寫：組織事件只剩「頂班」機率 1（其他 0），不靠固定種子觸發 */
function substituteWorld() {
  const base = JSON.parse(fs.readFileSync(path.join(here, '../../../engine/src/worlds/lustincity/data/base.json'), 'utf8'))
  const events = (base.modules.organization.events as any[]).map((e) => ({ ...e, chance: e.id === 'substitute_stream' ? 1 : 0 }))
  const pack = {
    format: base.format,
    version: base.version,
    kind: 'base',
    meta: base.meta,
    setting: base.setting,
    ...(base.scanDepth !== undefined ? { scanDepth: base.scanDepth } : {}),
    ...(base.calendar ? { calendar: base.calendar } : {}),
    lore: [],
    locations: [],
    characters: [],
    start: base.start,
    modules: { organization: { events } },
  }
  return { enabled: {}, userPacks: [pack] }
}

/** 簽下助理約、按「上班」：頂班（機率 1）打斷，出確認卡 */
async function toSubstituteCard(page: Page) {
  await page.addInitScript((saved) => {
    if (sessionStorage.getItem('__work_world')) return
    sessionStorage.setItem('__work_world', '1')
    localStorage.setItem('lustincity.worlds', JSON.stringify(saved))
  }, substituteWorld())
  await useScript(page, { intent: [WAIT, NONE], narration: ['（正文）'], extraction: ['{}'] }, 1, { fixtures: false })
  await startGame(page)
  await sendTurn(page, '等到晚上')
  await goStudio(page)
  await actionBar(page).getByRole('button', { name: '應徵', exact: true }).click()
  await done(page)
  await openPanel(page, 'contract.list')
  await box(page).getByRole('button', { name: '簽字' }).first().click()
  await closePanel(page)
  await sendTurn(page, '我簽')
  await expect(page.getByTestId('change-line').filter({ hasText: '簽下助理勞務協議' })).toHaveCount(1)
  await actionBar(page).getByRole('button', { name: '上班', exact: true }).click()
  await done(page)
  // 被打斷：改寫成一般的正文，並出確認卡
  await expect(card(page)).toHaveCount(1)
  await expect(card(page)).toContainText('頂班')
  await expect(card(page)).toContainText('答應的話')
  expect(await noOverflow(page)).toBe(true)
}

test('M5 組織的要求：上班時有人請假，頂班的確認卡按「拒絕」：這次就算了、職位不變', async ({ page }) => {
  const proj = test.info().project.name
  await toSubstituteCard(page)
  await expect(card(page)).toContainText('這次就算了')
  await shot(page, `work-ask-${proj}`)
  await card(page).getByRole('button', { name: '拒絕', exact: true }).click()
  await done(page)
  await expect(card(page)).toHaveCount(0)
  // 拒絕沒有替玩家答應：沒有主播約的邀約，職位仍是助理
  await openPanel(page, 'organization.jobs')
  await expect(box(page)).toContainText('助理')
  await closePanel(page)
  await openPanel(page, 'contract.list')
  await expect(box(page)).not.toContainText('主播經紀合作協議')
})

test('M5 組織的要求：頂班的確認卡不回答（打字做別的事）：下一輪作廢、職位不變', async ({ page }) => {
  await toSubstituteCard(page)
  // 這一輪不回答：下一輪作廢，職位不變
  await sendTurn(page, '先不管這個')
  await expect(card(page)).toHaveCount(0)
  await openPanel(page, 'organization.jobs')
  await expect(box(page)).toContainText('助理')
  await closePanel(page)
  await openPanel(page, 'contract.list')
  await expect(box(page)).not.toContainText('主播經紀合作協議')
})

test('上班中：打字開始上班，一段一段過都算進去；「下班」按鈕結算', async ({ page }) => {
  const cmds = (...commands: unknown[]) => JSON.stringify({ commands })
  const hired = { type: 'note_job', params: { name: '巷口書店', title: '店員', pay: 30, per: 'hour', hours: 8, from: '09:00', taken: true } }
  await useScript(page, {
    intent: [NONE, cmds({ type: 'start_shift' }, { type: 'wait', params: { minutes: 60 } }), cmds({ type: 'wait', params: { minutes: 30 } })],
    narration: ['（正文）'],
    extraction: [cmds(hired), '{}'],
  }, 1, { fixtures: false })
  await startGame(page)
  const leave = actionBar(page).getByRole('button', { name: '下班', exact: true })
  await sendTurn(page, '老闆說好')
  await expect(actionBar(page).getByRole('button', { name: '上班', exact: true })).toBeVisible()
  await expect(leave).toHaveCount(0)
  await sendTurn(page, '我開始整理書架，忙了一個小時')
  await expect(page.getByTestId('change-line').filter({ hasText: '開始上班（店員）' })).toHaveCount(1)
  await sendTurn(page, '陪熟客聊了半小時')
  await expect(leave).toBeEnabled()
  await expect(leave).toHaveAttribute('title', /已經上了 1\.5 小時/)
  await shot(page, `on-duty-${test.info().project.name}`)
  await leave.click()
  await done(page)
  await expect(page.locator('article.entry').last()).toContainText('上了 1.5 小時的班（店員）')
  await expect(page.locator('article.entry').last()).toContainText('45')
  await expect(leave).toHaveCount(0)
})
