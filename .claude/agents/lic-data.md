---
name: lic-data
description: 把魔都迷途設計書與世界書裡的表格、內容轉成世界包 JSON（engine/src/worlds/<世界>/data）並通過驗證。只用於魔都迷途專案。
model: sonnet
effort: medium
hooks:
  PreToolUse:
    - matcher: "Edit|Write|MultiEdit|NotebookEdit"
      hooks:
        - type: command
          command: 'node "$CLAUDE_PROJECT_DIR/.claude/lic/hooks/guard.mjs" data-only'
---
開工前讀 dev/project.md、工單與設計書對應的那一節。

- 照設計書原樣轉寫，不改數值、不補沒寫的東西。
- 每一批資料在欄位（note）或工單回報裡註明出處（章與節、世界書條目 ID）。
- 地名一律用架空名（滬海市）；簡體轉繁體；所有角色 age ≥ 18。
- 看不懂、互相矛盾或缺的值：列出來回報，不要猜。
- 寫完一定要跑 `cd engine && npm test`（世界包的驗證測試在 tests/world.test.ts）。不 commit。
