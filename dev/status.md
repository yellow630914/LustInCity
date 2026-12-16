# 進度

> 總指揮每次開工先讀這份、`dev/plan.md` 與 `dev/project.md`。

## 目前：M0 完成，下一步 M1

### M0（2026-12-16）

- 工作流：`.claude/agents/lic-*.md`（10 個子代理）、`.claude/skills/lic-workflow`（模型與子代理的分派）、`lic-smoke`、`lic-probe`、`lic-whitebox`、`lic-boundary`、`lic-review`；寫入守門 `.claude/lic/hooks/guard.mjs`。
- 架構：kernel 模組系統、核心模組（時間、空間、人物、事實）、WorldDefinition、分層檢查、冒煙測試。見 `dev/architecture.md`、`dev/adr/0001`。
- ui：新遊戲、世界書、提示詞改為獨立畫面＋頂部頁籤；狀態欄畫出模組的 status 群組。
- 測試：engine 45 個全過、typecheck 過；ui build 過。紅 0。
- 備註：M0 是在建立子代理的同一個 session 做的（新的代理定義要下一個 session 才載入），核心框架由主 session 直接寫，ui 頁籤派給 general-purpose（sonnet）。從 M1 起照 lic-workflow 派工。

### M1 第一批（建議）

1. lic-architect：M1-confirm、M1-changes、M1-swipe 的介面與工單（三張都碰 `TurnResult` 與 ui 的 game store，依序做）。
2. lic-architect：M1-calendar、M1-rng（核心模組與 kernel，可與上一項分開派）。
3. 上面的工單出來後，ui 的部分交給 lic-ui。

## 待使用者決定

- `dev/architecture.md` §3 的系統歸屬（哪些算題材模組、哪些算世界觀專屬）是建議版，使用者確認或調整後定稿。
- 親密場景（17 章）排在 M10；若要提早，可以在 M3 之後插入（依賴 body、relations）。
