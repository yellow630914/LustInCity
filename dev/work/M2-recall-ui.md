# M2-recall-ui

- 交給：lic-ui
- 目標：工具列「檢視」看得到每一輪送了哪些記憶給 AI：查詢（回想線索、在場與被提到的人物、地點）、每一段記憶的分數、各項分數、入選理由，以及沒送出去的原因（已被涵蓋、預算不夠、被過濾）。
- 設計書出處：02 章 §3.1–§3.3；01 章 §10；`dev/adr/0010-記憶的儲存與向量檢索.md` 決定 4、7（使用者決定 2026-12-16：「每一輪記下送了哪些記憶、各自的分數與入選理由，讓介面的『檢視』看得到」）
- 層：介面
- 前置：`dev/work/M2-retrieval.md`（`ComposedPrompt.recall`、`NarrativeBrief.recall`、`PackResult.covered`）
- 可以改的路徑：
  - `ui/src/components/dialogs/InspectDialog.vue`
  - `ui/src/components/game/RecallTrace.vue`（新，也可以直接寫在 InspectDialog 裡）
  - `ui/tests/e2e/recall.spec.ts`（新檔，寫下面的 UI 驗收步驟）
  - `ui/tests/e2e/fixtures.ts`（只加一個小工具 `inspectRecall`，見下面）
- 可以用的介面（engine，以 `@engine/*` 引用）：
  - `TurnResult.prompts[task]`（`engine/src/pipeline/turn.ts`）是 `ComposedPrompt`（`engine/src/prompts/compose.ts`），多了選填的 `recall?: RecallTrace`：

    ```typescript
    interface RecallTrace {
      query: { focus: string[]; present: string[]; mentioned: string[]; location: string }  // 都是名稱，不是 id
      items: {
        id: string            // rec:rec12、fact:3、ent:npc_x、ch:ch1、kn:st17#2、模組自訂的「模組 id:…」
        kind: string          // record / fact / entity / chapter / knowledge，或模組自訂
        preview: string       // 段的前 40 字
        score: number         // 0–1
        parts: { relevance: number; importance: number; recency: number; entity: number }  // 各項 0–1
        pinned: boolean
        reasons: string[]     // 中文短句，例：「在場：阿Ken」「回想線索：阿Ken，欠的錢」「重要度 4」「一律帶入」（釘選）；同一條理由裡的多個名字或線索用「，」分開
        status: 'included' | 'covered' | 'budget' | 'filtered'
        by?: string           // filtered 時是哪個掛點（「模組 id.掛點 id」）
      }[]
    }
    ```

    （M2-retrieval 完成後的實際介面，ADR 0022：型別從 `@engine/prompts/compose` 匯出 `RecallTrace`、`ScoreParts`。被過濾的候選排最後，`score` 與 `parts` 都是 0。`preview` 超過 40 字時是前 39 字加「…」，換行已換成空白。只有載入記憶的 prompt 有 `recall`：正文有；意圖解析與萃取目前不帶記憶，沒有。）

  - `NarrativeBrief.recall?: string[]`：意圖解析提出的回想線索（判定摘要的 JSON 裡本來就看得到）。
  - `prompt.pack.memory`：載入的記憶段 id（和 `status === 'included'` 的一致）；`prompt.pack.covered`：被涵蓋而跳過的 id。
- 不可以做的事：
  - 不在介面重算分數或排序（照 `items` 的順序顯示）；不改 `engine/`、不 commit。
  - 這是除錯用的檢視，不放到遊戲主畫面；字小、可以收起。
  - 讀檔後 `game.last` 是 null（現況），檢索紀錄看不到，照現在的「這一局還沒有跑過任何一輪」提示即可。

## 要做的事

1. **`InspectDialog.vue`**：在「context 打包結果」上面加一個 `<details class="brief recall" data-testid="recall" open>`，`prompt.recall` 有值才畫：
   - `<summary>`：`送出的記憶（載入 a／候選 b）`，a 是 `status === 'included'` 的數量，b 是 `items.length`。
   - 查詢一行（`data-testid="recall-query"`）：`回想線索：…`（`focus` 用「、」連起來，空的寫「無」）· `在場：…` · `提到：…` · `地點：…`。
   - 一個核取方塊「只看載入的」（預設不勾）。
   - 清單（`<ol>`），每一個候選一行（`data-testid="recall-item"`，`:data-status="item.status"`，`:data-id="item.id"`）：
     - 狀態標籤：included「載入」、covered「已涵蓋」、budget「預算不夠」、filtered「被過濾」（filtered 時後面加 `by`）。載入的用強調色，其他淡色。
     - 種類：record「紀要」、fact「事實」、entity「人物」、chapter「章節」、knowledge「知識」，其他照 `kind` 原樣顯示；`pinned` 時加「釘選」。
     - 分數：`score.toFixed(2)`；滑過（title）顯示各項：`相關 0.62 · 重要 0.75 · 新近 0.41 · 人物 1.00`。
     - `preview`。
     - 入選理由：`reasons` 用「、」連起來，小字。
   - 意圖解析、敘事正文、記憶萃取三個頁籤都適用（萃取通常沒有 `recall`，就不畫）。
