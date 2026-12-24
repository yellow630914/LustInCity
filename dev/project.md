# 魔都迷途的工作規則（所有 lic- 子代理開工前先讀）

路徑設定在 `.claude/lic/project.json`：specRoot、workDir、coreDirs、moduleDirs、dataDirs、uiDirs、testDirs、testFilePatterns。
派工與模型分派見 `.claude/skills/lic-workflow/SKILL.md`；架構見 `dev/architecture.md`；計畫見 `dev/plan.md`。

## 硬性原則（CLAUDE.md，優先於本檔與所有工單）

- 所有角色年滿 18 歲，由驗證器以結構方式把關；prompt 只用正面的年齡描述，不寫反面字眼（16 章 §1.2、D19）。
- 除了年齡，我們自己不做內容審查；玩家匯入的世界書、提示詞照原樣收、照原樣用。
- 主角的越線、改造等重大變更必須經過玩家確認的指令；系統可以施壓，不能替玩家決定。
- 簽約例外：玩家的話說了要簽、要租或付押金就直接簽，明顯通知玩家，並可「回到這一輪之前」退回；玩家猶豫時仍先問，萃取不得替主角簽約（ADR 0065）。
- 引擎決定結果，AI 只負責敘事。
- 敘事為核心（P9）：資料結構只保留介面與規則引擎直接用得到的欄位，其餘交給 AI 描述；介面不得反客為主。
- CLAUDE.md「已取代的設計」表裡的舊設計不得再採用。

## 這個環境

- 雲端容器，閒置會回收：子代理、守門 hook、工作檔都在 repo 裡並提交。**做完的東西一定要 commit 並 push**；提交由總指揮（主 session）統一做，子代理不 commit、不 stash。
- 程式分兩塊：`engine/`（純 TypeScript，不 import Vue 或瀏覽器專屬 API，自帶 vitest）與 `ui/`（Vue 3 + Pinia + Vite，store 包住引擎）。
- ElondiaRPG（`/home/user/yellow630914/elondiarpg`）與 CyberpunkPink（`/home/user/yellow630914/cyberpunkpink`，看 `origin/claude/*` 分支）唯讀，只當參考。不在就用 `git clone` 取回。
- API 金鑰只放環境變數或 `*.local.json`，不印出、不提交。
- 回報對使用者一律繁體中文；commit 訊息也是。

## 設計書

- 設計書在 `魔都迷途_設計書/`（specRoot）。只讀工單需要的那幾節，不要整本讀。
- 設計書與程式不一致時，以設計書為準並回報；設計書本身有矛盾時停下來回報，不自己裁決。
- 用語以 `00_總覽.md` 的術語表為準。城市名一律「滬海市」，不寫真實地名。

## 分層（dev/architecture.md §2）

core → infra（ai、prompts、world）→ kernel → pipeline → modules（core / common）→ worlds

- core、infra、kernel、pipeline、modules/core 屬於 coreDirs，只有 lic-architect 能改。
- 題材模組寫在 `engine/src/modules/common/<模組>/`，世界觀模組寫在 `engine/src/worlds/<世界>/modules/<模組>/`。
- **模組之間不直接 import**，只透過 kernel 的查詢、事件與 tick。`engine/tests/layers.test.ts` 會擋住違規。
- 規則寫在引擎（模組），不寫在 ui 元件。

## 怎麼跑

- engine（在 `engine/`）：`npm test`（全部）、`npm run typecheck`、`npx vitest run tests/layers.test.ts`（分層）、`npx vitest run tests/smoke`（冒煙）、`npm run play -- --fake`（命令列試玩，不呼叫 AI）。
- 驗收測試：工單的測試先放 `engine/tests/pending/`（主套件不跑），做完由總指揮搬到 `engine/tests/`。單跑一張：`npx vitest run tests/pending/<工單>.test.ts`。
- ui（在 `ui/`）：`npm run build`（含 vue-tsc）、`npm run dev`、`npm run e2e:ui`（畫面流程）、`npm run e2e:ai`（真 AI 白箱）。截圖用 Playwright（瀏覽器已預裝）。

## 測試準則

- 每張工單：做的代理跑自己工單的測試、分層檢查與 typecheck（ui 跑 build）。回報的紅燈記一句在提交訊息或 `dev/status.md`（例：「紅 1：tests/xxx，疑似 yyy」；沒有就「紅 0」），不擋下一張。
- 全套集中在每個里程碑收尾：全套 → 冒煙 → 審查 → 修正批 → 白箱、邊界、探針。
- engine 的測試（冒煙、探針、邊界、工單驗收）不打真的 AI，一律用 `engine/src/ai/fake.ts`。
- 白箱例外：用 Playwright 從 UI 端實際操作並接真的 AI（`cd ui && npm run e2e:ai`），見 `dev/test-harness.md` §4。金鑰只從環境變數讀，不讀出、不印出、不寫檔。
- ui 的畫面流程：`cd ui && npm run e2e:ui`（不需要 AI，桌機＋手機）。

## 工作檔案（都在 dev/，要提交）

| 東西 | 位置 | 誰寫 |
|---|---|---|
| 計畫 | dev/plan.md | lic-lead（里程碑開工前由 lic-architect 細化） |
| 進度 | dev/status.md | lic-lead |
| 架構 | dev/architecture.md | lic-architect |
| 工單 | dev/work/<里程碑>-<題目>.md | lic-architect |
| 架構決定 | dev/adr/NNNN-<題目>.md | lic-architect |
| 不變式 | dev/invariants.md | lic-architect 維護，測試層引用 |
| 測試基礎建設 | dev/test-harness.md | lic-architect |
| bug 報告 | dev/bugs/<日期>-<id>.md | 測試層 |
| 審查報告 | dev/reviews/<日期>-<批次>.md | lic-reviewer |
| 探針紀錄 | dev/probes/<模組>-<日期>.md | lic-tester-probe |

## 工單格式

```
# <里程碑>-<題目>
- 交給：lic-feature / lic-data / lic-ui
- 目標：一句話
- 設計書出處：<章> §X、<章> §Y
- 層：題材模組 / 世界觀模組 / 介面
- 可以改的路徑：
- 可以用的介面：kernel 的型別與查詢（附檔案路徑）
- 不可以做的事：
- 驗收測試：已經寫好的測試路徑；必須全部通過
- 完成時回報：改了哪些檔、測試結果、遇到的設計書問題
```

## bug 報告格式

```
# <id>：一句話描述
- 發現者：lic-tester-xxx
- 嚴重度：阻斷 / 錯誤 / 小問題
- 設計書出處：<章> §X（期望的行為）
- 實際行為：
- 重現：會失敗的測試路徑（假的 AI 回應寫在測試裡）
- 可能的位置：檔案與函式（只寫推測，不改）
```

## 回報

用繁體中文。先講結論（過或不過、做完或卡住），再列細節。
