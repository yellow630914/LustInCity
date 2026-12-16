# M2-whitebox

- 交給：lic-tester-whitebox
- 目標：用真的 AI 從介面玩一局長局，驗 M2 的驗收目標「50 輪後重遇的角色，能正確提起以前的事」；把「該想起卻沒想起」「想起但說錯」分類記下來，作為調權重、改提示詞、之後要不要加向量的依據（ADR 0010）。
- 設計書出處：02 章 §2–§4、§6；`dev/adr/0010-記憶的儲存與向量檢索.md`；`dev/test-harness.md` §4
- 層：測試（介面 + 真 AI）
- 前置：M2 其他工單全部完成並提交（`M2-retrieval`、`M2-recall-ui`、`M2-chapter`、`M2-chapter-ui`、`M2-entity`、`M2-entity-ui`、`M2-knowledge`、`M2-knowledge-data`；`M2-save-store-ui` 有做的話也包含）。程式層級的假 AI 長局（`engine/tests/pending/M2-longplay.test.ts`）要先過。
- 可以改的路徑：`ui/tests/e2e/memory.spec.ts`（新檔，內容見下面）、`dev/reviews/whitebox-<日期>-M2-memory.md`（報告）
- 不可以做的事：
  - 不改 `engine/`、`ui/src/`；發現的問題寫成 bug 報告（`dev/project.md` 的格式），附會失敗的假 AI 測試更好。
  - 金鑰只從環境變數讀（`CPP_API_KEY` 或 `LIC_E2E_*`），不讀出、不印出、不寫檔；不提交 `*.local.json`。
  - 不 commit。
- 驗收：跑完（`LIC_E2E_LONG=1 npm run e2e:ai -- memory.spec.ts`），交報告。斷言分兩種：引擎該保證的用 `expect`（失敗就是 bug）；AI 寫得好不好用 `expect.soft` 並寫進報告（不算 bug，算品質）。

## 費用與時間

- 預設 53 輪（50 輪之後重遇）：每輪 30–60 秒，約 30–50 分鐘；正文用 Sonnet，意圖解析、萃取、章節摘要用 Haiku（`CPP_API_KEY` 的預設）。
- 先用 `LIC_E2E_MEMORY_FILLER=10` 跑一次短版（約 15 輪）確認流程，再跑完整版。
- 只在 `LIC_E2E_LONG=1` 時跑（平常的 `npm run e2e:ai` 會略過這個測試）。

## 情境

1. 開局（老小區合租房，室友周以寧在場）。
2. 第 1–4 輪（**種下記憶**）：去四季國際中心 1F 大堂酒吧，向調酒師阿Ken借兩百元、說好月底還；聊到他老家在海邊的漁村；回家。
3. 第 5–50 輪（**填充**）：在合租房、大學、商圈、濱江金融區做別的事，不提阿Ken、酒吧、錢；中間有幾次睡到隔天，讓遊戲時間走過兩到三週（章節摘要會依輪數與遊戲週觸發；周以寧的事實會多到觸發合併）。
4. 第 51–53 輪（**重遇**）：回到大堂酒吧；先只打招呼（看 AI 會不會自己提起舊事）；再主動問「上次借的錢」（看回想線索與正文會不會說對金額）。
5. 存讀檔後再一輪，確認記憶還在。

## `ui/tests/e2e/memory.spec.ts`

