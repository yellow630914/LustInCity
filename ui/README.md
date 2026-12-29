# 魔都迷途 — ui

Vue 3 + Pinia + Vite 的遊戲畫面。引擎與 AI 管線在 `../engine`（以 `@engine/*` 引用），這裡只負責畫面、設定、存檔，以及把瀏覽器端的 AI 服務接進引擎。

```bash
cd ui
npm install      # 只要裝這裡；引擎用到的套件也從 ui 的 node_modules 找
npm run dev      # 開發伺服器
npm run build    # vue-tsc 型別檢查 + 打包到 dist/
npm run e2e:ui   # Playwright 從畫面操作（不需要 AI，桌機＋手機）
npm run e2e:ai   # Playwright＋真 AI 的白箱（金鑰見 dev/test-harness.md §4）
```

## 結構

| 路徑 | 內容 |
|---|---|
| `src/views/HomeView.vue` | 首頁：繼續、新遊戲、讀檔、設定 / 世界書 / 提示詞 |
| `src/views/NewGameView.vue`、`WorldView.vue`、`PromptsView.vue` | 新遊戲、世界書、提示詞：獨立畫面，由頂部頁籤列（`components/TopBar.vue`）切換 |
| `src/views/GameView.vue` | 遊戲主畫面：工具列、正文（串流）、狀態欄、輸入框 |
| `src/components/dialogs/` | 對話框：設定、存讀檔、主角、人物、地圖、檢視提示詞、看圖、回合紀要 |
| `src/components/game/` | 正文段落（StoryEntry）、狀態欄（StatusPanel）、頭像 |
| `src/components/settings/` | 照抄 ElondiaRPG：模型來源、插圖生成、ComfyUI、插圖提示詞 |
| `src/services/ai/` | 照抄 ElondiaRPG 的 AI 服務（Anthropic / OpenAI / Gemini / Vertex / OpenAI 相容、本機轉送）；`engineBridge.ts` 把它們接成引擎的 Provider |
| `src/services/image/` | 照抄 ElondiaRPG 的生圖服務（OpenAI / NovelAI / ComfyUI、提示詞預處理） |
| `src/stores/` | settings（模型來源與功能分配）、prompts（提示詞組）、world（世界包與玩家修改）、game（進行中的遊戲與存檔）、gallery（IndexedDB 圖庫）、image / imageQueue、ui（畫面與對話框） |

## 設定與模組面板

- 設定 →「顯示」：「移動時寫抵達描寫」「上班、上課時寫正文」（皆預設關，存在本機設定）。地點動作按鈕若是安靜的（`ActionView.quiet`，如「上班」）且「上班、上課時寫正文」開著，才以 `describe: true` 呼叫 `runAction`；否則由引擎寫系統紀錄（被打斷、要回答時引擎自動改寫正文）。
- 「工作」「合約」等分頁、面板與確認卡都是通用元件畫引擎給的資料（`Kernel.tabs`／`panels`、`state.pending`）；介面不為特定模組寫元件，條款可見與否、按鈕灰不灰都由引擎判斷。
- App 格（`game/AppGrid.vue`）：`TabView.layout === 'apps'` 的側欄分頁把面板畫成圖示格，點一格看那個面板、上方「‹ 分頁名稱」回到格子。手機改成裝置外殼後目前只有測試世界這類還用得到。
- 角標：頁籤、面板入口、裝置與 App 圖示只照引擎給的 `badge` 數字畫（99 以上寫「99+」）。

## 主角頁、人物、物品、地圖

- 主角頁（`dialogs/HeroDialog.vue`）：引擎標了 `hero` 的面板（穿著、刺青紋身）、身體十四個部位、主角的人物頁面板，各一個分頁。`layout: 'slots'` 的節畫成部位格子（`game/HeroSlots.vue`），不畫人形；點一格列出 `slot` 含這一格的列。工具列「主角」、狀態欄的主角卡、`openPanel(hero 面板)` 都開這裡。
- 人物對話框只列主角以外的人；「作息」一節用 `personRoutine`，編輯元件 `world/ScheduleEditor.vue` 和世界書角色頁共用，存檔送 `edit_person`。
- `layout: 'tiles'` 的面板（`game/TilesPanel.vue`）：每節一頁的圖示格，可多選；只給「選中的都有」的按鈕，一件排一個指令。
- 地圖（`dialogs/MapDialog.vue`、`game/MapTree.vue`）：工具列「地圖」。SVG 樹狀圖，只畫選中地點的上一層、同層、下一層；六角形是裡面還有地方。

