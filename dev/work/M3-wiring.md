# M3-wiring

- 交給：lic-feature
- 目標：把 M3 的五個題材模組登錄進題材模組表與魔都迷途的模組清單，讓遊戲真的載入它們；跑通附錄 C 階段 3 的整合測試（假 AI、魔都迷途的資料）。
- 設計書出處：附錄 C 階段 3；`dev/architecture.md` §4 第 9 點（登錄）；`dev/work/M3-overview.md` §7、§11
- 層：登錄（`modules/common/index.ts`、`worlds/lustincity/modules/index.ts`）與測試
- 前置：`M3-body`、`M3-economy`、`M3-inventory`、`M3-wardrobe`、`M3-relations`、`M3-life-data` 都已提交。
- 可以改的路徑：
  - `engine/src/modules/common/index.ts`
  - `engine/src/worlds/lustincity/modules/index.ts`
  - `engine/tests/`（把 `engine/tests/pending/M3-life.test.ts` 移到 `engine/tests/M3-life.test.ts`；修正因為載入了真模組而改變的既有測試期望，例：`tests/smoke/main.test.ts`、`tests/age-words.test.ts` 的 prompt 檢查）
- 不可以做的事：
  - 不改模組的程式與世界資料；整合時發現模組或資料的問題，寫成 bug 報告（`dev/project.md` 的格式，放 `dev/bugs/`），附會失敗的測試。
  - 不改 ui（介面的調整在 `M3-life-ui`）。
  - 改既有測試的期望時，只改「多了模組造成的正當差異」（例：狀態欄多了群組、prompt 多了片段）；行為的回歸要回報，不要改期望掩蓋。
- 驗收測試：`engine/tests/pending/M3-life.test.ts` 全部通過；`npm test`、`npm run typecheck` 全綠；`cd ui && npm run build` 通過。
- 完成時回報：改了哪些檔、改了哪些既有測試的期望（逐條寫原因）、`cd ui && npm run e2e:ui` 的結果（失敗的清單給 `M3-life-ui`；跑不了就寫原因）。

## 要做的事

1. `COMMON_MODULES`：

   ```typescript
   import { bodyModule } from './body'
   import { economyModule } from './economy'
   import { inventoryModule } from './inventory'
   import { relationsModule } from './relations'
   import { wardrobeModule } from './wardrobe'

   export const COMMON_MODULES: Record<string, GameModule> = {
     body: bodyModule,
     economy: economyModule,
     inventory: inventoryModule,
     wardrobe: wardrobeModule,
     relations: relationsModule,
   }
   ```

   （匯出的名稱是各模組工單「入口」寫的名稱。）
2. `LUSTINCITY_MODULES`：`[COMMON_MODULES.inventory, COMMON_MODULES.wardrobe, COMMON_MODULES.body, COMMON_MODULES.economy, COMMON_MODULES.relations]`（kernel 會依 `dependencies` 排；照這個順序寫是為了貢獻點的順序穩定）。
3. 跑全部測試；`tests/layers.test.ts` 會檢查五個模組的 import 與字串（題材模組不能出現世界觀名詞）。
4. 整合測試 `engine/tests/M3-life.test.ts`（從 pending 移過來）全部通過。

## 驗收測試

`engine/tests/pending/M3-life.test.ts`（用魔都迷途的世界與 `lustincity.modules`）：

- 魔都迷途載入五個模組；`kernel.dataProblems(world)` 是空的。
- 附錄 C（一）：介面送「換上上班裝」＋輸入「出門去面試」→ 同一輪正文的 prompt 有上班裝的衣物；狀態欄「形象」也是。
- 附錄 C（二）：等到 9/24，行事曆有房租扣款的提醒；等到 9/30，房租逾期（事實、逾期帳單）、壓力上升；帳務面板的「付清」灰掉（錢不夠）。
- 向周以寧借錢 → 債務、關係的籌碼、在場人物檔案的關係行。
- 存讀檔、每個分支都能重播。
