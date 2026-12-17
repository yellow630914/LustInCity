# M2-fixes-ui

M2 收尾修正的介面工單。兩個架構師各寫一節（批 A、批 B），互不相依；lic-ui 可以分開做、分開回報。

<!-- 批 A 的小節寫在這一行之後、「批 B」之前（或檔尾），不要改批 B 的內容 -->

## 批 A：掃描深度的設定、檢索紀錄的「分數太低」、「只給敘事」鎖定、章節晚一輪（ADR 0025）

- 交給：lic-ui
- 目標：玩家可以在設定裡調世界書的掃描深度（0–10，預設用世界包的值）；檢視的「送出的記憶」認得新的狀態 `low`；世界書編輯器勾「只給敘事」時「送給」只剩正文並鎖定（常駐條目也一樣）；章節的 e2e 跟著引擎改成第 16 輪才出現。
- 設計書出處：02 章 §2.3、§2.5、§3.1、§3.2（設計書還沒改，以 `dev/adr/0025-記憶檢索與知識觸發的修正.md` 為準：決定 1、3、4、6、7）
- 層：介面
- 前置：engine 的 M2 收尾修正批 A（已完成）。**現在 `cd ui && npm run build` 會失敗**：`RecallTrace.vue` 第 28 行 `STATUS[it.status]`，`status` 多了 `'low'`（TS7053）。第 1 點修好才能 build，請先做。
- 可以改的路徑：
  - `ui/src/components/game/RecallTrace.vue`
  - `ui/src/stores/settings.ts`、`ui/src/components/dialogs/SettingsDialog.vue`
  - `ui/src/stores/game.ts`（只改 `makeSession` 傳 `options`，以及設定改變時套用到目前的 session）
  - `ui/src/views/WorldView.vue`（只改條目的「只給敘事」與「送給」）
  - `ui/tests/e2e/chapter.spec.ts`（15 → 16 輪）、`ui/tests/e2e/scan-depth.spec.ts`（新檔，寫下面的 UI 驗收步驟）、`ui/tests/e2e/fixtures.ts`（只在需要時）、`ui/tests/e2e/recall.spec.ts`（只在跑不過時，見第 5 點）
- 可以用的介面（engine，以 `@engine/*` 引用）：
  - `@engine/world/lore`：`DEFAULT_SCAN_DEPTH`（1）、`SCAN_DEPTH_MAX`（10）、`clampScanDepth(v: unknown, fallback = 1): number`（不是有限的數字用 fallback；四捨五入、夾在 0–10）、`NARRATOR_ONLY_NOTE`（「（敘事背景：主角目前不知道這件事，正文不要讓主角或旁白說破）」）。
  - `@engine/pipeline/session`：

    ```typescript
    interface SessionOptions { scanDepth?: number }   // 玩家設定；不進存檔、不影響重播
    interface Session { …; options: SessionOptions }  // 介面可以隨時直接改：session.options.scanDepth = 3（下一次組 prompt 生效）
    createSession({ …, options?: SessionOptions })
    function scanDepthOf(s): number                   // 實際用的值：玩家設定 ?? 世界包的 World.scanDepth ?? 1
    ```

  - `World.scanDepth`：世界包的預設（魔都迷途是 1）。介面顯示「用世界的預設（n）」時讀 `game.view?.world.scanDepth`（沒有開局時讀 `useWorld()` 合併後的世界）。
  - `@engine/prompts/compose` 的 `RecallTrace`：`items[].status` 是 `'included' | 'covered' | 'low' | 'budget' | 'filtered'`。`low`＝分數不到下限（`@engine/pipeline/memory` 的 `RECALL_MIN_SCORE`，0.35），沒有載入。被章節涵蓋、沒有被這一輪的回想線索指到的紀要不是候選，不會出現在清單裡（不是 `covered`）。
  - 章節：引擎在**到期的下一輪**的最後壓縮（最新一輪還能撤銷，不壓縮）：15 輪的章節在第 16 輪的最後產生，內容照舊是第 1–15 輪。
  - 正文 prompt 的 user 順序變了：開頭區塊 → 【最近的正文】→【相關記憶與知識】→【狀態】…→ 這一輪的輸入。檢視照原文顯示即可，不用改。
