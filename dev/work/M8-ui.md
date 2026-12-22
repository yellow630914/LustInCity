# M8-ui

> 試寫沒有影響這一張。

- 交給：lic-ui
- 目標：十四個部位的編輯；開局畫面的部位欄；形象圖改用部位；療程面板的 e2e。
- 設計書出處：07 章 §2.7；15 章 §4.2；18 章；ADR 0046、0048；`dev/work/M8-overview.md` §3
- 層：介面
- 前置：`M8-wiring`
- 可以改的路徑：`ui/src/components/dialogs/CharacterDialog.vue`、`ui/src/components/game/StatusPanel.vue`、`ui/src/views/NewGameView.vue`、`ui/src/stores/game.ts`、`ui/src/services/image/`（只動主角的外貌文字）、`ui/tests/e2e/`
- 不可以做的事：不改 `engine/`；不加下拉選單或數值；不做部位的歷史紀錄；不 commit。
- 驗收：`cd ui && npm run build`、`npm run e2e:ui`

## 要做的事

1. **人物框的主角頁**：背景與其他一段，下面「整體」四欄、「部位」十欄。平常只列有內容的；胸部、臀部、性器、後庭收在預設摺疊的「私密」裡（摺疊時不顯示文字，只寫有幾欄）。按「編輯」後十四欄都能改，輸入框的提示用 `BodyPartDef.hint`。和 M7 的人物編輯同一套（`runInstant`）。
2. **開局畫面**：身高、體型、膚色、特徵、背景照舊在外面；其餘十欄放在可以展開的「更多部位」，私密的再收一層。改成送 `parts`，不再組成有標籤的四行。
3. **形象圖與插圖**：主角外貌改用描述加有內容的部位；私密部位不帶。部位更新後，形象圖標成可以重畫（不自動重畫）。
4. 療程由既有的面板元件畫，原則上不用新元件。確認手機版放得下。
5. e2e：打聽 → 卡片 → 同意 → 已接受；改一欄 → 重生成後還在；私密預設收起；本輪變化看得到「外貌更新」。
