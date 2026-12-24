---
name: lic-workflow
description: 魔都迷途的開發工作流：每一種工作交給哪個子代理、用哪個模型與思考強度、怎麼派工、一批工作怎麼收尾。開始一批開發、派子代理、或不確定某件事該誰做、用什麼模型時使用。使用者說「工作流」「派工」「分派」「下一步開發」時也使用。
---
# 魔都迷途的開發工作流

主 session 是總指揮（lic-lead，`.claude/agents/lic-lead.md`），自己不寫遊戲程式，只拆工作、派子代理、驗證、提交、回報。開工前讀 `dev/project.md`、`dev/plan.md`、`dev/status.md`。

## 1. 誰做什麼、用什麼模型

模型寫在各代理的 frontmatter（`.claude/agents/lic-*.md`）。**派工時不要用 model 參數蓋掉代理的模型**；只有派 general-purpose（改文件、零碎工作）時指定 `model: "sonnet"`。

| 工作 | 子代理 | 模型 / 思考 | 可以寫的地方 |
|---|---|---|---|
| 拆工作、派工、驗證、提交、回報 | 主 session（lic-lead） | 主 session 的模型 | dev/status.md、dev/plan.md、git |
| 核心框架、模組介面、新掛點、事件與指令格式、ADR、寫工單與驗收測試、測試基礎建設 | lic-architect | opus / xhigh | coreDirs、測試、dev/ |
| 照工單實作題材模組（common）與世界觀模組（worlds/*/modules） | lic-feature | sonnet / high | moduleDirs、dataDirs、測試 |
| 設計書與世界書 → 世界包 JSON | lic-data | sonnet / medium | dataDirs、測試 |
| ui/ 畫面（store 包住引擎、元件只編排） | lic-ui | sonnet / medium | uiDirs、測試 |
| 合併前審查 | lic-reviewer | opus / high | 只寫 dev/reviews/ |
| 冒煙測試 | lic-tester-smoke | haiku / low | 只寫測試與 dev/ |
| 探針（追行為、查接線） | lic-tester-probe | sonnet / medium | 只寫測試與 dev/ |
| 白箱（Playwright 從 UI 操作＋真 AI） | lic-tester-whitebox | opus / high | 只寫測試與 dev/ |
| 邊界（數值、夾值、對抗性 AI 回應） | lic-tester-boundary | opus / high | 只寫測試與 dev/ |
| 改設計書、README、零碎文件 | general-purpose | sonnet | 指定的檔案 |

寫入範圍由 `.claude/lic/hooks/guard.mjs` 依 `.claude/lic/project.json` 強制；被擋住代表該交給別人，不是要繞過。

額度原則：opus 只用在設計（介面、ADR、工單）、審查與白箱邊界；照工單改程式、照說明修 bug 一律交給 sonnet 的實作者。

## 2. 派工的方式

- 用 Agent 工具，`subagent_type` 填代理名（例：`lic-feature`）。互不依賴的工單可以同一則訊息一起派、背景執行；**同時最多 4 個子代理**。
- 兩個代理不同時改同一個檔案。`engine/src/kernel/` 一次只給一張單；`ui/src/stores/game.ts` 一次只給一張單。
- 派工訊息要能獨立成立：工單路徑、要讀的設計書章節、可以改的路徑、不可以做的事、驗收測試、要回報什麼。不要把結論塞給它（審查與測試尤其如此）。
- 子代理**不 commit、不 stash**，只改工作區；交回後由總指揮看 diff、跑它負責的測試，再提交並 push。
- 剛建立的代理定義要等下一個 session 才載入；同一個 session 裡還用不到時，改派 general-purpose，把該代理的 .md 內容（職責、限制、模型）寫進派工訊息，並指定同樣的模型。

## 3. 一批工作的流程

1. **設計**：交給 lic-architect：定介面、寫驗收測試（engine/tests/pending/）、寫工單（dev/work/）、必要時寫 ADR。
2. **實作**：照工單交給 lic-feature / lic-data / lic-ui。每張工單完成後就提交；代理只跑自己工單的測試與 typecheck，回報的紅燈記一句在提交訊息或 status.md（例：「紅 1：tests/xxx，疑似 yyy 造成」，沒有就寫「紅 0」），不擋下一張。
3. **收尾**（一個里程碑做完才跑全套）：
   1. 全套：`cd engine && npm test && npm run typecheck`、`cd ui && npm run build && npm run e2e:ui`
   2. lic-tester-smoke 冒煙
   3. lic-reviewer 審查 → 修正批（交回原實作者）
   4. lic-tester-whitebox、lic-tester-boundary、lic-tester-probe
4. **回報**：更新 dev/status.md，用繁體中文向使用者回報：做完什麼、卡在哪裡、需要他決定什麼（寫清楚前因後果與建議）。

## 4. 升級規則

- 實作者回報「需要改核心」或「設計書有矛盾」→ 交給 lic-architect，不讓實作者自己改。
- 設計書本身的問題由使用者決定；總指揮只整理選項與建議。
- 同一張工單失敗兩次 → lic-architect 重看工單是否寫錯。
- bug 報告交回原本的實作者修。

## 5. 每次都要守的

- 每一步做完就 commit 並 push 到開發分支；不開 PR（除非使用者要求）。
- 硬性原則（CLAUDE.md）：所有角色年滿 18 歲；正文可以替主角做決定，寫了就照記並通知玩家，玩家明說不要的不成立；引擎決定結果、AI 只負責敘事；敘事為核心。
- 已取代的設計（CLAUDE.md 的表）不得再採用。
- API 金鑰只放環境變數或 `*.local.json`，不印出、不提交。