## 裝置（手機外殼）

- 引擎給的裝置（`deviceViews`）不在側欄的分頁裡，而是工具列與側欄的一個入口；打開是 `device/DeviceShell`（桌機佔側欄那一欄，900px 以下蓋滿畫面）。介面不寫任何 App、分頁的名稱與 id，有什麼、叫什麼、角標多少都照引擎。
- 畫面元件在 `components/device/`：桌面、`AppView`（`appView` 給的對話、列、文字、按鈕）、`AppTab`（整個分頁變成的 App，和側欄同樣的群組與面板）、聯絡人頁、通知（清單與橫幅；讀檔不跳橫幅）。面板超過三節時前兩節展開，其他點進去看。
- 區塊在 `components/device/blocks/`：卡片（雙欄、清單、一屏一則、房間、格子）、貼文與留言、個人頁、尺度條、數字、表單、對話。版面只看 `layout`，沒有任何一個是某個平台專用的。照片與影片是 `PicView`：插畫底圖（`sceneArt.ts`，世界包每個畫面類別一張，沒有的退回「其他」；成人類別只畫抽象封面）加一句描述，有照片 id（主角的照片）或引擎給了 `pic.draw`（別人的貼文）且設定了生圖時可以「出圖」；圖存在圖庫的 `局:photo:id` 與 `局:post:貼文:內容雜湊`，刪除一局時一起清。
- 旁人的聲音（`stores/crowd.ts`）：`runCrowd` 收到一則畫一則；下一頁滑到這一頁六成時要；沒寫出來照原樣顯示理由加「再試一次」；切頁、收起、開始一輪時中止，收到的留著。清單只在介面記憶體（每份最多 200 則），換局、讀檔清掉；存檔裡的以引擎給的為準（照 id 對）。
- `src/e2e/feedDemo.ts`：把每種區塊擺出來的假資料 App，只有 `window.__LIC_E2E__.fixtures === 'feed'` 時載入（`tests/e2e/feed.spec.ts`）。
- 返回一次退一層（`stores/device.ts` 的 `back`）：彈出的東西 → 人物頁或點進去的節 → App 的上一層 → 桌面 → 收起。畫面上的兩個返回、Esc、瀏覽器返回都走同一個函式；返回不送指令，打到一半的字留著。從一個 App 跳到另一個（例：聯絡人頁的「傳訊息」）後，在跳到的那一頁返回會回到原來那一頁。裝置裡新加的彈出框用 `composables/usePopup` 登記。
- 對話頁（ADR 0062）：傳出去是立刻生效的指令（`send.run: 'app'`），不跑一輪；對方的回覆走 `more`（旁人的聲音），寫的時候送出鈕換成「停止」，停下的同一份不自動再要。`end`（放在標題列右邊）收起裝置，由 `game.runFirst` 只把還沒寫的寫進故事。`send.to`：送出後換到那一頁。
- 下一輪會先寫進故事的事（`firstCommands` → `game.first`）：輸入框上方的標籤（不能拿掉，點了回到那個對話）；「重新判定」會丟掉它們，先 `confirm`。
- 其他按鈕照舊排進下一輪，底部顯示已排幾件。
- e2e 找面板一律用 `tests/e2e/fixtures.ts` 的 `openPanel(page, 面板 id)`／`closePanel`，不管它在側欄、工具列還是裝置裡。

## 場景畫面（直播）

- 引擎的 `sceneView` 有畫面時，`components/stage/SceneStage` 蓋住正文與狀態欄：左邊正文（分隔線照 `segments`）、右邊聊天室（`SideFeed`）、下面是輸入框上的快速回覆與小按鈕（`SceneBar`）。標題、數字、按鈕、卡片、結算的列全照引擎，介面不認得是哪一種場景。
- 聊天室的節奏在 `stores/stage`：`releaseOffsets` 算每一則什麼時候出現，只管計時；讀檔、切版本、倒回時整段直接顯示。
- 設定 → 顯示 →「聊天室由 AI 寫」寫進 `session.options.side`，下一段生效。
- 正文裡的「> 暱稱：留言」畫成引文框（`components/game/Prose`）。

## 開局、這一局、照常過幾天

