# M9-ui-phone

> 已決定（使用者 2026-12-23）；樣子以樣稿第二版定稿為準。

- 交給：lic-ui
- 目標：畫出整支手機：外殼、桌面、通知、對話、聯絡人；側欄變短；既有的介面測試跟著改。
- 設計書出處：`dev/work/M9-overview.md` §2、§13；樣稿 `dev/mockups/M9/`
- 層：ui
- 前置：樣稿定稿；`M9-core-device`（**完成**，介面見 §0）。`M9-phone` 還沒好也能開工：載入測試模組 `mailboxFixture`（e2e 的 `fixtures: 'all'`，或開發時同樣的開關）就有一支會動的裝置
- 落地順序：和 `M9-phone` **一起提交**。只有 `M9-phone` 上了的話，側欄會少掉人際、合約、經濟、行事曆、工作、課程；只有這張上了的話，畫面和現在一樣（沒有任何裝置）
- 可以改的路徑：`ui/src/**`、`ui/tests/e2e/**`、`ui/README.md`
- 不可以做的事：元件裡不寫任何 App、平台、分頁的 id 與名稱；不為特定模組寫元件；規則（能不能按、角標幾個）都用引擎給的；不改 `engine/`；不 commit。
- 驗收：`npm run build`、`npm run e2e:ui` 全過；新的 `phone-shell.spec.ts`

## 0. 引擎給的東西（最終版）

型別在 `engine/src/kernel/device.ts`（`AppView`、`AppBlock`、`AppButton`、`AppAt`、`ChatLine`…），入口在 `engine/src/pipeline/device.ts`；全部只讀，每次算新的物件，跟 `game.view` 一樣在一輪、版本切換、讀檔之後重新取。

| 函式 | 給什麼 | 介面怎麼用 |
|---|---|---|
| `deviceViews(s)` | 每支裝置：`tab`（名稱、圖示）、`apps`、`notices`、總角標 `badge`、不在手上的理由 `off`。沒有裝置時是空陣列 | 桌面、通知、側欄的手機卡。空陣列＝什麼都不畫，側欄照舊 |
| `DeviceApp` | `id`、`title`、`icon` 或 `glyph`（一個字代替圖示）、`accent`（#rrggbb）、`order`、`group`（分組標題；`'dock'`＝底列；省略＝不分組）、`badge`、`off`（灰掉的理由）、`open` | 已經依 `order` 排好；同一組照出現的順序 |
| `open: { panel, key? }` | 打開 → `appView(s, panel, { key })` | 沒有自己畫面的面板也走這條：會拿到一塊 `sections`（用現有的 `PanelSections` 畫那個面板），所以**只有這一條路** |
| `open: { tab }` | 打開 → `deviceTab(s, tab)`：`{ tab, groups, panels, person, badge }`，和側欄的一頁同一個型別（`StatusTab`） | `AppTab.vue`。群組點開的面板就在同一頁時，引擎已經不列那個群組 |
| `appView(s, panel, at)` | `AppView` 或 `null` | 介面記著 `at`，**照回傳的 `at` 更新**（引擎會修正，例：那個人被移除了 → 回列表）。`null`＝回桌面 |
| `contactView(s, id)` | 名字 `name`、一行簡介 `text`、`panels`、`buttons`（`{ label, icon, app, to, disabled }`） | `ContactPage.vue`；按鈕點了開那個 App 的那一頁。`null`（主角、移除過的人）＝不能點 |
| `whereIs(s, id)` | 某個面板、分頁或群組的 id → `{ device, app }`；不在裝置裡是 `null` | `ui.openPanel(id)` 的第一步 |
| `notices` 的一則 | `id`（同一件事不變）、`app`（桌面 App 的 id）、`title`、`text`、`at`、`to` | 點了開 `app`，再換到 `to`。橫幅：介面記住看過的 `id`，一輪結束後新的才跳；讀檔、切版本、倒回後把現在的全部記成看過 |
| `chatLines(文字, 名字們, true)` | `{ who: 'them' \| 'note', text }[]` | 串流時切氣泡；第三個參數 `true`：最後一行還看不出是誰說的先不列。名字用 `moduleCtx(s).query('core.people.names', id)`；結束後改用 `appView` 給的 `rounds` |
| `PanelRow.person` | 這一列是哪個人 | 有這個欄位的列可以點：在裝置裡開 `ContactPage`，在對話框裡開現有的人物對話框 |

