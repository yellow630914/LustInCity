# M8-wiring

> 草稿。

- 交給：lic-feature
- 目標：登錄 `treatment`、`courses`；跑通整合測試（假 AI、魔都迷途的資料）。
- 設計書出處：附錄 C 階段 9；`dev/work/M8-overview.md` §6、§11
- 層：登錄與測試
- 前置：`M8-core`、`M8-support`、`M8-treatment`、`M8-courses`、`M8-stage-data`
- 可以改的路徑：`engine/src/modules/common/index.ts`、`engine/src/worlds/lustincity/modules/index.ts`、`engine/tests/`、`dev/invariants.md`
- 不可以做的事：不改模組與資料，問題寫 bug 報告；既有測試的期望只改「多了模組」造成的差異，逐條寫原因；不 commit。
- 驗收測試：`engine/tests/pending/M8-stage.test.ts`；`npm test`、`npm run typecheck`、`cd ui && npm run build`

## 整合測試

1. 前廳諮詢 → 萃取記兩張卡 → 錢不夠不能同意 → 借錢 → 同意：扣錢、術後恢復、提示詞有新的樣子。
2. 萃取送 `accept_treatment` → 被擋；正文寫了做完而玩家沒說 → 標「未記錄」，錢與清單不變。
3. 許曼青帶主角進會員區 → 沒有訊號、訊息累積 → 要會籍合約 → 簽 → 有卡 → 自己進得去 → 解約 → 卡收回。
4. 有回診的療程：錯過 → 一次後果；補做 → 恢復；停止 → 之後沒有任何提醒。
5. 報名進修班：下週的課在行事曆；上班蓋過一堂 → 缺課；六週後的結果。
6. 沒報名、沒做過療程、不在 B3 時，正文、意圖解析、萃取的提示詞都和登錄之前一字不差。
7. 舊存檔（M7 的存檔）讀得進來；重生成、切換版本、存讀檔後重播一致。