- `NewGameView`：上面一排劇本卡（`start.options` 裡有 `scenario` 的），「自己來」才有勾選項目、可改的數字（`startNumbers`）與開場一行；送 `applyStart` 的第三個參數。
- 「這一局」開關（`components/ui/SwitchList`）：清單照 `gameSwitches`，改了用 `runInstant` 送 `set_switch`；開局畫面的「更多」裡也能先選。
- `RoutineDialog`：`routineClashes` 有撞到才問先哪一類（上次選的記在設定），`runRoutine` 的 `onDay` 更新第幾天並讓出一次。

## 挑怎麼寫、場景的數值、故事偏好

- `ChoiceCard`：引擎的 `onChoice`（`stores/game` 的 `choice`、`choose`）給什麼畫什麼，出現在正在寫的那一輪裡。
- 場景模式自己的狀態欄群組（id 以「.模式」結尾，`composables/useSceneGroup`）放狀態欄最上面；手機版在場景標示那一列點開。
- 故事偏好（`StoryPrefFields`）：設定的「這一局」與開局畫面；改了用 `set_story_pref` 立刻生效，上次用的記在設定。

## 再記一次（ADR 0060）

最新一輪的動作列，以及沒記到時正文底下，都有「再記一次」（`ReextractButton`）；能不能按、有沒有沒記到照 `reextractState`。進行中正文留在原地、只顯示階段與停止；不重畫插圖。

## 直接改資料（ADR 0046）

- 遊戲畫面：狀態欄「已知事實」清單上方與人物框標題旁各有一個不顯眼的「編輯」（`ui/EditToggle.vue`），打開才看得到改、刪、補、儲存、移除與面板上的改資料按鈕（`PanelSections` 的 `editing`；引擎標 `instant` 的按鈕）。遊戲面板對話框裡有這種按鈕時也有同一個「編輯」；沒打開時，沒填值、只供編輯的列不畫。
- 主角的「編輯」改的是背景與十四個部位（`dialogs/ProtagonistBody.vue`，`edit_protagonist`）；私密部位預設摺疊。讀外貌一律用 `partsOf`、`descriptionOf`；生圖用 `protagonistAppearance`（不帶私密部位）。
- 開局畫面的勾選項目照世界資料的 `start.options` 畫，用 `applyStart` 疊出開局；建立狀態與 session 用同一份世界。
- 一律走 `game.instant`（引擎的 `runInstant`）：立刻生效、不花一輪、自動存檔；能不能改、理由都由引擎給；生成中按不下去。
- 逐行清單（事實、人物筆記）共用 `ui/EditableList.vue`。移除的人收在人物清單下的「已移除」。
- 世界書 → 商品（`components/world/GoodsPage.vue`）：衣物、用品、刺青圖案的查看、搜尋、篩選、新增、修改、刪除、還原。清單、欄位與檢查全照模組宣告（`engine/src/world/lists.ts`），畫面不寫死欄位；只把改過的那一筆寫進「玩家修改」的 `edits`。清單一次畫 100 列，捲到底再加。
- 世界書 → 地點（`components/world/PlacesPage.vue`）：地點樹、搜尋、新增與修改。樹與搜尋是 `PlaceTree.vue`，選地點的欄位一律用 `PlacePicker.vue`（下面都是 `engine/src/world/places.ts`）。
- 世界書 → 劇情（`components/world/PlotPage.vue`）：這一局（`edit_seed`）與各劇本（「玩家修改」的 `startEdits`）的劇情節點，和「只給敘事」的條目。
- 世界書 → 角色：內建或匯入的角色可以「停用」（寫進「玩家修改」的 `removeCharacters`），自己新增的是「刪除」。都只影響之後新開的遊戲：每個存檔有自己的角色名單（ADR 0073），遊戲畫面要角色一律讀 `game.view.world`，不讀 `useWorld()`。世界包頁列出 `worldProblems` 找到的資料問題，只提醒不擋。

## 資料保存

- API key、設定、提示詞組、世界書修改、存檔：這個瀏覽器的 localStorage（`lustincity.*`）。請求直接從瀏覽器送到各服務。
- 形象圖與插圖：IndexedDB（`lustincity-images`），以「局 id」分開。
- 服務不支援瀏覽器直連（CORS）時，可以在設定裡開「經本機轉送」，`npm run dev` 的開發伺服器會代轉。
