# M8-courses

> 草稿。D1 選「延到 M10」時整張拿掉。

- 交給：lic-feature
- 目標：題材模組 `courses`：簽了入學合約就開課；每週的課自動進行事曆；上課一輪過完；期末看出席率。
- 設計書出處：09 章 §3（已被 ADR 0049 簡化，以 ADR 為準）；07 章 §4.4；`dev/work/M8-overview.md` §3
- 層：題材（`engine/src/modules/common/courses/`，新）
- 前置：`M8-support`（`desks`）、`M8-core`
- 可以改的路徑：`engine/src/modules/common/courses/**`、`engine/tests/`
- 可以用的介面：訂閱 `contract_signed`、`contract_ended`（payload 的 `contract` 有 `kind`、`subject`、`id`）、`calendar_entry_ended`；後續指令 `add_calendar_entry`、`cancel_calendar_entry`、`modify_stamina`、`charge`、`end_contract`；查詢 `core.space.within`；參考 `housing`（簽約才搬入）與 `occupation` 的 `work_shift`（安靜的一輪）
- 不可以做的事：
  - 程式與給人看的字不寫「大學」「學期」這類特定題材的詞，用「課程」「一期」「結業」；不 import 其他模組；不改 `core.calendar`。
  - 不做作業、考試、點名、成績、處分、獎助學金、技能。
  - 不 commit。
- 驗收測試：`engine/tests/pending/M8-courses.test.ts`

資料與狀態的型別在總覽 §3.1。

## 規則

- `contract_signed`，`kind === 'course'`、`subject` 是認得的課程 → `course_started`，從隔天起排課。換約（`replaces` 非空、同一門課）不重新開始。
- `contract_ended` → `course_left`，取消還沒上的課。
- 排課：day tick 補到之後七天，`ref` 用「課程 id:期:第幾堂」，已經有的不重排。
- `attend_class`（`ui`、`intent`；地點動作、`quiet`）：現在有一堂課、還沒記過出席、人在上課的地點。時間走到下課、扣精力、`class_attended`。遲到照算。
- `note_class`（只有 `extraction`）：正文寫主角上完了課、判定摘要沒有記過時，補記最近一堂。不推進時間。
- `calendar_entry_ended`（自己排的）→ `class_held`，沒有出席就是缺課。連續缺三堂時一個鉤子，同一段缺課只有一次。
- 期末（最後一堂結束的隔天）→ `term_ended { passed, attended, held }`：
  - 只有一期：通過 → 事實「結業」；不過 → 事實「出席不夠，沒有拿到結業」。兩種都 `end_contract`。
  - 好幾期：不過 `failed + 1`，通過歸零；連續兩次 → 被退出課程，`end_contract`；上完最後一期 → 結業，`end_contract`。
  - 有下一期時隔一週開始，`termFee` 用 `charge` 扣。
- 開局資料 `world.start.modules.courses: { enrolled: [{ course, contract, term? }] }`：給 M10 的學生開局用，這張做好讀取。

## 介面與提示詞

- 分頁 `work`（工作），面板「課程」：第幾期第幾週、出席幾堂、下一堂。沒報名時不顯示。
- 狀態片段（正文、意圖解析）一行：「夜間進修班：第 3 週，到課 4／5，下一堂週四 19:00」。課程的 `description` 只在上課的地點才送。
- `attend_class`、`note_class` 標 `unlisted`，用法寫在有報名才出現的片段裡。沒報名時全部回傳 `null`。驗收測試比對載入與不載入時的提示詞一字不差。
