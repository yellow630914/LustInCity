# M8-ui

> 草稿。

- 交給：lic-ui
- 目標：主角外貌與背景的編輯；形象圖帶上做過的改變；新面板的 e2e。
- 設計書出處：07 章 §2.7；15 章 §4.2；18 章；ADR 0046、0048；`dev/work/M8-overview.md` §1.3
- 層：介面
- 前置：`M8-wiring`
- 可以改的路徑：`ui/src/components/dialogs/CharacterDialog.vue`、`ui/src/components/game/StatusPanel.vue`、`ui/src/stores/game.ts`、`ui/src/services/image/`（只動主角的外貌文字）、`ui/tests/e2e/`
- 不可以做的事：不改 `engine/`；不做逐部位的欄位；不 commit。
- 驗收：`cd ui && npm run build`、`npm run e2e:ui`

## 要做的事

1. 人物框的主角頁：平常顯示外貌與背景，按「編輯」後可以整段改（和 M7 的人物編輯同一套，`runInstant`）。
2. 形象圖與插圖的主角外貌：描述後面接上「做過的改變」裡看得出來的（查詢 `treatment.visible`）。
3. 療程的卡片、做過的改變、課程由既有的面板元件畫，原則上不用新元件。確認手機版放得下、灰掉的理由看得到。
4. e2e：諮詢 → 同意 → 清單；報名 → 上課；改外貌後重生成仍在；沒有訊號時手機按鈕的理由。