`AppButton` 的 `run`：`turn` 立刻跑一輪；`stage` 排進下一輪；`say` 把 `text` 放進輸入框；`go` 換到 `to`；`app`、`quiet` 之後的批次才有。`disabled` 是引擎試算過的理由（灰掉、點了顯示）；`ask` 和現在面板按鈕的一樣（按下先問一句）。

立刻跑一輪：

```typescript
runStaged(s, '', [...已經排好的, { label, command: { type: button.command, params: { ...button.params, [button.param]: 輸入的字 } } }], cb)
```

工具列（`game.toolbarPanels`）已經不含放進裝置的面板；`statusTabs` 已經不含放進去的分頁；`personTabs`（人物對話框的頁籤）完全沒變，照舊叫「人際」「手機」。

## 1. 元件

| 元件 | 做什麼 |
|---|---|
| `DeviceShell.vue` | 外框、狀態列（遊戲時間）、固定在底部的「‹ 返回」與桌面（§1.1）、開關動畫。桌機開在側欄的位置（蓋住側欄，正文與輸入框留著）；900px 以下全螢幕。有好幾支裝置時各一支 |
| `DeviceHome.vue` | 照 `group` 分組的圖示、底列、時間日期、角標；灰掉的圖示點了顯示理由 |
| `DeviceNotices.vue` | 橫幅（最多疊兩則，幾秒後收起，點了直達）與下拉的通知清單；一輪結束後新出現的才跳，讀檔、切版本、倒回不跳 |
| `AppView.vue` 與 `blocks/` | 畫 `AppView`：這一批要 `chat`、`rows`、`text`、`sections`；其餘留給社群那批 |
| `AppTab.vue` | 畫一整頁變成的 App：群組與 `PanelSections`（沿用現有元件與 `data-testid`）。節超過三個時，前兩節展開，其他的收成一列、點進去看那一節（照樣稿「銀行」的樣子；對每個面板都一樣，不看是誰） |
| `ContactPage.vue` | 頭像、名字、簡介、面板、按鈕；「完整資料」打開現有的人物對話框 |
| `DeviceCard.vue` | 側欄的手機卡：總角標、最新兩則通知；工具列也放一個手機按鈕（手機版主要靠它） |

### 1.1 返回

使用者看樣稿時指出 App 沒有返回鍵，樣稿已補（`dev/mockups/M9/phone.js` 的 `goBack`）。引擎不用改。

- **看得到的兩個**：每個 App 的每一頁，左上角都有「‹」（App 的第一頁也有，按了回桌面）；手機底部另有固定的「‹ 返回」，捲到哪裡都在（在桌面上按它是收起手機）。
- **只有一個動作** `back()`，兩個按鈕、鍵盤 Esc、瀏覽器與手機系統的返回全部走它。一次只退一層，照這個順序：
  1. 有彈出的東西（問句框、確認、下拉的通知、版本選單）→ 關掉它。
  2. 介面自己疊的一層（`ContactPage`、`AppTab` 收起來的節）→ 退掉它，回到打開它的那一頁，捲動的位置留著。
  3. `AppView.back` 有值 → 換到那一頁。
  4. 回桌面。
  5. 已經在桌面 → 收起手機。
