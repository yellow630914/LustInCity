# M4-map-ui

- 交給：lic-ui
- 目標：地圖：大樓的剖面（依上層與樓層）與城市的地點，標出現在的位置、路程、標籤與各模組的註記；灰掉到不了的地方（顯示理由）；點了就前往（安靜的一輪：不等 AI）。系統紀錄的樣式；設定「移動時寫抵達描寫」。
- 設計書出處：04 章 §2、§6.1–6.3；03 章 §7（狀態欄的地點行）；`dev/adr/0038-…md` §5、§7；`dev/work/M4-overview.md` 決定 D2
- 層：介面
- 前置：`M4-core` 已提交（`mapView`、`runTravel`、`NarrativeEntry.quiet`、`TurnResult.quiet`）。
- 可以改的路徑：
  - `ui/src/components/dialogs/MapDialog.vue`（新）、`ui/src/components/game/**`、`ui/src/components/TopBar.vue`、`ui/src/views/GameView.vue`、`ui/src/components/ui/iconPaths.ts`
  - `ui/src/stores/game.ts`（加 `map` 的 view 與 `travel(to)`；這一步只有這張單改它）
  - `ui/src/stores/settings.ts`、`ui/src/components/dialogs/SettingsDialog.vue`（「移動時寫抵達描寫」，預設關）
  - `ui/tests/e2e/map.spec.ts`（新）
- 可以用的介面：`@engine/pipeline/map`（`mapView`、`runTravel`、`MapNodeView`）；`NarrativeEntry.quiet`；既有的 `runTurn` 的回呼（`onStage`、`onText`）與錯誤處理（照 `runAction` 的用法：灰掉的按鈕 `runTravel` 會丟出「行動名稱：理由」）
- 不可以做的事：
  - 不改 `engine/`、不 commit。
  - 介面不自己判斷到不到得了、開沒開、要不要卡（全部照 `mapView` 的 `disabled` 與 `notes`）；不寫死地點 id、模組 id、標籤或樓層的名詞。
  - 不另做一套「即時移動」：前往一律走 `runTravel`（一輪，進時間線，可以撤銷與重新判定）。
- 驗收測試：`cd ui && npm run build` 通過；`npm run e2e:ui` 全部通過（含新的 `map.spec.ts`）。
- 完成時回報：改了哪些檔、e2e 結果、截圖（桌面與手機各一張）、和這張單不一樣的地方。

## 要做的事

1. **入口**：狀態欄的地點行（`.where`，現在只顯示名稱）點了打開地圖；TopBar 加一個 `map` 圖示的按鈕。手機版同樣兩個入口。
2. **地圖對話框**（`MapDialog.vue`）：
   - 資料只有 `game.map`（每次 tick 從 `mapView(session)` 取）。
   - 版面：沒有上層的地點是「城市」那一欄（依路程排序，近的在前）；有下層的地點可以展開。下層有 `level` 的，照 `level` 由高到低疊成剖面（地下在最下面），同一層的單位排在那一層裡；沒有 `level` 的下層照資料順序列在上層裡。
   - 每個地點：名稱、標籤（小字）、註記（`notes` 的圖示與文字）、從這裡過去的分鐘與交通方式（例：「電梯 3 分」「地鐵＋電梯 48 分」）；目前地點標「你在這裡」。
   - 灰掉的地點仍可展開、看得到註記，按鈕灰掉並顯示 `disabled` 的理由（滑鼠移上去與手機長按都看得到）。
   - 點「前往」：`game.travel(id)`（關掉對話框、進入回合中的狀態，和送出輸入一樣擋住重複送出）。
3. **`game.travel(id)`**：`runTravel(session, id, { describe: settings.travelNarration, onStage, onText, signal })`；錯誤（灰掉、已經在這裡）照現在 `runAction` 的錯誤顯示。結果照一般的回合更新畫面。
4. **系統紀錄的樣式**：`NarrativeEntry.quiet` 的那一輪在故事區用較小、較淡的字（像旁白的系統紀錄），前面一個小圖示（`road` 或 `compass`）；Swipe（重生成）照常可以用——按了會寫出真正的正文。
5. **設定**：遊戲設定加「移動時寫抵達描寫」（`travelNarration`，預設關）；說明「點地圖移動時寫一段抵達的正文（會呼叫 AI）。關掉時由系統直接記錄抵達，遇到需要描寫的偶遇仍會寫」。
6. 手機版：地圖對話框全螢幕、剖面可以捲動；按鈕不超出畫面。

## 驗收測試（`ui/tests/e2e/map.spec.ts`，假 AI，`useScript`）

- 打開地圖：看得到城市的地點與大堂（用目前的世界包：`fsic_1f` 等），每個有分鐘。
- 從老小區點「前往」大堂：故事區多一則系統紀錄（含「來到」與分鐘），**沒有**送出正文的請求（假 AI 的 narration 回覆沒有被用到），地點行換成大堂，時間前進。
- 設定打開「移動時寫抵達描寫」後再前往：寫出正文（假 AI 的 narration）。
- 撤銷那一輪（既有的撤銷）回到原地。
- 灰掉的情形：用 `M4-core` 的測試模組做不到時（介面的測試模式沒有門禁），這一項留給 `M4-stage-ui`，在回報裡寫明。