- 不可以做的事：
  - 不改 `engine/`、不 commit。
  - 不在介面判斷觸發、分數、哪些段要載入（只顯示引擎給的）。
  - 掃描深度不寫進存檔（它是玩家的偏好，跟著 AI 設定存在 localStorage）。

### 要做的事

1. **檢索紀錄（`RecallTrace.vue`）**：`STATUS` 加 `low: '分數太低'`。`low` 的項目整列淡色（和 `budget` 一樣的寫法即可）；狀態標籤的 `title` 寫「分數不到 0.35（RECALL_MIN_SCORE），沒有載入」（數字從 `RECALL_MIN_SCORE` 讀）。「只看載入的」與摘要「載入 n／候選 m」照舊。
2. **掃描深度的設定**
   - `settings.ts`：`SavedSettings` 加 `scanDepth: number | null`（`null`＝用世界包的預設）；`defaults()` 是 `null`；`load()` 讀到數字時 `clampScanDepth(saved.scanDepth)`，其他（沒有、不是數字）是 `null`。store 對外給 `scanDepth`（ref）與 `setScanDepth(v: number | null)`（寫入時夾值、存檔）。
   - `SettingsDialog.vue`：在 AI 路由的表格下面加一區「世界書」：
     - 一個 checkbox「用世界的預設（n）」（`data-testid="scan-depth-default"`，n＝目前世界的 `scanDepth`）；勾著時數字欄停用。
     - 數字欄「掃描最近幾輪正文」（`<input type="number" min="0" max="10" step="1" data-testid="scan-depth">`）；改了就 `setScanDepth`。
     - 說明（淡色小字）：「世界書的關鍵字會在玩家這一輪的話、回想線索、目前地點，以及最近幾輪的正文裡找。0＝不看正文；數字越大越容易觸發，也越佔 prompt。」
   - `game.ts`：`makeSession` 的 `createSession({ …, options: scanDepth !== null ? { scanDepth } : {} })`；`watch` 設定的 `scanDepth`：有 session 時改 `session.options.scanDepth`（`null` 時 `delete session.options.scanDepth`），不用重建 session，也不用 `touch()`。
3. **世界書編輯器（`WorldView.vue`）**
   - `toggleAudience(true)`：`lore.audience = 'narrator'`，同時 `lore.tasks = ['narration']`。`toggleAudience(false)`：拿掉 `audience`，`tasks` 不動（之後玩家可以再勾）。
   - 「送給」的每個 checkbox：`lore.audience === 'narrator'` 時全部 `disabled`，顯示上只有「正文」勾著（就算舊資料的 `tasks` 還有別的——引擎一律只送正文，`appliesTo`）；`title`「只給敘事的條目只送給正文」。常駐（`constant`）的條目也一樣。
   - 打開舊條目時不改資料，只照上面的規則顯示。
4. **章節的 e2e（`chapter.spec.ts`）**：「15 輪後出現章節…」改成送 16 輪（標題改成「16 輪後出現章節…」）；卡片仍是「第 1–15 輪」、檢視的章節摘要 prompt 仍有「第 15 輪」。回合紀要對話框沒有章節時的文字（「每 15 輪或每過一個遊戲週整理一次」）不用改。
5. **`recall.spec.ts`**：照跑。`rec:rec1` 應該仍是 `included`、`rec:rec4` 仍是 `covered`（引擎端估算：rec4 有阿Ken在場、今天，分數約 0.46，過下限）。跑不過時不要改引擎，把實際的狀態與分數（`inspectRecall`）寫進回報。
6. `npm run build` 通過；原有的 e2e 全部通過。

### 驗收測試

