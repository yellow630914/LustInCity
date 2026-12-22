# M6-ui

- 交給：lic-ui
- 目標：M6 的介面：手機分頁畫成 App 格（訊息、網購）、面板與分頁的角標、聊天中的輸入框提示與橫幅、紀錄上的遠端標示、購物面板的操作、圖示；e2e 與手機版。
- 設計書出處：11 章 §1–§2（手機殼、App）、§8（聊天）；05 章 §6.1.1（「在這裡購物」）；`dev/adr/0044-M6新掛點（遠端場景、玩家的話、場景的輸入、角標與App版面）.md` §3、§4；`dev/work/M6-overview.md` 決定 D1、D6、D9；`ui/README.md`
- 層：介面（`ui/`）
- 前置：`M6-wiring` 提交。
- 可以改的路徑：`ui/src/**`、`ui/tests/**`、`ui/README.md`
- 可以用的介面：`Kernel.panels`（`PanelView.badge`）、`Kernel.tabs`（`TabView.layout`）、`statusTabs`／`personTabs`（`StatusTab.badge`、`PersonTab.badge`）、`sceneOf`（`label`、`remote`、`input`、`participants`）、`runStaged`、`availableActions`／`runAction`、`answerCommand`；紀要 `TurnRecord.sceneMode`、`characters`（`role: 'remote'`）。
- 不可以做的事：
  - 不改 `engine/`（需要引擎改的，寫 bug 報告或回報總指揮）。
  - 介面不為特定模組寫元件：App 格對任何 `layout: 'apps'` 的分頁都成立，App 就是那個分頁的面板；角標只照 `badge` 的數字畫。不寫「手機」「周以寧」「購物」這類字串在元件裡（從引擎的 `title`、`label`、`input` 來）。
  - 不把正文改畫成聊天氣泡（正文為核心，介面不反客為主）；聊天的格式交給正文（「名字：內容」）。
  - 不 commit。
- 驗收：`npm run build` 通過；`npm run e2e:ui` 全綠（含新的 `phone.spec.ts`、`shop.spec.ts`）；手機版截圖。
- 完成時回報：改了哪些檔、e2e 結果、截圖路徑、需要引擎改的事。

## 要做的事

1. **App 格（`TabView.layout === 'apps'`）**：
   - 這一頁先畫一格一個 App（面板）：面板的 `icon`（沒有時用 `grid` 之類的通用圖示）、`title`、角標（`badge`）。依 `order` 排；手機版一列三到四個。
   - 點一個 App → 畫那個面板（照舊用 `PanelSections`），上方一列「‹ 〈分頁名稱〉」回到 App 格。重新整理狀態（tick）時停在同一個 App；那個 App 消失（`when` 不成立）時回到 App 格。
   - 沒有 `layout` 的分頁照舊。
2. **角標**：
   - 分頁列（`TabBar`）：`StatusTab.badge`／`PersonTab.badge` 有值時在頁籤右上畫數字（99 以上寫「99+」）。
   - 面板標題旁、App 格的圖示上：`PanelView.badge`。
   - 只照數字畫，不另外算。
3. **聊天中的輸入框**（`sceneOf(s).input` 有值時）：
   - 輸入框的提示改成「〈input〉給〈參與者的名字〉（Enter 送出）」（例：「傳訊息給周以寧（Enter 送出）」）；排了按鈕時照舊用「再補充一句……」。
   - 送出的方式不變（打字照舊 `runTurn`；引擎自己把它包成那個指令，ADR 0044 §3）。
4. **場景的橫幅**（`SceneBanner`）：遠端場景（`sceneOf(s).remote`）寫「〈label〉中・〈名字〉」（不寫「和」，因為對方不在旁邊）；結束的按鈕照舊在動作列（`end_scene`）。
5. **紀錄上的場景標示**（`StoryEntry` 的 `entry-scene` 標籤）：紀要的人物標籤有 `role: 'remote'` 而且 `sceneMode` 是遠端場景時，標籤寫「〈場景名稱〉・〈名字〉」（例：「手機訊息・周以寧」）。名字從 `personName` 取。
6. **App 裡的按鈕**：
   - 訊息 App 的「傳訊息」是有 `ask` 的按鈕（既有：問一句話）；送出後排進下一輪（`runStaged`）。沒有打字時直接開始那一輪，輸入框不用另外填。
   - 購物的「買」「下單」照舊排進下一輪；灰掉的按鈕顯示理由（沒開、錢不夠……）。
   - 確認卡：大額的「買〈商品〉」是一般的確認請求（M1 的確認卡元件）。
7. **地點動作**：「在這裡購物」（`shop.open`）的 `hint`（「底下有 N 個地方有商品清單」）在滑鼠移上去、長按時顯示（既有的 `hint`）。
8. **圖示**：`GameIcon` 補 `phone`（手機）、`grid`（App 格的預設）；確認 `message`、`cart`、`store` 都有。
9. **e2e**（假 AI、測試模式用魔都迷途的世界）：
   - 新的 `ui/tests/e2e/phone.spec.ts`：
     - 手機分頁是 App 格，有「訊息」「網購」兩個 App；點「訊息」→ 周以寧那一列 →「傳訊息」→ 問的框填「週六晚上一起吃火鍋？」→ 送出 → 這一輪的意圖解析收到那句話（`window.__LIC_E2E__.calls`）、橫幅「手機訊息中・周以寧」、輸入框的提示「傳訊息給周以寧」。
     - 聊天中在輸入框打一句 → 送出 → 意圖解析收到的是「傳訊息給周以寧：〈那句話〉」那一類的行動（看 `calls` 的 user）；紀錄的標籤「手機訊息・周以寧」。
     - 按「結束」→ 橫幅消失。
     - 主動傳訊息：劇本的萃取回傳 `{"commands":[{"type":"npc_message","params":{"from":"roommate_zhou","reason":"問你晚上回不回來吃飯"}}]}` → 手機頁籤與「訊息」App 出現角標 1 → 按「看訊息」→ 角標消失。
   - 新的 `ui/tests/e2e/shop.spec.ts`：
     - 走到 B1 便利店（地圖）→ 購物分頁「這裡的店」→「買」便利店飯糰 → 錢少 ¥8、物品分頁有飯糰。
     - 手機 →「網購」→「下單」→ 有「配送中」；等待超過 24 小時 → 老小區的「待收包裹」（物品分頁）有那樣東西。
     - 商圈：動作列有「在這裡購物」→ 按下（劇本的萃取回傳兩個 `stock_goods`）→ 購物分頁出現兩樣商品、按鈕消失。
   - 既有 e2e 因為多了分頁、B1 的下層地點、狀態區多了聯絡人而失敗的，修期望並回報。
10. 手機版：App 格、聊天中的輸入框與橫幅、購物面板、確認卡的截圖。

## 修正批（2026-12-22，M6 白箱之後；使用者決定照建議）

- 狀態欄最下方的 token 累計在**重新整理頁面**後不再歸零（白箱：換世界那次重新整理後只剩後半局）；離開 → 讀檔照舊不歸零。e2e：`ui/tests/e2e/usage-persist.spec.ts`。
- 白箱的兩個 bug 重現（`wb-m6-bugs.spec.ts` 的 M6-WB-01、02）修好後拿掉 `test.fail`。