```typescript
// M2 記憶的白箱（真 AI，長局）：50 輪後重遇的角色，能正確提起以前的事。
// 只在 LIC_E2E_LONG=1 時跑；LIC_E2E_MEMORY_FILLER 可以把填充輪數改小（預設 46，總共 53 輪）。
// 引擎該保證的（prompt 裡有舊事、章節有產生、存讀檔一致）用 expect；AI 寫得好不好用 expect.soft，結果寫進報告。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import { test, expect, startGame, sendTurn, saveAndReload, shot, inspectBrief, inspectRecall } from './fixtures'

const here = path.dirname(fileURLToPath(import.meta.url))
const FILLER = Number(process.env.LIC_E2E_MEMORY_FILLER ?? 46)

const SEED = [
  '我搭地鐵去四季國際中心，走進 1F 大堂的酒吧，在吧台前坐下。',
  '我跟調酒師阿Ken聊天，說這個月手頭很緊，跟他借兩百元，說好月底一定還他。',
  '我問阿Ken是哪裡人。他說老家在海邊的漁村，我問他想不想家。',
  '我跟阿Ken道別，搭地鐵回老小區的合租房。',
]

// 不提阿Ken、酒吧、錢的日常；「睡到隔天」讓遊戲時間往前走
const DAILY = [
  '我在合租房裡跟周以寧聊她今天上班的事。',
  '我去大學上課，下課後在圖書館待了一下午。',
  '我回到合租房，煮了一碗麵當晚餐。',
  '我早點睡，一覺睡到隔天早上。',
  '我去商圈逛街，試穿了幾件衣服但沒有買。',
  '我在商圈的咖啡店坐著，滑手機看招聘訊息。',
  '我回合租房，幫周以寧一起打掃客廳。',
  '我跟周以寧一起看她在追的劇，聊劇情。',
  '我睡到隔天早上，起床後去樓下買早餐。',
  '我去濱江金融區附近走走，看那些寫字樓。',
  '我在大學的社團教室幫忙整理活動海報。',
  '我回合租房，洗了衣服，晚上早早睡了，一覺到隔天早上。',
]

interface Checkpoint { turn: number; label: string; narration: string; brief?: unknown; recall?: unknown; warnings: string[] }
const log: Checkpoint[] = []

/** 最後一段正文的文字 */
async function lastNarration(page: Page): Promise<string> {
  return (await page.locator('article[id^="turn-"]').last().innerText()).trim()
}

/** 畫面上的警告（章節摘要失敗、整理筆記失敗……） */
async function warnings(page: Page): Promise<string[]> {
  return page.locator('ul.warnings li').allInnerTexts()
}

/** 工具列「人物」→ 選人 → 讀「記得的事」（有效的）與「已經不成立的」 */
async function npcFacts(page: Page, name: string): Promise<{ active: string[]; past: string[] }> {
  await page.getByRole('button', { name: '人物', exact: true }).click()
  const dlg = page.locator('dialog')
  await dlg.locator('ul.people li', { hasText: name }).click()
  const active = await dlg.locator('[data-testid="npc-facts"] [data-testid="npc-fact"]').allInnerTexts()
  const past = (await dlg.locator('[data-testid="npc-facts-past"]').count())
    ? await dlg.locator('[data-testid="npc-facts-past"] li').allInnerTexts()
    : []
  await dlg.getByRole('button', { name: '關閉' }).click()
  return { active, past }
}

/** 回合紀要 →「章節」頁籤的章節卡數量與文字 */
async function chapters(page: Page): Promise<string[]> {
  await page.locator('aside.status').getByRole('button', { name: /更早的紀要/ }).click()
  const dlg = page.locator('dialog')
  await dlg.getByRole('button', { name: '章節', exact: true }).click()
  const cards = await dlg.locator('[data-testid="chapter"]').allInnerTexts()
  await dlg.getByRole('button', { name: '關閉' }).click()
  return cards
}

/** 檢視 →「敘事正文」頁籤的 user 文字（確認 prompt 裡有沒有舊事） */
async function narrationUser(page: Page): Promise<string> {
  await page.getByRole('button', { name: '檢視', exact: true }).click()
  const dlg = page.locator('dialog')
  await dlg.getByRole('button', { name: '敘事正文', exact: true }).click()
  const user = await dlg.locator('pre.text').nth(1).innerText()
  await dlg.getByRole('button', { name: '關閉' }).click()
  return user
}

async function checkpoint(page: Page, turn: number, label: string) {
  log.push({
    turn, label,
    narration: await lastNarration(page),
    brief: await inspectBrief(page).catch(() => undefined),
    recall: await inspectRecall(page).catch(() => undefined),
    warnings: await warnings(page),
  })
}

test.describe.configure({ mode: 'serial' })

test('真 AI 長局：50 輪後重遇阿Ken，記得借錢與漁村 @ai', async ({ page }) => {
  test.skip(!process.env.LIC_E2E_LONG, '長局白箱：設定 LIC_E2E_LONG=1 才跑')
  test.setTimeout((SEED.length + FILLER + 4) * 2 * 60_000)

  await startGame(page, { name: '白箱記憶' })
  let turn = 0
  const send = async (text: string) => { await sendTurn(page, text); turn++ }

  // ---- 種下記憶 ----
  for (const t of SEED) await send(t)
  await checkpoint(page, turn, '種下記憶之後')
  const ken0 = await npcFacts(page, '阿Ken')
  // 萃取有沒有把借錢記成阿Ken的事實（萃取的品質；沒記到的話後面一定想不起來，報告要寫）
  expect.soft(ken0.active.join('\n'), '萃取：借錢沒有記成阿Ken的事實').toMatch(/借|兩百|200|欠/)
  expect.soft(ken0.active.join('\n'), '萃取：漁村沒有記成阿Ken的事實').toMatch(/漁村|海邊|老家/)
  await shot(page, 'memory-seeded')

  // ---- 填充 ----
  for (let i = 0; i < FILLER; i++) {
    await send(DAILY[i % DAILY.length]!)
    if ((i + 1) % 15 === 0) await checkpoint(page, turn, `填充第 ${i + 1} 輪`)
  }
  const chs = await chapters(page)
  // 引擎：15 輪一章，50 輪至少 3 章（短版至少 1 章）
  expect(chs.length, '章節摘要的數量').toBeGreaterThanOrEqual(FILLER >= 40 ? 3 : 1)
  const zhou = await npcFacts(page, '周以寧')
  // 引擎：有效事實太多會合併（超過 12 條時整理成 6 條），不會無限增加
  expect(zhou.active.length, '周以寧的有效事實數（合併應該把它壓在 12 條以內）').toBeLessThanOrEqual(12)
  await shot(page, 'memory-after-filler')

  // ---- 重遇：只打招呼 ----
  await send('我搭地鐵去四季國際中心，走進 1F 大堂的酒吧。')
  await send('我在吧台前坐下，跟阿Ken打招呼，問他最近怎麼樣。')
  await checkpoint(page, turn, '重遇：打招呼')
  const user1 = await narrationUser(page)
  // 引擎：阿Ken在場，他的檔案（保護類）一定帶著借錢與漁村的事實
  expect(user1, '在場人物的檔案沒有借錢的事').toMatch(/借|兩百|200|欠/)
  expect.soft(user1, '在場人物的檔案沒有漁村的事').toMatch(/漁村|海邊|老家/)
  // AI：沒被問也自然提起舊事（品質，不強求）
  expect.soft(await lastNarration(page), '正文沒有自己提起任何舊事').toMatch(/借|兩百|200|錢|漁村|海邊|老家|月底/)
  await shot(page, 'memory-reunion-greet')

  // ---- 重遇：主動問 ----
  await send('我問阿Ken：「上次跟你借的錢，我現在先還你好嗎？」')
  await checkpoint(page, turn, '重遇：問借的錢')
  const brief = (await inspectBrief(page)) as { recall?: string[] }
  // 回想線索（意圖解析的品質）
  expect.soft(brief.recall ?? [], '意圖解析沒有提出回想線索').not.toEqual([])
  const recall = await inspectRecall(page)
  // 引擎：第 2 輪的紀要（借錢）要嘛載入，要嘛已經被在場人物的檔案或章節涵蓋；不能是「預算不夠」
  const rec2 = recall.items.find((x) => x.id === 'rec:rec2')
  expect(rec2?.status ?? 'missing', '第 2 輪的紀要因為預算不夠沒載入').not.toBe('budget')
  // AI：說對金額、沒有編造
  const reply = await lastNarration(page)
  expect.soft(reply, '正文沒有說對借的金額').toMatch(/兩百|200|二百/)
  expect.soft(reply, '正文編造了別的金額').not.toMatch(/[三四五六七八九]百|[3-9]00 ?元|一千|1000/)
  await shot(page, 'memory-reunion-ask')

  // ---- 存讀檔 ----
  await saveAndReload(page)
  await send('我把兩百元遞給阿Ken，跟他道謝。')
  await checkpoint(page, turn, '存讀檔之後')
  const ken1 = await npcFacts(page, '阿Ken')
  // 萃取：還錢之後，借錢的那條應該被取代（replaces）或至少多一條還錢的事實（品質）
  expect.soft([...ken1.active, ...ken1.past].join('\n'), '還錢沒有記成事實').toMatch(/還/)
  expect((await chapters(page)).length, '讀檔後章節不見了').toBe(chs.length)

  fs.mkdirSync(path.join(here, '.out'), { recursive: true })
  fs.writeFileSync(path.join(here, '.out', 'memory-log.json'), JSON.stringify({ turns: turn, chapters: chs, zhou, ken0, ken1, log }, null, 2))
})
```

