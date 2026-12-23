# M8-ui

> 試寫沒有影響這一張。

- 交給：lic-ui
- 目標：十四個部位的編輯；開局畫面的部位欄；形象圖改用部位；開局的勾選項目；療程與課程面板的 e2e。
- 設計書出處：07 章 §2.7；15 章 §4.2；18 章；ADR 0046、0048；`dev/work/M8-overview.md` §3、§7；`dev/work/M8-start.md` §A
- 層：介面
- 前置：`M8-wiring`
- 可以改的路徑：`ui/src/components/dialogs/CharacterDialog.vue`、`ui/src/components/game/StatusPanel.vue`、`ui/src/views/NewGameView.vue`、`ui/src/stores/game.ts`、`ui/src/services/image/`（只動主角的外貌文字）、`ui/tests/e2e/`
- 不可以做的事：不改 `engine/`；不加下拉選單或數值；不做部位的歷史紀錄；不 commit。
- 驗收：`cd ui && npm run build`、`npm run e2e:ui`

## 要做的事

1. **人物框的主角頁**：背景與其他一段，下面「整體」四欄、「部位」十欄。平常只列有內容的；胸部、臀部、性器、後庭收在預設摺疊的「私密」裡（摺疊時不顯示文字，只寫有幾欄）。按「編輯」後十四欄都能改，輸入框的提示用 `BodyPartDef.hint`。和 M7 的人物編輯同一套（`runInstant`）。
2. **開局畫面**：身高、體型、膚色、特徵、背景照舊在外面；其餘十欄放在可以展開的「更多部位」，私密的再收一層。改成送 `parts`，不再組成有標籤的四行。
3. **形象圖與插圖**：主角外貌改用描述加有內容的部位；私密部位不帶。部位更新後，形象圖標成可以重畫（不自動重畫）。
4. **開局的勾選項目**：把世界資料的 `start.options` 畫成勾選框。`needs` 沒勾的不顯示；有 `picks` 的，勾了之後列出可以挑的（名稱、時段、一句說明）。
   - 玩家還沒改過背景時，換成項目的描述；改過就不動。開局地點也跟著換，玩家自己選過的不動。
   - 用 `applyStart` 產生開局。元件裡不寫「學生」「課程」，換一份世界資料照樣能用。
   - 沒有 `options` 的世界，畫面和現在一樣。
5. 療程與課程由既有的面板元件畫，原則上不用新元件。確認手機版放得下。
6. e2e：打聽 → 卡片 → 同意 → 已接受；改一欄 → 重生成後還在；私密預設收起；本輪變化看得到「外貌更新」。勾「學生」選兩門課 → 進遊戲看得到課程面板與行事曆 → 到學校按「上課」→ 到課 1；都不勾時沒有課程面板。

## 補充（總指揮，2026-12-23，依 M8-core 回報）

- 讀外貌一律用 `partsOf(pc)`、`descriptionOf(pc)`、`BODY_PARTS`；改用 `runInstant` 送 `edit_protagonist { description?, parts? }`（空字串＝清空）。
- 形象圖（`ui/src/stores/game.ts` 約 416、451 行）與 `CharacterDialog.vue` 現在只讀 `description`，部位分出去後看不到頭髮、身材，要改。
- 新遊戲第一輪多一次便宜 AI 呼叫（描述分欄）：`actions.spec.ts:19`、`map.spec.ts:57、91` 數呼叫次數會紅。在 `fixtures.ts` 讓測試開局預設已分欄；另留一條專測第一輪分欄。
- `ui/src/stores/game.ts` 的 `newGame`：`newGameFromWorld` 與 `makeSession` 兩處都要用套過 `applyStart` 的世界（模組初始值在建立 session 時讀），否則勾了學生也沒有學籍與課。可挑的清單用 `pickList(world, option)`。
- 「上班也寫正文」的設定同樣管「上課」，設定文字一起提到。
- 面板最後版本：`courses.cards`（分頁 `work`，徽章是可選門數）、`treatment.cards`（分頁 `condition`）；欄位與按鈕見模組的 `present.ts`。
