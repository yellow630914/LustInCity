# 魔都迷途 — 引擎與 AI 管線

純 TypeScript 的遊戲引擎：不依賴 Vue，也不使用瀏覽器專屬 API。之後的 `ui/` 會包住它；現在可以用命令列試玩。

## 指令

```bash
npm install
```

```bash
npm test
```

```bash
npm run typecheck
```

```bash
npm run import-worldbook
```

```bash
npm run play -- --fake
```

```bash
npm run play
```

- `import-worldbook`：把 `../source/worldbook_v2_四季國際中心.json` 轉成 `src/worlds/lustincity/data/worldbook.json`，處理包括簡轉繁、地名替換，以及依附錄 B 設定分類與開關。
- `play -- --fake`：不呼叫 AI，只檢查流程。
- `play`：需要 `ANTHROPIC_API_KEY`，或先執行 `ant auth login`。可選的設定檔見 `scripts/play.ts` 開頭的說明；`*.local.json` 不會被提交。

## 結構

| 目錄 | 內容 | 設計書 |
|---|---|---|
| `src/core/` | 遊戲時間、指令、事件、判定摘要、回合紀要；遊戲狀態的資料形狀（含 `modules` 模組狀態）；年齡驗證 | 01、02 §2.2.1、16 §1 |
| `src/kernel/` | 模組系統：`GameModule` 介面、`Kernel`（指令匯流排、驗證、玩家確認、事件 reducer、重播、tick、prompt 片段、萃取提示、狀態欄、查詢） | 01 §3、§5、§6；03 |
| `src/world/` | 世界包（`lic-world`）：世界概述、世界書條目、地點、角色、開局；消毒、疊加、匯出；世界書觸發；SillyTavern 匯入 | 04、附錄 B、D14 |
| `src/prompts/` | 提示詞組（`lic-promptset`）：任務規則（可開關，locked 不可關）、文風、自訂區塊、正規表示式與標籤清理、巨集；prompt 組裝；Context 預算分配器 | 01 §10、14、16 |
| `src/ai/` | Provider 介面；Anthropic（官方 SDK，prompt 快取、服務端 fallback）、OpenAI 相容（fetch + SSE）、假服務；模型來源與任務路由 | 01 §11 |
| `src/pipeline/` | 一輪的流程：意圖解析 → 判定 → 檢索 → 敘事 → 萃取 → 記帳；`Session` | 01 §4 |
| `src/modules/core/` | 核心模組（任何世界觀都載入）：時間、空間、人物、事實 | 01、02、04 |
| `src/modules/common/` | 題材模組（現代都市生活，同題材的世界可沿用）：身體、經濟、衣櫃、關係…（陸續實作） | 05–13 |
| `src/worlds/lustincity/` | 世界觀專屬：`index.ts` 的 `WorldDefinition`、`data/`（`base.json` 預設世界、`worldbook.json` 匯入的世界書）、`modules/`（四季國際中心、塞壬…） | 04、附錄 B |

分層與「換一套世界觀」的做法見 `../dev/architecture.md`；`tests/layers.test.ts` 會擋住違反分層的 import。

## 一輪的流程

```
玩家輸入
  → intent      AI：輸入 + 可用指令清單 → JSON 指令
  → resolve     引擎：kernel 的指令匯流排（各模組註冊的 move / wait…）→ 驗證 → 玩家確認 → 事件與事實；時間有前進就跑 tick
  → narration   AI：判定摘要 + 狀態 + 記憶 + 最近正文 → 正文（串流），套用清理規則
  → extraction  AI：正文 → narrativeLine、人物、事實、NPC 筆記、新角色（年齡驗證）＋模組開放的 L2/L3 指令
  → bookkeeping 引擎：寫入事件，萃取指令走同一條匯流排，組裝 ≤ 120 字的回合紀要
```

任何一步拋出錯誤時，狀態都會還原到這一輪開始之前；只有萃取失敗例外，這時保留正文，紀要只放引擎事實。

## 自訂

### 提示詞組

`loadPromptSet(json)` 會把玩家的設定疊在預設值上。

- 每個任務（intent / narration / extraction）都有前言、規則清單和輸出格式。
- 規則可以開關、改寫或新增。標記為 `locked` 的規則（判定不可改變、只輸出正文、成年角色……）一律還原為預設內容。
- 文風條目可以同時開多條，並指定套用到哪些任務。
- 自訂區塊可放在三個位置：`system_end`、`user_start`、`user_end`。
- `vars` 定義巨集，以 `{{名稱}}` 帶入。內建巨集有 `{{player}} {{user}} {{city}} {{world}} {{language}} {{perspective}}`。

### 世界包

`loadWorld([...])` 依序疊加世界包。

- `base` 包提供世界概述、開局與 meta；`addon` 包只增加或覆蓋條目、地點與角色。
- 世界書條目分為四類：directive、setting、knowledge、rule。每條可以設為常駐或關鍵字觸發，也可以指定送到哪些任務。
- 角色必須有年齡，未滿 18 歲的角色在讀入時就被略過。

### 模型

`AiConfig` 由兩部分組成：模型來源清單，以及三個任務的路由（來源、模型、輸出上限、effort）。

- 預設模型是 `claude-opus-5-5`。intent 與 extraction 用 low effort，narration 用 medium effort。
- 匯出設定時會去掉金鑰。

### prompt 預覽

`intentPrompt` / `narrationPrompt` / `extractionPrompt` 只組裝 prompt，不呼叫 AI。`runTurn` 的結果也附有這一輪實際送出的 prompt。

## 尚未實作

進度與里程碑見 `../dev/plan.md` 與 `../dev/status.md`。