- **瀏覽器的返回不會離開遊戲頁**：手機打開時 `history.pushState` 放一筆，`popstate` 時呼叫 `back()`，手機還開著就再放一筆；用按鈕收起手機時把那一筆退掉，不留多餘的紀錄。手機收起之後，瀏覽器的返回照原本的行為。
- Esc：輸入法正在選字（`isComposing`）時不算。手機開著、上面又開了對話框時，先關對話框（現有的行為），不動手機。
- 返回不送任何指令：對話裡打到一半的字留著，再進來還在；一輪正在跑時照樣能退，那一輪繼續。

- `ui.openPanel(id)`：先問 `whereIs`，在裝置裡就打開裝置到那個 App，否則照舊開對話框。所有原本打開面板的地方改走它（群組標題、工具列、聊天裡的連結）。
- `StatusPanel.vue`：頁籤照新的 `statusTabs`；沒有放進裝置的頁照舊。`AppGrid.vue` 留給 `layout: 'apps'`。
- 開著手機時照樣能打字送出；手機開關與停在哪個 App 記在介面，不存檔。

## 2. 對話

- 送出：自己的氣泡先出現（`game` 的進行中輸入）→「正在輸入」→ 用 `chatLines` 把串流的文字切成氣泡 → 結束後換成引擎給的。停止、失敗時自己的那句回到輸入框，顯示現有的錯誤列。
- 打開有未讀的對話就送 `open`（一輪正在跑時顯示「等這一輪結束」）。輸入框裡打到一半的字不會被送出。
- 有排好的指令時一起送（和主輸入框相同）。對話裡的重生成、切版本：長按或點那一輪旁的小按鈕，接現有功能。
- 收起手機不會結束「手機訊息」；結束照舊用動作列的按鈕，對話頁右上角也放一個「結束」。

## 3. 底部一條「已排 N 件・送出」

手機裡按了排進下一輪的按鈕時出現；點開看是哪些、可以拿掉（沿用 `StagedCommands`）；「送出」和主輸入框的送出相同。

## 4. 既有的介面測試

- `fixtures.ts` 加 `openPanel(page, id)`、`closePanel(page)`：先找側欄，再找手機；手機版與桌機都能用。把各檔自己寫的 `goTab`、`openGroupPanel`、`openPanel`、`statusTabClick` 換成它。
- 不受影響、不要動：`actions`、`panels`、`scene-mode`、`scene`、`edit`（人物對話框的「人際」照舊）、`people`、`entities`、`map`、`swipe`、`saves`、`chapter`、`whitebox-m1`、`whitebox-m2`、`wb-m4-bugs`、`wb-m6-rerun-bugs`、`stage-ai`、`edit-ai`。測試模組的面板（`fixtures: true`）沒有分頁設定，「其他」頁照舊在。
- 真的要改的（不用真 AI）。只改怎麼打開；要看的內容不同時照下表，其餘**不改要看的內容**：

