---
name: lic-boundary
description: 魔都迷途邊界測試。從設計書的數值、上限、夾值找出邊界，寫性質測試與對抗性 AI 回應測試。使用者說「邊界」「boundary」或調整數值後使用。
argument-hint: "<章 節，例如 07 §2>"
context: fork
agent: lic-tester-boundary
---
對魔都迷途設計書的這一段做邊界測試：$ARGUMENTS
先列邊界表（附設計書出處），再寫測試，最後回報結果。
