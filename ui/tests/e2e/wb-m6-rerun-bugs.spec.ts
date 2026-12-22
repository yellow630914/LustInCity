// M6 修正批之後的白箱重跑（2026-12-22）找到的 bug 的回歸測試（假 AI，不花錢）。都只改提示詞，所以這裡看送出去的 prompt。
// M6-WB-04：dev/bugs/2026-12-22-M6-WB-04.md（議價有效時，清單寫折後價與原價，不另寫「打 85 折」）
// M6-WB-05：dev/bugs/2026-12-22-M6-WB-05.md（萃取看得到未讀清單與「正文再提到是同一則」；程式不擋重記）
// M6-WB-06：dev/bugs/2026-12-22-M6-WB-06.md（buy 已經結算的那一輪，萃取的提示點名不要再送 create_item、spend；程式不擋重記）
// M6-WB-08：dev/bugs/2026-12-22-M6-WB-08.md（意圖解析在 buy 之外又送 create_item、spend；還沒修，標 test.fail）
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
  test('議價成功那一輪：正文 prompt 寫得出「清單上已是折後價」（或原價），不會讓正文再打一次折', async ({ page }) => {
    await startAt(page, 'fsic_1f_boutique', '14', { intent: ['{"commands":[{"type":"haggle","params":{}}]}'] })
    await send(page, '我是常客，這個包能不能便宜一點？')
    await shot(page, `wb-m6rr-04-haggle-${test.info().project.name}`)
    const user = (await usersOf(page, 'narration')).at(-1) ?? ''
    expect(user).toContain('名牌手提包 ¥7,480（原價 ¥8,800，已含折扣）')
    expect(user).toContain('價格已含議價折扣，不要再打折。')
    // 清單下面只寫到什麼時候有效，不再寫一次倍率（判定摘要的「答應打 85 折」是判定結果，照舊）
    expect(user).toContain('雅序精品店的議價有效到')
    expect(user).not.toContain('雅序精品店打 85 折')
  })
})

test.describe('M6-WB-05 萃取重記已經有的未讀訊息', () => {
  test('已經有周以寧一則未讀時，萃取的提示看得到這則未讀（才不會照正文「還沒看」再記一則）', async ({ page }) => {
    const npc = '{"commands":[{"type":"npc_message","params":{"from":"roommate_zhou","reason":"補充說明一件事"}}]}'
    await startAt(page, 'fsic_b1_cvs', '14', { intent: ['{"commands":[]}'], extraction: [npc, npc] })
    await send(page, '在店裡逛一圈')
    const first = (await page.locator('article.entry').last().getByTestId('change-line').allInnerTexts()).join('｜')
    await send(page, '再逛一圈')
    const second = (await page.locator('article.entry').last().getByTestId('change-line').allInnerTexts()).join('｜')
    const users = await usersOf(page, 'extraction')
    await shot(page, `wb-m6rr-05-unread-${test.info().project.name}`)
    // 假 AI 第二輪照樣送 npc_message，程式不擋（限制只寫在提示詞），所以兩輪都有「周以寧傳來訊息」
    expect(first, `第一輪的變化：${first}`).toContain('周以寧傳來訊息')
    expect(second, `第二輪的變化：${second}`).toContain('周以寧傳來訊息')
    const RULE = '已列出的未讀，正文再提到是同一則，不要再送 npc_message'
    expect(users[0]).not.toContain(RULE)
    expect(users[0]).toContain('正文只提到手機震動、沒寫明是誰傳來的，不要送 npc_message')
    expect(users.at(-1) ?? '').toContain('周以寧傳來 1 則訊息還沒看（補充說明一件事）')
    expect(users.at(-1) ?? '').toContain(RULE)
  })
})

test.describe('M6-WB-06 買東西之後萃取重記物品與花費', () => {
  test('便利店買一瓶水（buy）：萃取的提示點名這一筆不要再送；下一輪沒有購買就沒有這段', async ({ page }) => {
    await startAt(page, 'fsic_b1_cvs', '14', {
      intent: ['{"commands":[{"type":"buy","params":{"shop":"整點便利店","item":"礦泉水","quantity":1}}]}', '{"commands":[]}'],
      extraction: ['{}', '{}'],
    })
    await send(page, '買一瓶水')
    const lines = await page.locator('article.entry').last().getByTestId('change-line').allInnerTexts()
    const first = (await usersOf(page, 'extraction')).at(-1) ?? ''
    await shot(page, `wb-m6rr-06-buy-${test.info().project.name}`)
    expect(lines.filter((l) => l.includes('新物品：礦泉水'))).toHaveLength(1)
    expect(lines.filter((l) => l.includes('花了 ¥3'))).toHaveLength(1)
    // 只改提示詞（使用者決定 2026-12-22）：假 AI 照送 create_item、spend 引擎還是照收，所以斷言看 prompt，不看變化清單擋不擋
    const HEAD = '這一輪的購買遊戲已經記好，下面這幾筆不要再送 create_item、spend：'
    expect(first).toContain(HEAD)
    expect(first).toContain('在整點便利店買了礦泉水×1（¥3）：錢已扣，東西已經給主角')
    expect(first).toContain('判定摘要裡已經寫了的物品（新物品、買到的、送到的）不要再送 create_item')
    expect(first).toContain('判定摘要裡已經寫了的花費與收入')
    await send(page, '在店裡逛一圈')
    const users = await usersOf(page, 'extraction')
    expect(users).toHaveLength(2)
    expect(users[1]).not.toContain(HEAD)
  })
})

test.describe('M6-WB-08 打字購買：意圖解析在 buy 之外又送 create_item、spend', () => {
  // 還沒修：預期失敗。只改提示詞時假 AI 照樣會重複，要改成看意圖解析的 prompt（和 M6-WB-06 一樣）
  test('精品店「這個名牌手提包我要了，刷卡結帳」：手提包只有一個、只扣一次 ¥8,800', async ({ page }) => {
    test.fail(!process.env.LIC_WB_SHOW_FAIL, 'M6-WB-08 未修')
    const bag = '"name":"名牌手提包","kind":"其他","quantity":1,"price":8800,"from":"雅序精品店","to":"隨身"'
    await startAt(page, 'fsic_1f_boutique', '14', {
      intent: [`{"commands":[{"type":"create_item","params":{${bag}}},{"type":"buy","params":{"item":"名牌手提包","quantity":1}},{"type":"spend","params":{"amount":8800,"what":"名牌手提包","account":"bank","category":"購物","to":"雅序精品店"}}]}`],
    })
    await send(page, '這個名牌手提包我要了，刷卡結帳')
    const lines = await page.locator('article.entry').last().getByTestId('change-line').allInnerTexts()
    await shot(page, `wb-m6rr-08-double-${test.info().project.name}`)
    console.log(lines.map((l) => l.replace(/\s+/g, ' ')).join('｜'))
    expect.soft(lines.filter((l) => l.includes('新物品：名牌手提包'))).toHaveLength(1)
    expect.soft(lines.filter((l) => l.includes('花了 ¥8,800'))).toHaveLength(1)
  })
})
