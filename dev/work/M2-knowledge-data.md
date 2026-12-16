# M2-knowledge-data

- 交給：lic-data
- 目標：魔都迷途世界書的知識類條目標好「只給敘事」的那幾條，並確認每一條都切得成合適的知識片段、關鍵字觸發得到。
- 設計書出處：02 章 §2.5（知識片段的用途表：28 塞壬在主角發現前標記為 narrator 專用；「知識與主角認知分開」）；附錄 B §1（條目 27、28）、§4 第 2 點
- 層：世界包資料
- 前置：`M2-knowledge`（`LoreEntry.audience`、`chunkLore`、`knowledgeChunks`）
- 可以改的路徑：
  - `engine/src/worlds/lustincity/data/worldbook.json`
  - `engine/scripts/import-worldbook.ts`（重新匯入時要保留 `audience`；如果腳本會覆寫這個欄位才需要改）
- 可以用的介面：`engine/src/world/knowledge.ts` 的 `chunkLore(entry)`、`CHUNK_MAX`；`engine/src/world/types.ts` 的 `LoreEntry`
- 不可以做的事：
  - 不改引擎程式（`engine/src` 除了 `worlds/lustincity/data`）。
  - 不改條目內容的文字（切不好就回報，交給 lic-architect 調切法）。
  - 不加真實地名（CLAUDE.md 撰寫規範）。
- 驗收測試：`engine/tests/pending/M2-knowledge-data.test.ts` 全部通過；`cd engine && npx vitest run tests/world.test.ts` 不變紅。
- 完成時回報：改了哪些條目、每一條知識條目切成幾段（最長、最短字數）、觸發關鍵字有沒有明顯漏掉的（只列建議，不要自己加）。

## 要做的事

1. `st28`（塞壬生命美學中心）加 `"audience": "narrator"`。
2. 其他條目維持 all（省略 `audience`）。`st27`（四季國際中心）是樓層氛圍，主角知道（02 §2.5 的表）。
3. 用 `chunkLore` 把每一條會被觸發的條目（enabled、非 constant）切一次，列出片段數與長度，寫在回報裡。發現切出來很怪的（例：一段只有一行標題、一整段是表格的一半），回報給 lic-architect，不要改內容。
4. `scripts/import-worldbook.ts` 如果會從原始世界書重建 `worldbook.json`：讓它對條目 28 寫上 `audience: 'narrator'`（照附錄 B 的對照），否則下次匯入會不見。

## 驗收測試

`engine/tests/pending/M2-knowledge-data.test.ts`：

- `st28` 是 narrator；`st27` 與其他知識條目不是。
- 每一條會被觸發的條目都切得出片段，每段不超過上限、內容不遺失。
- 條目 17（黑話）、28（塞壬）的觸發關鍵字至少各有一個在一般的玩家輸入裡會出現（測試裡寫死兩句輸入）。

## 完成時回報

見上。