| 檔案 | 現在怎麼開 | 改成 |
|---|---|---|
| `calendar`（4 條） | `statusTab(page, '其他')`（31、94 行）看群組的一項一項 | 行事曆搬進手機、畫面換成面板（一天一節）。`items`、`group` 兩個選擇器改指手機裡「行事曆」那一頁的 `panel-section`、`panel-row`：每天的日期在節的標題（「今天 …」），時間在 `label`、事情在 `text`、地點在 `sub`。第一項「今天 2025 年 9 月 1 日」改看手機桌面的日期。撤銷、提醒、變化行的檢查照舊。94 行那條「手機版也看得到」改成手機版打開手機 → 行事曆 |
| `life`（2 條） | `goTab(page, '經濟'／'人際')`（68、86、166、206 行）、`openGroupPanel(page, 'economy', '帳務')`（168–207 行） | 52–55 行的頁籤清單改成「角色狀態、衣著、物品、經歷」，加一條：手機桌面有通訊錄、合約、銀行、行事曆。68–72 行「第一頁看不到經濟群組」改成看得到（錢那一行留在角色狀態）。86 行「人際」改成手機的通訊錄。`openGroupPanel('economy')` 改 `openPanel(page, 'economy.finance')`，標題「帳務」在手機裡叫「銀行」 |
| `m8`（6 條） | 自己的 `openPanel(page, id)`、`hasPanel`：逐個頁籤找入口 | 換成共用的；`courses.cards` 在手機「課程」，`treatment.cards` 照舊在側欄。211 行 `statusTab('其他')` 看行事曆 → 手機的行事曆 |
| `phone`（2 條） | `statusTab('手機')`、`app-icon` 兩個、訊息的節與「傳訊息」的問句框、手機頁籤的角標 | **整檔照新的樣子重寫**：桌面圖示、對話頁打字送出（不再先排進下一輪）、「看訊息」由打開對話觸發。要保留的檢查：意圖解析的請求裡有那句話、場景橫幅「手機訊息中・周以寧」、輸入框的提示字、故事裡的「手機訊息・周以寧」、結束後橫幅消失、角標出現與消失 |
| `shop`（3 條） | `statusTab('經濟')` 讀數字（31 行）、`statusTab('手機')` 點網購（73 行） | `economyText` 改讀側欄角色狀態頁的經濟群組；網購改從手機桌面打開。「購物」「物品」兩頁照舊 |
| `work`（4 條） | `openGroup(page, '合約', 'contract')`、`openGroup(page, '工作', 'organization.jobs')`、頁籤裡有「工作」 | `openPanel(page, 'contract.list')`、`openPanel(page, 'organization.jobs')`；「頁籤有工作」改成手機桌面有「工作」。簽字之後 `closeDlg` 改 `closePanel`，待送的一項在手機底部與主輸入框都看得到 |
| `wb-m5-bugs`（2 條） | `openPanel(page, '合約', 'contract')`、`openPanel(page, '經濟', 'economy')` | 共用的 `openPanel(page, id)`；61–69 行的 `dlg(page)` 改成 `openPanel` 回傳的容器 |
| `wb-m6-bugs`（6 條） | 94–104 行：手機頁籤 → 訊息 → 傳訊息的問句框 | 改走對話頁送出。55、143 行「這裡的店」照舊 |

  共用的 `openPanel(page, id)` 回傳裝著那個面板的容器（對話框或手機畫面），檢查寫在它上面，之後面板搬家就不用再改。`statusTab(page, …)`（`fixtures.ts:246`）留給沒有搬走的頁。
- 真 AI 的腳本：`change-ai`（231、590、644、655 行）、`life-ai`（290–295 的共用函式、356–742 行的「經濟」「人際」）、`phone-ai`（364–386）、`phone-ai-rerun`（362–384、656）、`work-ai`（371–396 的共用函式；其餘都經過它）。換成共用的函式，用假 AI 乾跑到打開面板那一步，不花真 AI。

## 5. 新的測試（桌機與手機版各一次）

1. 桌面的圖示、分組、角標和引擎給的相同；打開六個搬進來的 App，內容和按鈕看得到。
2. 傳訊息：自己的氣泡、正在輸入、對方兩個氣泡、左邊的故事也有；重生成後氣泡換掉；倒回後消失；存讀檔後還在。
3. 通知：收到訊息跳橫幅、點了到那個對話、看過就沒了；讀檔不跳。
4. 付清帳單：排進下一輪、手機底部顯示、送出後銀行更新。
5. 側欄點「錢」打開銀行；點人名打開人物；手機開著時正文可以捲、可以打字。
6. 一輪正在跑時不能送、可以看；按停止。
7. 不載入手機的世界（測試用的小世界）：側欄和現在一樣。
8. 返回：逐一打開桌面上的每個 App，每一頁都有「‹」與底部的「‹ 返回」；對話 → 訊息列表 → 桌面、銀行收起來的一節 → 銀行 → 桌面、合約確認框 → 合約 → 桌面，一次退一層。同樣三條路改用 `page.goBack()` 與 Esc 各走一次，結果相同，而且網址與遊戲畫面都還在（先連按到收起手機為止）。打到一半的字退出去再進來還在。
