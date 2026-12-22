// M6 修正批之後的白箱重跑（2026-12-22）找到的 bug 的重現（假 AI，不花錢）。修好之前標 test.fail（預期失敗）；
// 修好後這個測試會「意外通過」而變紅，那時拿掉 test.fail 轉成回歸測試（斷言的字眼照實際修法調整）。
// M6-WB-04：dev/bugs/2026-12-22-M6-WB-04.md（議價成功後，正文 prompt 的「這裡的店」已是折後價，又寫「打 85 折」→ 正文再打一次折）
// M6-WB-05：dev/bugs/2026-12-22-M6-WB-05.md（萃取看不到已經有的未讀，正文每提一次「她的訊息還沒看」就多記一則 npc_message）
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import { test, expect, useScript, shot } from './fixtures'

const here = path.dirname(fileURLToPath(import.meta.url))

/** 玩家匯入的 base 世界包：內建 base 的開局，銀行卡改成 ¥40000；議價機率 1 */
function richWorld() {
  const base = JSON.parse(fs.readFileSync(path.join(here, '../../../engine/src/worlds/lustincity/data/base.json'), 'utf8'))
  const eco = base.start.modules.economy
  return {
    enabled: {},
    userPacks: [{
      format: base.format, version: base.version, kind: 'base', meta: base.meta, setting: base.setting, calendar: base.calendar, scanDepth: base.scanDepth,
      lore: [], locations: [], characters: [],
      start: { ...base.start, modules: { ...base.start.modules, economy: { ...eco, accounts: eco.accounts.map((a: any) => (a.id === 'bank' ? { ...a, balance: 40000 } : a)) } } },
      modules: { shop: { haggle: { chance: 1 } } },
    }],
  }
}

async function startAt(page: Page, place: string, hour: string, script: { intent: string[]; extraction?: string[] }) {
  await page.addInitScript((saved) => {
    if (sessionStorage.getItem('__wb6_world')) return
    sessionStorage.setItem('__wb6_world', '1')
    localStorage.setItem('lustincity.worlds', JSON.stringify(saved))
  }, richWorld())
  await useScript(page, { intent: script.intent, narration: ['（正文）'], extraction: script.extraction ?? ['{}'] }, 1, { fixtures: false })
  await page.goto('/')
  await page.locator('nav.menu button', { hasText: '新遊戲' }).click()
  await page.getByLabel('開局地點').selectOption(place)
  await page.getByLabel('幾點').fill(hour)
  const auto = page.getByLabel('開局後直接寫出第一段')
  if (await auto.isEnabled()) await auto.setChecked(false)
  await page.getByRole('button', { name: '開始' }).click()
  await expect(page.locator('footer.inputbar textarea')).toBeVisible()
}
async function send(page: Page, text: string) {
  await page.locator('footer.inputbar textarea').fill(text)
  await page.getByRole('button', { name: '送出' }).click()
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText(/這一輪失敗|已停止，這一輪沒有寫入/)).toHaveCount(0)
}
const usersOf = (page: Page, task: string) =>
  page.evaluate((t) => window.__LIC_E2E__!.calls!.filter((c) => c.task === t).map((c) => c.user), task)

test.describe('M6-WB-04 議價成功後正文 prompt 的價格', () => {
  test.fail(!process.env.LIC_WB_SHOW_FAIL, '修好之前預期失敗；LIC_WB_SHOW_FAIL=1 看失敗的位置')
  test('議價成功那一輪：正文 prompt 寫得出「清單上已是折後價」（或原價），不會讓正文再打一次折', async ({ page }) => {
    await startAt(page, 'fsic_1f_boutique', '14', { intent: ['{"commands":[{"type":"haggle","params":{}}]}'] })
    await send(page, '我是常客，這個包能不能便宜一點？')
    await shot(page, `wb-m6rr-04-haggle-${test.info().project.name}`)
    const user = (await usersOf(page, 'narration')).at(-1) ?? ''
    // 現況：「這裡的店：雅序精品店（營業中）——名牌手提包 ¥7,480、……」＋「雅序精品店打 85 折（到……）」
    expect(user).toMatch(/名牌手提包 ¥7,480/)
    expect(user).toMatch(/打 85 折/)
    // 修好之後：要看得出 ¥7,480 已經是折後價（寫原價 ¥8,800，或寫明「已打折／折後」）
    expect(user).toMatch(/原價|折後|已經?打/)
  })
})

test.describe('M6-WB-05 萃取重記已經有的未讀訊息', () => {
  test.fail(!process.env.LIC_WB_SHOW_FAIL, '修好之前預期失敗；LIC_WB_SHOW_FAIL=1 看失敗的位置')
  test('已經有周以寧一則未讀時，萃取的提示看得到這則未讀（才不會照正文「還沒看」再記一則）', async ({ page }) => {
    const npc = '{"commands":[{"type":"npc_message","params":{"from":"roommate_zhou","reason":"補充說明一件事"}}]}'
    await startAt(page, 'fsic_b1_cvs', '14', { intent: ['{"commands":[]}'], extraction: [npc, npc] })
    await send(page, '在店裡逛一圈')
    const first = (await page.locator('article.entry').last().getByTestId('change-line').allInnerTexts()).join('｜')
    await send(page, '再逛一圈')
    const second = (await page.locator('article.entry').last().getByTestId('change-line').allInnerTexts()).join('｜')
    const users = await usersOf(page, 'extraction')
    await shot(page, `wb-m6rr-05-unread-${test.info().project.name}`)
    // 現況：兩輪萃取各記一則（未讀 2 則）；第二輪萃取的提示沒有「周以寧傳來 1 則訊息還沒看」
    expect(first, `第一輪的變化：${first}`).toContain('周以寧傳來訊息')
    expect(second, `第二輪的變化：${second}`).toContain('周以寧傳來訊息')
    expect(users.at(-1) ?? '').toMatch(/周以寧傳來 1 則訊息還沒看/)
  })
})
