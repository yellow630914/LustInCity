# M8-core

> 草稿，等決定後補細節。

- 交給：lic-architect
- 目標：玩家可以直接改主角的外貌與背景描述；寫好 `treatment`、`courses`、`support` 的驗收測試（放 `engine/tests/pending/`）。
- 設計書出處：01 章 §4.5；07 章 §2.7；15 章 §4.2；`dev/adr/0046-玩家直接改資料（立刻生效、不退回、移除人物）.md`；`dev/adr/0048-療程由AI提案玩家同意（不做部位檔案與塞壬模組）.md` §1
- 層：核心
- 前置：D2
- 可以改的路徑：`engine/src/modules/core/people/`、`engine/src/pipeline/corrections.ts`、`engine/tests/`、`dev/architecture.md`、`dev/invariants.md`
- 不可以做的事：不讓意圖解析與萃取改主角的描述；不開放直接改錢、物品、合約、地點、時間（M7 已定）。
- 驗收測試：`engine/tests/M8-core.test.ts`

## 要做的事

1. `edit_protagonist { description?, aliases? }`：來源只有 `ui`、`instant`。事件 `protagonist_edited` 寫改完的整段文字，標 `manual`，每個分支都有。`edit_person` 對主角照舊拒絕。
   - 名字、年齡、代稱先不開放：名字牽動紀要與合約的當事人，年齡要經過 `core/validate.ts`。有需要再加。
   - 空的描述可以；長度只有安全網。
2. 「玩家更正過的資料」（ADR 0046 §5）：主角描述改過之後的一輪，寫一行「主角的外貌與背景改過了，以現在的描述為準」。不逐句比對。
3. 三張工單的驗收測試，寫完確認目前是失敗的。
4. `dev/architecture.md`：模組表加 `treatment`、`courses`；資料表加 `contract.desks`、`contract.templates[].grants`、`phone.noSignal`。