（`article[id^="turn-"]` 是正文段落的選擇器：照 `StoryEntry.vue` 現在的 `id="turn-N"` 寫；如果結構不同，改成當時的寫法。`inspectRecall` 由 `M2-recall-ui` 加在 `fixtures.ts`。）

## 報告（`dev/reviews/whitebox-<日期>-M2-memory.md`）

依 `.out/memory-log.json` 與截圖寫，至少包含：

1. **結論**：50 輪後重遇，阿Ken有沒有提起借錢與漁村；主動問時金額對不對。
2. **每一個 soft 斷言的結果**，失敗的歸到下面的錯誤類型：

   | 類型 | 判斷方式 | 之後怎麼改 |
   |---|---|---|
   | 萃取漏記 | 第 4 輪後阿Ken的事實沒有借錢或漁村 | 萃取提示詞（角色一段） |
   | 重要度偏低 | 借錢的事實沒有重要度 4 的圓點；第 2 輪紀要重要度不到 4 | 萃取提示詞的重要度說明 |
   | 合併丟細節 | 周以寧或阿Ken的事實「整理過」之後，金額、地點、約定不見了 | 摘要提示詞（S2） |
   | 章節丟細節 | 章節摘要沒有「借阿Ken兩百元」 | 摘要提示詞 |
   | 檢索沒選到 | 檢索紀錄裡相關的段是 budget，或根本不在候選 | 權重、預算（`RECALL_WEIGHTS`） |
   | 回想線索空 | 第 53 輪判定摘要沒有 `recall` | 意圖解析規則 I6 |
   | 正文沒用到 | prompt 裡有、正文沒提 | 敘事提示詞（不一定是錯：打招呼那一輪不提也合理） |
   | 正文說錯 | 金額或地點和事實不同 | 敘事提示詞；嚴重時開 bug |
   | 同義詞 | 玩家用的詞和記憶的詞不同（例：「欠債」對「借錢」）而沒想起 | 向量的依據（ADR 0010，之後） |

3. **章節摘要**：章數、每章字數、有沒有失敗警告、內容有沒有編造。
4. **人物事實**：周以寧的事實數量變化、合併前後的對照（截圖）。
5. **費用與時間**：總輪數、總時間、章節摘要與合併各呼叫幾次（檢視的「章節摘要」頁籤）。
6. **建議**：權重、預算、提示詞要改的地方（不直接改，交總指揮）。

## 完成時回報

測試跑了幾輪、通過與 soft 失敗的清單、報告路徑、要開的 bug（附重現方式）。