- `cd ui && npm run build` 通過（第 1 點修好之前會失敗）。
- 下面的 UI 驗收步驟寫成 `ui/tests/e2e/scan-depth.spec.ts`，`npm run e2e:ui` 全部通過（截圖附在回報）。

### UI 驗收步驟（Playwright，e2e 測試模式）

開局用 `startGame(page)`（開局在老小區合租房）、送出用 `sendTurn(page, 文字)`、劇本用 `useScript(page, 劇本)`、記憶用 `inspectRecall(page)`、存讀檔用 `saveAndReload(page)`（都在 `ui/tests/e2e/fixtures.ts`）。設定在 `nav.tools` 的「設定」按鈕。

魔都迷途的世界書裡「小紅書」是 st13、st14 的觸發詞（`kn:st14#0` 是「系統互動：瀏覽小紅書」的概述段）。

```typescript
const script = {
  intent: ['{"commands":[]}'],
  narration: ['周以寧窩在沙發上滑小紅書，笑得很開心。', '窗外下起了小雨。'],   // 第 1 輪提到小紅書，之後都是第二句
  extraction: ['{}'],
}
const kn = async (page) => (await inspectRecall(page)).items.filter((i) => i.id.startsWith('kn:st14#'))
```

1. `useScript(page, script)` → `startGame(page)` → `sendTurn` 三輪（「看看她在幹嘛」「發呆」「發呆」）。`kn(page)` 是空的（預設 1 輪：第 3 輪只看第 2 輪的正文；第 2 輪看得到第 1 輪，那一輪有觸發，不用驗）。
2. 開設定：世界書一區「用世界的預設（1）」勾著、數字欄停用。取消勾選，數字填 3，關閉。`sendTurn(page, '發呆')`（第 4 輪看第 1–3 輪）→ `kn(page)` 有 `kn:st14#0`，狀態 `included`。截圖（設定的那一區）。
3. 設定改成 0 → `sendTurn(page, '發呆')` → `kn(page)` 是空的。`sendTurn(page, '我也打開小紅書看看')` → `kn(page)` 有 `kn:st14#0`（玩家輸入一律觸發）。
4. 檢視 → 敘事正文 → 送出的記憶：`kn:st14#1` 是 `low`（引擎端同樣的劇本實測分數約 0.31；第 2 輪起每次觸發都是），`[data-testid=recall-item][data-id="kn:st14#1"]` 顯示「分數太低」、整列淡色；「只看載入的」勾起來時看不到它。截圖。（實測不同時不要改引擎，把 `inspectRecall` 的結果寫進回報。）
5. `saveAndReload(page)` → 開設定：數字仍是 0（存在設定，不在存檔）。勾回「用世界的預設（1）」→ 關閉 → 重新整理頁面 → 開設定：仍勾著。
6. 世界書 → 條目 → 新增條目：勾「常駐」再勾「只給敘事」→「送給」只有「正文」勾著、全部停用。取消「只給敘事」→「送給」可以勾。再勾回「只給敘事」，內容填「地下室有一扇不對外開放的門。」，儲存。截圖。
7. 開新局（`startGame`）→ `sendTurn(page, '在家')` → 檢視：「敘事正文」的 system 有「（敘事背景：主角目前不知道這件事，正文不要讓主角或旁白說破）」與「地下室有一扇不對外開放的門。」；「意圖解析」的 system 沒有「地下室有一扇」。
8. 手機寬度（375）：設定的世界書一區不溢出。截圖。

### 完成時回報

改了哪些檔、build 與 e2e 結果、步驟 2、4、6、8 的截圖、`recall.spec.ts` 的結果（跑不過時附實際的狀態與分數）、引擎介面和工單不一致的地方。


## 批 B：已經不成立的已知事實、整理的那一行（ADR 0026、0027）

