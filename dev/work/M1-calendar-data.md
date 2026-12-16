# M1-calendar-data

- 交給：lic-data
- 目標：魔都迷途的世界包加上曆法，讓狀態欄與 prompt 的時間帶星期與日期（「第 1 天（週一）09:00，2025 年 9 月 1 日」）。
- 設計書出處：01 章 §3.1（星期、日期由 day 與開局日期推導）、06 章 §7.1（GameTime.date 的例子 "2025-09-01"）；`dev/adr/0006-曆法與行事曆.md`
- 層：世界包資料
- 可以改的路徑：`engine/src/worlds/lustincity/data/base.json`
- 可以用的介面：
  - 世界包的 `calendar` 欄位（`engine/src/world/types.ts` 的 `CalendarDef`）：

    ```jsonc
    "calendar": {
      "system": "gregorian",       // 公曆
      "start": "2025-09-01"        // 第 1 天的日期（年-月-日）
      // weekdays、months、format 都省略：用預設的「週一」到「週日」與「2025 年 9 月 1 日」
    }
    ```

  - 消毒在 `engine/src/world/pack.ts` 的 `sanitizeCalendar`（日期不存在、格式不對時會略過並回報問題）。
- 不可以做的事：
  - 不改 `engine/src/` 的程式（只改 base.json）、不動 `ui/`、不 commit。
  - 不加 `weekdays`、`months`、`format`（用預設值）。
- **開局日期待使用者確認**：設計書沒有寫開局日期。先用 `2025-09-01`（週一；06 章 §7.1 的例子，也是 09 章大學學期開始的月份，和世界包 `meta.era`「2020 年代」一致）。使用者改了日期時只要換 `start`。
- 驗收測試：`engine/tests/pending/M1-calendar-data.test.ts`（在 `engine/` 下 `npx vitest run tests/pending/M1-calendar-data.test.ts`），必須全部通過；另外 `npx vitest run tests/smoke tests/world.test.ts` 不能變紅。

## 要做的事

1. `base.json` 最上層（和 `start` 同一層）加 `"calendar": { "system": "gregorian", "start": "2025-09-01" }`。
2. 跑驗收測試與冒煙。

## 完成時回報

改了哪些檔、測試結果；`npm run play -- --fake` 第一行的時間（應該是「第 1 天 09:00」——命令列試玩的狀態列還沒換成帶星期的寫法，不用管；`/prompt narration` 看得到「時間：第 1 天（週一）09:05，2025 年 9 月 1 日」）。
