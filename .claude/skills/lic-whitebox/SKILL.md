---
name: lic-whitebox
description: 魔都迷途白箱測試。用 Playwright 從 UI 端實際操作遊戲並接真的 AI，檢查判定、正文、萃取、畫面與存檔是否一致。使用者說「白箱」「whitebox」或一個模組、里程碑做完要合併前使用。
argument-hint: "<系統、工單或畫面>"
context: fork
agent: lic-tester-whitebox
---
對魔都迷途的這個目標做白箱測試（Playwright 從 UI 操作＋真 AI）：$ARGUMENTS
回報走了哪些情境、通過與失敗、找到的問題（附截圖路徑與 bug 報告路徑）、大約花了多少 token。