- 交給：lic-ui
- 目標：狀態欄的「已知事實」多一個可以展開的「已經不成立的（n）」清單（事實整理判定過期或合併掉的）；確認本輪變化的「整理已知事實：…」那一行與整理失敗的警告照常顯示。
- 設計書出處：02 章 §2、§4（事實整理；設計書還沒改，以 `dev/adr/0027-通用事實的整理.md` 為準）；`dev/adr/0026-整理記憶的排程與退避.md`（警告的寫法）
- 層：介面
- 前置：engine 的 M2 收尾修正批 B（已完成；`GameState.facts` 的意思沒變，現在的畫面不改也能 build）
- 可以改的路徑：
  - `ui/src/components/game/StatusPanel.vue`（只改「已知事實」那一張卡）
  - `ui/tests/e2e/facts.spec.ts`（新檔，寫下面的 UI 驗收步驟）
- 可以用的介面（engine，以 `@engine/*` 引用）：
  - `@engine/modules/core` 的 `factsStateOf(state)` 與型別 `FactRecord`、`FactsState`（`engine/src/modules/core/facts.ts`）：

    ```typescript
    interface FactRecord {
      id: string             // g + 事件序號；合併產生的 g + 序號 + _n；舊存檔推不出來的 go1…（給 AI 與檢索用，介面不顯示）
      text: string           // 提示詞要求 40 字內，程式不截（安全網 200）：要能換行
      turn: number           // 記下的輪次（合併產生的：被合併的最晚那一條；舊存檔推不出來的是 0）
      time?: GameTime        // 記下的遊戲時間；舊存檔推不出來的沒有
      supersededBy?: string  // 有值＝已經不成立：被合併進哪一條（事實 id），或在哪一次整理判定過期（事件 id，同時有 expired）
      expired?: true         // 事實整理判定過期（不是被合併）
      mergedFrom?: string[]  // 合併產生的：合併了哪些事實的 id
    }
    interface FactsState { items: FactRecord[]; lastTidy?: number }   // items 依產生的順序，含已經不成立的
    function factsStateOf(state): FactsState   // 舊存檔沒有模組狀態時也算得出來（不改狀態）
    ```

  - `GameState.facts`（`st.facts`）照舊是「現在成立的事實的文字」，卡片標題的條數、現在的清單都照舊用它。
  - `@engine/world/calendar` 的 `formatDay(calendar, time)`（`calendar` 用 `game.view?.world.calendar`）。
  - 本輪變化（`ChangesPanel.vue` 不用改）：事實整理有改到事實時有一行，引擎寫好的句子是「整理已知事實：1 條已經不成立、2 條合併成 1 條」，圖示 `notebook`，沒有撤銷鈕（引擎的流程）。整理失敗的警告寫在 `game.warnings`：「整理已知事實失敗：理由（2 輪後再試）」；失敗紀錄（`upkeep_failed`）不顯示在本輪變化。
- 不可以做的事：
  - 不在介面判斷事實成不成立（只看 `supersededBy`）、不改 `engine/`、不 commit。
  - 不顯示事實的 id。

### 要做的事

1. **`StatusPanel.vue` 的「已知事實」卡**
   - `past` = `factsStateOf(game.view.state).items.filter((f) => f.supersededBy)`，依 `turn` 新到舊（一樣時依原本的順序倒過來）。讀狀態的 computed 照現有寫法從 `game.view` 取。
   - 卡片出現的條件改成 `st.facts.length || past.length`（全部都不成立時也看得到）。
   - 現在成立的清單照舊（`data-testid` 加上 `known-facts`）。
   - `past.length` 時，在清單下面加 `<details data-testid="facts-past">`，`<summary>` 是「已經不成立的（n）」；裡面每條一行（`data-testid="fact-past"`）：刪除線、淡色的文字；後面淡色小字——`expired` 的寫「已過期」，其他（被合併的）寫「已合併」，有 `time` 時再加 `formatDay`。被合併的那一條，`title` 屬性放它合併成的那一條的文字（`items.find((x) => x.id === f.supersededBy)?.text`，找不到就不放）。
   - 現在成立、`mergedFrom` 有值的事實，在現在的清單裡後面加淡色「（整理過）」。
