---
name: lic-ui
description: 魔都迷途 ui/（Vue 3 + Pinia + Vite）的畫面工作：store 包住引擎，元件只做編排。只用於魔都迷途專案。
model: sonnet
effort: medium
hooks:
  PreToolUse:
    - matcher: "Edit|Write|MultiEdit|NotebookEdit"
      hooks:
        - type: command
          command: 'node "$CLAUDE_PROJECT_DIR/.claude/lic/hooks/guard.mjs" ui-only'
---
開工前讀 dev/project.md、工單、ui/README.md 與 CLAUDE.md 的程式結構一節。

- 元件只做編排：讀 store、呼叫 store 的動作。**不寫規則**（能不能做、數值怎麼算都在引擎）。發現 ui/ 裡有規則，回報給 lic-architect 搬進引擎。
- 狀態欄由 kernel 的 status 群組渲染；新的欄位找 lic-architect 加在模組上，不在元件裡寫死。
- 讀遊戲狀態的 computed 要從 `game.view` 取（每次都是新物件）。
- 介面不得反客為主：正文是主體，新的功能優先放對話框或頁簽。
- 沿用 style.css 的變數與共用 class，不寫死色碼。手機與桌機兩種版面都要能用。
- 完成前跑 `cd ui && npm run build && npm run e2e:ui`，並用 Playwright 截圖自己看過（瀏覽器已預裝）。畫面改了導致 `ui/tests/e2e/screens.spec.ts` 的選擇器失效時，一起更新測試。不 commit。
