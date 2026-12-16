# M2-save-store-ui

- 交給：lic-ui
- 狀態：使用者已同意（2026-12-16）。提前在 M2 開頭做（目前沒有其他 ui 工單在改 `stores/game.ts`）。
- 目標：存檔從 localStorage 搬到 IndexedDB，長局不會因為瀏覽器約 5MB 的上限而存檔失敗；舊的 localStorage 存檔第一次啟動時自動搬過去；存檔格式不變（匯出的檔案和現在一樣）。
- 設計書出處：01 章 §11、§11.1（ADR 0010 建議改成「JSON 存檔，存在 IndexedDB」）；`dev/adr/0010-記憶的儲存與向量檢索.md` 決定 1
- 層：介面
- 前置：無（和其他 M2 工單互不相依；在 `M2-chapter-ui`、`M2-entity-ui` 之後做，免得同時改 `stores/game.ts`）
- 可以改的路徑：
  - `ui/src/services/saveStore.ts`（新：IndexedDB 的存讀）
  - `ui/src/stores/game.ts`（存讀檔改成非同步）、`ui/src/components/dialogs/SavesDialog.vue`、`ui/src/views/HomeView.vue`、`ui/src/views/GameView.vue`（快速存檔）、`ui/src/App.vue`（啟動時等存檔清單載入，只在需要時）
  - `ui/tests/e2e/fixtures.ts`（每個測試開始時也清掉存檔的 IndexedDB）、`ui/tests/e2e/saves.spec.ts`（新檔，寫下面的 UI 驗收步驟）
- 可以用的介面：瀏覽器的 IndexedDB、`navigator.storage`；engine 的 `saveGame(session)`（`@engine/pipeline/timeline`）與 `createSession`（不變）。圖片的 IndexedDB（`stores/gallery.ts`，資料庫 `lustincity-images`）是寫法的參考，**不要**和它共用資料庫。
- 不可以做的事：
  - 不改 `engine/`、不改存檔的 JSON 格式（`SaveData { version: 2, gameId, state, timeline }`）、不 commit。
  - 設定、提示詞組、世界包的使用者資料仍在 localStorage（小），這張不動。
  - 不在存檔失敗時清掉別的存檔騰空間。

## 要做的事

1. **`services/saveStore.ts`**：資料庫 `lustincity-saves`（版本 1），兩個 object store：`meta`（鍵 = slot，值 = `SaveMeta`）、`data`（鍵 = slot，值 = 存檔的 JSON **字串**）。
   - `listSaves(): Promise<SaveMeta[]>`、`readSave(slot): Promise<string | undefined>`、`writeSave(slot, json, meta): Promise<void>`（同一個 transaction 寫兩個 store）、`deleteSave(slot): Promise<void>`。
   - 存字串而不是物件：存檔當下就 `JSON.stringify`（同步，狀態之後再變也不影響這份存檔），匯出直接用。
   - 寫入依呼叫順序排隊（一個 promise 鏈），自動存檔與手動存檔不會亂序。
   - 沒有 IndexedDB（或打不開）時退回 localStorage（現在的寫法），並在 `console.warn` 記一次。
   - 第一次開資料庫成功後：呼叫一次 `navigator.storage?.persist?.()`（失敗不管）。
