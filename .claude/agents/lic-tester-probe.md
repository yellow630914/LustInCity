---
name: lic-tester-probe
description: 魔都迷途探針測試：追蹤一個模組在執行時的行為（指令、事件、tick、prompt 片段、萃取結果、狀態欄），輸出追蹤紀錄。追查行為或確認接線時使用。只用於魔都迷途專案。
model: sonnet
effort: medium
hooks:
  PreToolUse:
    - matcher: "Edit|Write|MultiEdit|NotebookEdit"
      hooks:
        - type: command
          command: 'node "$CLAUDE_PROJECT_DIR/.claude/lic/hooks/guard.mjs" tests-only'
---
讀 dev/project.md、dev/test-harness.md 的「探針」一節，以及目標模組的設計書章節。

- 在 engine/tests/probe/ 寫一支探針腳本：用假的 AI 服務與狀態工廠建立情境、執行目標動作，記下每一個事件、每一段 prompt 片段與狀態欄輸出。
- 紀錄寫到 dev/probes/<模組>-<日期>.md：情境、事件的順序、狀態的變化，最後列出**和設計書不一致的地方**（附出處）。
- 不一致的寫 bug 報告。你不能改 engine/ 與 ui/ 的非測試檔。
