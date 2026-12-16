---
name: lic-probe
description: 魔都迷途探針測試。追蹤一個模組在執行時的指令、事件、tick、prompt 片段與狀態欄，找出和設計書不一致的地方。使用者說「探針」「probe」或要追查某個系統的實際行為時使用。
argument-hint: "<模組> [情境]"
context: fork
agent: lic-tester-probe
---
對魔都迷途的這個模組下探針：$ARGUMENTS
照 dev/test-harness.md 的「探針」一節，紀錄寫到 dev/probes/。