2. **搬舊存檔**：啟動時（`listSaves` 第一次呼叫時）若 localStorage 有 `lustincity.saves`：把每個 `lustincity.save.<slot>` 連同 meta 寫進 IndexedDB，**全部寫成功後**才刪掉 localStorage 的這些鍵；任何一個失敗就不刪（下次再搬，已經搬過的覆蓋即可）。
3. **`stores/game.ts`**
   - `saves` 啟動時是空陣列，`init()`（或第一次用到時）非同步載入；載入完前 `savesReady = false`。
   - `save(slot, title?)`：回傳 `Promise<string | null>`。同步取得 `JSON.stringify({ version: 2, gameId, ...saveGame(s) })` 與 meta，再寫入；錯誤訊息：`QuotaExceededError` →「存檔失敗：瀏覽器的儲存空間不夠，請先匯出或刪除舊存檔」，其他 →「存檔失敗：…」。成功後更新 `saves`。
   - 自動存檔（現在 4 處 `save(AUTO_SLOT)`）：`void save(AUTO_SLOT).then(err => err && (warnings.value = [...warnings.value, err]))`（不擋下一輪）。
   - `load(slot)`、`exportSave(slot)`、`importSave(text, slot)`、`removeSave(slot)` 都改成 async，回傳值的意義不變。
4. **畫面**：`SavesDialog.vue`、`HomeView.vue`、`GameView.vue` 的呼叫改成 `await`；首頁的「繼續遊戲」「讀取存檔」在 `savesReady` 之前不顯示或 disabled。存檔對話框下方加一行淡色的說明：「存檔在這個瀏覽器裡；清除網站資料會一起刪掉，重要的進度請『匯出』備份。」（取代現在註解說的 localStorage）。
5. **`fixtures.ts`**：`addInitScript` 第一次載入時除了 `localStorage.clear()`，再 `indexedDB.deleteDatabase('lustincity-saves')`（開資料庫的請求會排在刪除之後，不必等）。

## 驗收測試

- `cd ui && npm run build` 通過。
- `npm run e2e:ui` 原有的測試（存讀檔、Swipe、重新整理）全部通過。
- 下面的 UI 驗收步驟寫成 `ui/tests/e2e/saves.spec.ts`，全部通過（截圖附在回報）。

## UI 驗收步驟（Playwright，e2e 測試模式）

開局用 `startGame(page)`、送出用 `sendTurn(page, 文字)`、劇本用 `useScript(page, 劇本)`、存讀檔用 `quickSave` / `leaveGame` / `loadSave` / `saveAndReload`（都在 `ui/tests/e2e/fixtures.ts`）。劇本：`{ intent: ['{"commands":[]}'], narration: ['（正文）'], extraction: ['{}'] }`。

1. **舊存檔搬家**：用 `page.addInitScript` 在載入前把一份舊存檔寫進 localStorage（`lustincity.saves` = `[{ slot: 'old1', title: '舊的存檔', savedAt: 1, turn: 1, time: '第 1 天 09:05', location: '老小區合租房', gameId: 'gold' }]`、`lustincity.save.old1` = 先用劇本跑一輪、從 `localStorage` 讀出來的真實存檔 JSON，存在測試檔的常數裡或測試裡先產生）。開首頁 →「讀取存檔」列表有「舊的存檔」→ 讀取成功，正文看得到。`page.evaluate` 確認 `localStorage.getItem('lustincity.save.old1')` 是 null。
2. **大存檔**：`useScript` 的正文改成 20,000 字的固定字串，`startGame` → `sendTurn` 3 輪 → `quickSave` 沒有錯誤訊息（這份存檔超過 localStorage 的常見上限的 1/5 以上，三格就會滿；再用 `page.evaluate` 確認 IndexedDB 裡 `data` 的 `quick` 長度大於 100,000 字元）。
3. `saveAndReload(page)` → 最後一段正文還在、可以再 `sendTurn` 一輪。
4. **重新整理**：`page.reload()` → 首頁「繼續遊戲」可以按，按了回到同一局。
5. **匯出匯入**：存檔對話框「匯出」下載的檔案（Playwright 的 `download`）可以用「匯入」讀回來，正文一樣。
6. 存檔對話框看得到「存檔在這個瀏覽器裡……」那一行說明。截圖（桌機與手機各一張）。

## 完成時回報

改了哪些檔、build 與 e2e 結果、步驟 6 的截圖、`navigator.storage.estimate()` 在測試瀏覽器裡的配額（記一筆就好）。
