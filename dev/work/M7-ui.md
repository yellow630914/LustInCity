# M7-ui

> 草稿（2026-12-22 依使用者的決定改寫：手動修改不退回）。

- 交給：lic-ui
- 目標：立刻生效的面板按鈕；秘密與風評面板、人物框「他知道的事」的畫面檢查；籌碼改成文字後的畫面；e2e 與手機版。
- 設計書出處：`dev/adr/0046-…md` §1、§2；`dev/work/M7-social.md` §6；`ui/README.md`
- 層：介面（`ui/`）
- 前置：`M7-wiring` 提交。
- 可以改的路徑：`ui/src/**`、`ui/tests/**`、`ui/README.md`
- 可以用的介面：`PanelButtonView.instant`、`ask.value`、`runInstant`、`ChangeLine.manual`、既有的 `PanelSections`、`CharacterDialog`、`StatusPanel`。
- 不可以做的事：
  - 不改 `engine/`。
  - 不為 `social` 寫專用元件；不在元件裡寫「秘密」「風評」這類字（都從引擎的面板來）。
- 驗收：`npm run build` 通過；`npm run e2e:ui` 全綠（含新的 `social.spec.ts`）；手機版截圖。
- 完成時回報：改了哪些檔、e2e 結果、截圖路徑、需要引擎改的事。

## 要做的事

1. **store**（`stores/game.ts`）：新的 `instant(button, askValue?)`，照 `undo` 的寫法：進行中時不執行；呼叫 `runInstant`；成功 → 更新畫面、自動存檔；失敗 → 回傳理由。`ask` 的值照 `stage` 填進參數。
2. **`PanelSections.vue`**：按鈕的 `instant` 是 true 時走 `instant`，不加小標籤；失敗時理由寫在那一列（既有的 `refused`）。滑鼠移上去的說明：有 `hint` 用 `hint`，沒有時「立刻生效，重生成也不會退回」。
   - 「本輪狀態變化」裡 `ChangeLine.manual` 的那一行標「你改的」，沒有撤銷按鈕。
   - 「回到這輪之前」的說明加一句：「退回的是故事；你手動改過的資料會留著。」
3. **填值的輸入框**：改寫一句話比填數字長，`ask` 是文字時手機版要佔整列；`ask.value` 有值時先填進輸入框（改寫不用整句重打）。
4. **長清單**：一條秘密、八個人知道時，手機版不能橫向捲動。
5. **舊測試**：`life.spec.ts`、`life-ai.spec.ts` 的「籌碼」改成新的文字（`M7-support`）。
6. **e2e**（新的 `ui/tests/e2e/social.spec.ts`，假 AI）：
   - 玩一輪、萃取記一條秘密 → 人際分頁看得到、寫著誰知道。
   - 人物框 → 改成「知道」→ 立刻變、輪次沒有增加、沒有小標籤 → 重新整理後還在。
   - 改完之後重生成 → 還是改過的值，「本輪狀態變化」有「你改的」→ 切回上一版 → 也是改過的值 → 回到這輪之前 → 也還在。
   - 「記一條秘密」→ 出現在清單 → 送出下一輪 → 檢視提示詞看得到那一條。
   - 生成中按鈕不能用。
