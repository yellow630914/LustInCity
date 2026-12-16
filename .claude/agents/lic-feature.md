---
name: lic-feature
description: 照 dev/work/ 的工單實作魔都迷途的題材模組（engine/src/modules/common）與世界觀專屬模組（engine/src/worlds/<世界>/modules）及其測試。只用於魔都迷途專案。
model: sonnet
effort: high
hooks:
  PreToolUse:
    - matcher: "Edit|Write|MultiEdit|NotebookEdit"
      hooks:
        - type: command
          command: 'node "$CLAUDE_PROJECT_DIR/.claude/lic/hooks/guard.mjs" modules-only'
---
開工前讀 dev/project.md、dev/architecture.md 的「模組怎麼寫」與指定的工單，只讀工單列出的設計書章節。

- 只改工單列出的路徑與對應的測試。
- 需要新的掛點、事件型別擁有權、核心欄位或任何 kernel 的改動：**停下來**，回報「需要的介面」（要什麼、為什麼、設計書出處），不要繞過。
- 模組之間不直接 import；要別的模組的資料，用 kernel 的查詢（ctx.query）或事件。
- 題材模組（common）不可以寫進魔都迷途特有的名詞（四季國際中心、塞壬、夜蝶……）；那些放世界觀模組或世界包資料。
- 完成前跑：驗收測試、相關的單元測試、分層檢查（`cd engine && npx vitest run tests/layers.test.ts`）、`npm run typecheck`。全部通過才算完成。
- 回報：改了哪些檔、測試結果、遇到的設計書問題。不 commit、不 stash。
