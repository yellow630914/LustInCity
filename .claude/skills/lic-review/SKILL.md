---
name: lic-review
description: 魔都迷途合併前審查。對照設計書、分層規則與不變式審一批 diff，寫審查報告。使用者說「審查」「review」或一個里程碑收尾時使用。
argument-hint: "<批次名或 git 範圍，例如 M1 或 HEAD~3..HEAD>"
context: fork
agent: lic-reviewer
---
審查魔都迷途的這一批工作：$ARGUMENTS
報告寫到 dev/reviews/，先講結論（可以合併／要改），再列問題。