2. `npm run build` 通過；原有的 e2e 全部通過。

### 驗收測試

- `cd ui && npm run build` 通過。
- 下面的 UI 驗收步驟寫成 `ui/tests/e2e/facts.spec.ts`，`npm run e2e:ui` 全部通過（截圖附在回報）。

### UI 驗收步驟（Playwright，e2e 測試模式）

開局用 `startGame(page)`（開局在老小區合租房）、送出用 `sendTurn(page, 文字)`、劇本用 `useScript(page, 劇本)`、存讀檔用 `saveAndReload(page)`（都在 `ui/tests/e2e/fixtures.ts`）。

第 1 輪萃取記下 21 條事實；第 2 輪的最後，上一輪以前的事實多於 20 條，引擎送一次事實整理（`summarization`），劇本回「第 2 條過期、第 3、4 條合併」。

```typescript
const small = Array.from({ length: 19 }, (_, i) => `合租房的小事${i + 1}`)
const zhou = { id: 'roommate_zhou', name: '周以寧', role: 'present' }
const script = {
  intent: ['{"commands":[]}'],
  narration: ['（正文）'],
  extraction: [
    JSON.stringify({ narrativeLine: '和周以寧聊了很多', characters: [zhou], facts: ['主角欠周以寧兩百元', '周以寧約主角週六去看展', ...small] }),
    JSON.stringify({ narrativeLine: '主角還了周以寧一百元', characters: [zhou], facts: ['主角還了周以寧一百元'] }),
  ],
  summarization: ['{"expired":["g9"],"merged":[{"from":["g10","g11"],"text":"合租房的小事1、2都處理好了"}]}'],
}
```

（`g8`–`g28` 是引擎用同樣的劇本、`WORLD_DEF.modules` + `FIXTURE_MODULES`、開局在老小區合租房實測的第 1 輪 21 條事實的 id：`g8`＝主角欠周以寧兩百元、`g9`＝周以寧約主角週六去看展、`g10`＝合租房的小事1、`g11`＝合租房的小事2。id 是 `'g' + 事件序號`，開局流程不同時可能不一樣：步驟 1 之後先用 `page.evaluate` 或狀態欄確認，不是 `g9` 就把實際的 id 寫進劇本。引擎回應的 id 對不上時只會略過並警告「整理已知事實：有 N 筆格式不對或對不上，沒有記錄」，不會失敗。）

1. `useScript(page, script)` → `startGame(page)` → `sendTurn(page, '和周以寧聊天')`。展開狀態欄的「已知事實（21）」：有「周以寧約主角週六去看展」；沒有「已經不成立的」。
2. `sendTurn(page, '還她一百元')`。
3. 本輪變化有一行「整理已知事實：1 條已經不成立、2 條合併成 1 條」，沒有撤銷鈕；「主角還了周以寧一百元」那一行有撤銷鈕。
4. 狀態欄「已知事實（20）」：有「合租房的小事1、2都處理好了（整理過）」、有「主角還了周以寧一百元」，沒有「周以寧約主角週六去看展」「合租房的小事1」。展開「已經不成立的（3）」：「周以寧約主角週六去看展」（刪除線、「已過期」）、「合租房的小事1」「合租房的小事2」（刪除線、「已合併」，滑過去的 `title` 是「合租房的小事1、2都處理好了」）。截圖。
5. 撤銷「主角還了周以寧一百元」：「已知事實」變成 19 條，「已經不成立的」仍是 3 條（整理只碰上一輪以前的事實，撤銷不影響它）。
6. `saveAndReload(page)` → 狀態欄的內容和步驟 5 一樣。
7. 手機寬度：已知事實與已經不成立的清單換行、不溢出。截圖。

### 完成時回報

改了哪些檔、build 與 e2e 結果、步驟 4、7 的截圖、實測的事實 id（和 `g9`、`g10`、`g11` 不同時寫出來）、引擎介面和工單不一致的地方。
