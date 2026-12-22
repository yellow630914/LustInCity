# M8-courses

> **建議延到 M10**（`M8-overview.md` §7，D1 等使用者決定）。選「現在做」時才啟用；延後時原封不動留給 M10。
> 第一版的培訓班已經拿掉（D7：正文驅動）。現在只有夜間進修班用得到它。

- 交給：lic-feature
- 目標：題材模組 `courses`：簽了入學合約就開課；每週的課自動進行事曆；上課一輪過完；期末看出席率。
- 設計書出處：09 章 §3（已被 ADR 0049 簡化，以 ADR 為準）；`dev/work/M8-overview.md` §7
- 層：題材（`engine/src/modules/common/courses/`，新）
- 前置：`M8-support`（`desks`）、`M8-core`
- 可以改的路徑：`engine/src/modules/common/courses/**`、`engine/tests/`
- 可以用的介面：訂閱 `contract_signed`、`contract_ended`（payload 的 `contract` 有 `kind`、`subject`、`id`）、`calendar_entry_ended`；後續指令 `add_calendar_entry`、`cancel_calendar_entry`、`modify_stamina`、`charge`、`end_contract`；查詢 `core.space.within`；參考 `housing`（簽約才搬入）與 `occupation` 的 `work_shift`（安靜的一輪）
- 不可以做的事：
  - 程式與給人看的字不寫「大學」「學期」這類特定題材的詞，用「課程」「一期」「結業」；不 import 其他模組；不改 `core.calendar`。
  - 不做作業、考試、點名、成績、處分、獎助學金、技能。
  - 不 commit。
- 驗收測試：`engine/tests/pending/M8-courses.test.ts`

## 資料

```typescript
/** world.modules.courses */
interface CourseData { courses: Record<string, CourseDef> }

interface CourseDef {
  name: string
  place: string                                        // 上課的地點
  sessions: { weekday: number; start: string; hours: number }[]   // 每週的時段（1＝週一）
  weeks: number                                        // 一期幾週
  terms?: number                                       // 幾期，預設 1
  termFee?: number                                     // 第二期起，每期開始時扣（第一期寫在合約）
  pass?: number                                        // 出席率門檻，預設 0.6
  stamina?: number                                     // 一堂扣多少精力，預設 10
  description: string                                  // 給 AI：課在教什麼、班上是什麼人
}

interface CourseState {
  enrolled: {
    course: string; contract: string; term: number
    startedAt: GameTime; held: number; attended: number; failed: number
  }[]
}
```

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
- 開局資料 `world.start.modules.courses: { enrolled: [{ course, contract, term? }] }`：給學生開局用。

## 介面與提示詞

- 分頁 `work`（工作），面板「課程」：第幾期第幾週、出席幾堂、下一堂。沒報名時不顯示。
- 狀態片段（正文、意圖解析）一行：「夜間進修班：第 3 週，到課 4／5，下一堂週四 19:00」。課程的 `description` 只在上課的地點才送。
- `attend_class`、`note_class` 標 `unlisted`，用法寫在有報名才出現的片段裡。沒報名時全部回傳 `null`。驗收測試比對載入與不載入時的提示詞一字不差。

## 選「現在做」時，其他工單多做的

| 工單 | 多做 |
|---|---|
| `M8-core` | 寫這張的驗收測試 |
| `M8-stage-data` | 合約範本 `course_evening`（`kind: 'course'`、`fee`）；`desks` 一筆，在 `university`；課程 `evening_business`（週二、四 19:00，2 小時，6 週）；人物兩位（班主任、一位同學） |
| `M8-wiring` | 登錄；報名 → 缺一堂 → 六週後結業 |
| `M8-whitebox` | 多三輪：報名、上一堂、缺一堂 |
| `dev/invariants.md` | 加一條：沒報名時完全安靜；一堂課最多算一次應到、一次出席；隨時可以退出 |