2. **`fixtures.ts`**：加

   ```typescript
   /** 工具列「檢視」→ 讀出上一輪正文的檢索紀錄（每個候選的 id、狀態與理由），再關掉對話框 */
   export async function inspectRecall(page: Page): Promise<{ focus: string; items: { id: string; status: string; text: string }[] }>
   ```

   打開「檢視」、停在「敘事正文」頁籤，讀 `recall-query` 的文字與每一個 `recall-item` 的 `data-id`、`data-status`、`innerText`，關掉對話框。

## 驗收測試

- `cd ui && npm run build` 通過。
- 下面的 UI 驗收步驟寫成 `ui/tests/e2e/recall.spec.ts`，`npm run e2e:ui` 全部通過（截圖附在回報）。

## UI 驗收步驟（Playwright，e2e 測試模式）

開局用 `ui/tests/e2e/fixtures.ts` 的 `startGame(page)`（開局在老小區合租房，室友周以寧在場）、送出用 `sendTurn(page, 文字)`、劇本用 `useScript(page, 劇本)`（在 `startGame` 之前）。劇本：

```typescript
const MOVE_BAR = '{"commands":[{"type":"move","params":{"to":"fsic_1f"}}],"summary":"去大堂酒吧"}'
const MOVE_HOME = '{"commands":[{"type":"move","params":{"to":"old_compound"}}],"summary":"回家"}'
const RECALL = '{"commands":[],"summary":"問阿Ken錢的事","recall":["阿Ken","欠的錢"]}'
/** 每輪約 15000 token 的正文：最近正文只裝得下最後三輪，第 1 輪的紀要才會以記憶段載入（INV-35：最近正文已載入的輪次，紀要不載入） */
const LONG_BODY = '（正文）' + '雨從傍晚一直下到現在，窗玻璃上的水痕慢慢往下爬。'.repeat(600)
const script = {
  intent: [MOVE_BAR, MOVE_HOME, '{"commands":[]}', MOVE_BAR, RECALL],
  narration: [LONG_BODY],
  extraction: [
    '{"narrativeLine":"主角在大堂酒吧向阿Ken借了兩百元，說好月底還","characters":[{"id":"bartender_ken","role":"present"}],"facts":["主角欠阿Ken兩百元，說好月底還"],"importance":4}',
    '{"narrativeLine":"主角回到合租房","characters":[{"id":"roommate_zhou","role":"present"}],"facts":[]}',
    '{"narrativeLine":"主角和周以寧一起吃晚飯","characters":[{"id":"roommate_zhou","role":"present"}],"facts":[]}',
    '{"narrativeLine":"主角又來到大堂酒吧","characters":[{"id":"bartender_ken","role":"present"}],"facts":[]}',
    '{}',
  ],
}
```

（2026-12-16 修訂，M2-retrieval 完成後：正文改長、人物標籤寫 `"role":"present"`。原本的短正文在預算 60000 下，第 5 輪時前四輪的正文全部載入，紀要都是「已涵蓋」，載入的記憶段可能一筆都沒有；沒寫 role 的人物標籤是「被提到」，第 5 輪阿Ken不算在場（ADR 0020）。已在 engine 用同一個劇本驗過：第 5 輪 `rec:rec1` 載入、理由「在場：阿Ken、同一個地點、回想線索：阿Ken、關鍵詞、重要度 4」，`rec:rec2`–`rec:rec4` 已涵蓋，最近正文是第 2–4 輪。）

1. `useScript(page, script)` → `startGame(page)` → 依序 `sendTurn`：「去大堂酒吧找阿Ken借錢」「回家」「和周以寧吃晚飯」「再去酒吧」「問阿Ken：上次借的錢，月底還可以嗎？」。
2. 點工具列「檢視」→「敘事正文」頁籤：看得到「送出的記憶（載入 a／候選 b）」，a ≥ 1。截圖。
3. 查詢一行包含「回想線索：阿Ken、欠的錢」與「在場：阿Ken」「地點：四季國際中心 1F 大堂」（「提到：周以寧」也會有：掃描文字含之前幾輪的玩家輸入）。
4. 清單裡 `data-id="rec:rec1"`（第 1 輪的紀要）那一行是「載入」，理由包含「回想線索」與「在場：阿Ken」。
5. 第 4 輪的紀要（`rec:rec4`）是「已涵蓋」（已經在最近正文裡）。
6. 勾「只看載入的」：只剩「載入」的行。
7. 切到「意圖解析」頁籤：有 `recall` 區塊時一樣畫得出來，沒有就不畫（不報錯）。
8. 手機寬度（`npm run e2e:ui` 的手機專案）下清單換行、不溢出對話框。截圖。

（紀要的記憶段 id 是 `rec:` 加 `TurnRecord.id`，`TurnRecord.id` 是 `rec<輪次>`，所以第 1 輪是 `rec:rec1`。）

## 完成時回報

改了哪些檔、build 與 e2e 結果、步驟 2、8 的截圖、引擎介面和工單不一致的地方。
