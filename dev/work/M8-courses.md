# M8-courses

> 照使用者 D1 的說明重寫（原話在 `dev/status.md`）：課排進行事曆、上課像另一種上班、記出席率、學期初由 AI 開選修清單、玩家勾選。整體要鬆。
> 提示詞（C1–C5）還沒有用真 AI 試過，等 `M8-whitebox` C 段的結果定稿；程式可以先做。

- 交給：lic-feature
- 目標：題材模組 `courses`：一門課一張卡；有固定時段的排進行事曆；「上課」一按就過完一堂；記到課；新學期有選修清單。
- 設計書出處：09 章 §1、§3、§5（已被 ADR 0049 簡化，以 ADR 為準）；`dev/work/M8-overview.md` §7
- 層：題材（`engine/src/modules/common/courses/`，新）
- 前置：`M8-core`（`core.turn.said`）、`M8-support`（`charge` 的 `once`、`owe`）、`M8-start`（行程的 `routine`、貢獻點 `upkeepJobs`）
- 可以改的路徑：`engine/src/modules/common/courses/**`、`engine/tests/`
- 可以用的介面：
  - 查詢 `core.space.find`、`core.space.within`、`core.turn.said`、`core.calendar.entries`、`economy.format`
  - 後續指令 `add_calendar_entry { title, start, minutes, location, ref, routine: true }`、`cancel_calendar_entry { id }`、`modify_stamina`、`charge { amount, what, to, once: true }`
  - 訂閱 `calendar_entry_ended`（payload 有 `owner`、`ref`）；貢獻 `upkeepJobs`；自己收集 `classRisks`（形狀和 `occupation` 的 `shiftRisks` 相同：`{ id, chance, text, hook? }[]`，參數是那張卡）
  - 可以照抄樣式的程式：`occupation` 的 `work_shift` 與它的地點動作；`treatment` 的「接受」與併卡
- 不可以做的事：
  - 不寫「大學」與校名，它們在世界資料。可以寫課程、學期、學籍、選修。
  - 不 import 其他模組；不改 `occupation`、`core.calendar`。
  - 出席率不拿來判定任何事：不擋人、不判及格、不退學、不扣錢、不加壓力。
  - 不做作業、考試、點名、成績、處分、獎助學金、技能、查寢。
  - 不 commit。
- 驗收測試：`engine/tests/pending/M8-courses.test.ts`（`M8-start` 寫）

## 1. 資料

```typescript
/** world.modules.courses */
interface CourseData {
  terms?: { weeks: number; break: number }   // 一學期幾週、中間休幾週；預設 8、1。從遊戲第 1 天起一直循環
  schools?: Record<string, { name: string; place: string; note: string }>
  catalog: CourseDef[]
  places?: string[]                          // 目錄之外，還有哪些地點談得到課
  interruptions?: { id: string; chance: number; text: string; hook?: string }[]   // 自己給 classRisks 的一兩個，每小時的機率要低（0.04 上下）
  stamina?: number                           // 一小時扣多少精力，預設 5
}
interface CourseDef {
  id: string; name: string; place: string
  time?: string                              // 「週二、週四 19:00-21:00」；沒有固定時段就省略
  note: string                               // 在教什麼、班上是什麼人
  elective?: true                            // 學校的選修
  weeks?: number; fee?: number               // 選修不用寫；fee 只給正文參考
}

/** world.start.modules.courses */
interface CourseStart { school?: { id: string; note?: string }; take?: string[] }   // take：開局就在修的課（目錄 id）

interface Course {
  id: string; name: string; place?: string; time?: string
  note?: string                              // 氛圍，一兩句
  now?: string                               // 目前，一句話
  status: 'proposed' | 'taking' | 'ended'    // 等你決定／在修／結束了
  held: number; attended: number             // 應到、到課
  from: GameTime; until?: GameTime           // 哪天開始、哪天上完
  term?: number                              // 學校的選修才有
  booked: GameTime                           // 行事曆排到什麼時候
  last?: GameTime                            // 最近結束的一堂（那堂的開始時間）
  got?: GameTime                             // 最近記到課的一堂（沒有固定時段的，記那天 0:00）
  at: GameTime
}
interface CourseState {
  school?: { id: string; note: string }      // 有＝是學生。note 是學籍一行，例：「廣告系大三」
  items: Course[]
  offer?: { term: number; courses: (CourseDef & { taken?: true })[]; settled?: true }   // settled：AI 開過了，或是開局的
}
```

- `parseTime(曆法, 文字)` → `{ slots: { weekday, start, minutes }[], hours? }`，純函式。看得懂「週二、週四 19:00-21:00」「每天 10:00-16:00」「週一 09:00-11:00、週五 14:00-16:00」「每次 3 小時」。星期的名稱照曆法。看不懂時是沒有固定時段，原文照樣顯示。AI、玩家、世界資料都用同一種寫法。
- `termAt(資料, 時間)` → `{ n, week, start, end, inBreak }`，純函式，不存進狀態。

## 2. 排進行事曆與應到

- `arrange(ctx)`：在修、有固定時段的課，把從 `booked` 到「現在加 7 天」之間的每一堂排進行事曆（不早於 `from`、不晚於 `until`），再把 `booked` 往後移。`ref` 是「卡 id@開始時間」。
- 什麼時候跑：報名、改時段之後；每次時間推進（`on_time_advance`）。
- **`booked` 之後、現在以前就過去的課**（一次跳過好幾週）：直接算應到，不補排。
- **應到**：自己排的 `calendar_entry_ended` → `class_held`，`held` 加一。對不上卡、或那堂不在現在的時段裡的，不算。
- 給人看與給 AI 的應到取 `held` 與 `attended` 較大的：課上到一半被打斷時，到課先記、應到要等那堂的時間過完。
- 被取消的行程（老師停課）不算應到，也不會再排回去（`booked` 已經過了）。
- 玩家改了時段、課已結束或刪掉：下一次時間推進時，把自己排的、對不上的行程取消。改時段時 `booked` 退回現在。
- 沒有固定時段的課不排行事曆，也沒有應到，只有「上了幾次」。

## 3. 記到課

**同一堂只記一次。** 可以記的那一堂：今天的，或這一輪裡剛結束的，而且比 `got` 晚。優先序：正在上的 → 剛結束的 → 今天等一下的。沒有固定時段的課一天最多一次。隔天就不能再補。

三條路都用同一個函式：

| 路 | 做什麼 |
|---|---|
| 「上課」按鈕、玩家說去上課（`attend_class`） | 過完一堂，見下 |
| 正文寫到上了課 → 萃取（`record_course` 的 `attended`） | 只加到課，不推進時間、不扣精力。寫 2 就記最近的兩堂，最多記到可以記的為止。沒有可以記的就略過，不提示 |

**`attend_class { course? }`**（`ui`、`intent`；`judged`），比照 `work_shift`：

- 條件：人在上課的地點（卡上的地點對不上任何地點時不檢查）；正在上，或 60 分鐘內開始；這堂還沒記過。理由寫清楚下一堂是什麼時候。
- 先等到上課，再逐小時走：每小時依序擲 `classRisks`（別的模組也能加；自己貢獻 `interruptions`），第一個中的就停，寫鉤子交棒給正文（這堂照樣算到課）。沒有就走到下課。
- 時間、精力、`class_attended { id, start, minutes, interrupted? }`、判定結果「上了 2 小時的課（攝影史）」。精力不夠不擋。
- 沒有固定時段的課：人在那個地點、今天還沒上過就能按；上 `parseTime` 的 `hours`，沒寫是 2 小時。
- 地點動作 `courses.attend`，標籤「上課」，`quiet: true`，提示「攝影史：到 21:00，精力約 −10」。玩家設定「上班也寫正文」時照樣適用。

**批次邏輯另寫，不和 `occupation` 共用。** 共同的只有「每小時擲一次、中了就停」約十行；`occupation` 的迴圈還夾著流水與小費的擲骰，抽出來會動到擲骰的順序。第三個批次（直播）出現時再抽。

## 4. 報名、退課、學期

「在修」的規則和療程的「已接受」相同（`M8-treatment` 規則 1、2），另寫一份：

| 指令 | 來源 | 規則 |
|---|---|---|
| `enroll_course { course }` | `ui`、`intent` | **一定有 `confirm`**，有猶豫時出確認卡。依序找：等決定的卡 → 選修清單 → 目錄 → 都沒有就建一張只有名稱的。選修的 `from`、`until` 是那個學期的頭尾，中途加選從現在算 |
| `drop_course { course }` | `ui`、`intent` | 拿掉卡。帶 `ask` 時什麼都不做 |
| `attend_class { course? }` | `ui`、`intent` | §3 |
| `record_course { id?, name, status?, said?, place?, time?, note?, now?, attended?, paid? }` | `extraction` | 併卡：`id` → 名稱相同 → 這一輪剛報名、還沒有內容的那一張 → 新的。`status` 寫 `taking` 而卡還不是在修時，要沒有等回答的 `enroll_course`、而且 `core.turn.said(said)` 成立，否則記成等決定。`paid` 送 `charge { once: true }`。寫壞的欄位只略過那一欄。可撤銷，只還原這次改的欄位 |
| `note_school { text, left? }` | `extraction` | 改學籍一行；`left` 時不再是學生，學校的選修一起結束。不是學生時略過。可撤銷 |
| `offer_courses { term, result }` | `system` | §5 |
| `edit_course { id?, name?, place?, time?, note?, now?, held?, attended? }`、`delete_course { id }`、`edit_school { text }` | `ui`、`instant` | 沒有 `id` 就是加一門在修的課；學籍清空＝不是學生。照 `CommandHandler.instant` 的規則寫絕對值 |

每次時間推進另外看兩件事：

1. **上完了**：`until` 到了 → `course_ended`，寫一條事實（「攝影史上完了，到課 12／16」）。同一天結束的合成一個鉤子：「攝影史、影像剪輯這學期上完了（到課 12／16、15／16）。成績與老師的反應由你寫，要和到課的情形對得上。」
2. **新的選修清單**：是學生，而且學期結束了（休息的那一週）→ `courses_offered { term }`，先放目錄裡所有還沒修過的選修。一次跳過好幾個學期時，只開現在用得到的那一個。

不選就是略過，不用按什麼。學期中也可以加選、退選。

## 5. 選修清單由 AI 開（貢獻 `upkeepJobs`）

- 什麼時候：清單還沒 `settled`，玩家也一門都還沒選。一個學期一次，用「整理記憶」的便宜模型，在那一輪的最後。
- 送進去的：學校名稱與學籍一行、主角的名字與描述、修過的課（到課、目前）、這個學期的日期、目錄裡的選修當範例。
- 結果走 `offer_courses`：玩家還沒選才收；要有名稱；時段看不懂的略過那一門；一門都沒有就算失敗。地點一律是學校的地點。事件存整份清單，重播不呼叫 AI。
- 失敗：不再試（`once: true`），目錄的清單本來就在，玩家照樣選。
- 開局的選修來自目錄，一開始就是 `settled`，不呼叫 AI。

## 6. 提示詞與畫面

全部放狀態區，指令標 `unlisted`。**不是學生、沒有卡、也不在談得到課的地點時，全部回傳 `null`。**

| 片段 | 什麼時候有 | 給誰 |
|---|---|---|
| C0 學籍一行 | 是學生 | 正文、意圖解析、萃取 |
| C0 課的清單 | 有卡 | 意圖解析、萃取：每一輪。**正文：今天有課的、人在上課地點的、等決定而且人在那裡的、結束 14 天以內的** |
| C0 這裡開的課 | 人在目錄某門課的地點 | 正文 |
| C1 怎麼寫 | 正文有課的清單時 | 正文 |
| C2、C3、C4 指令的用法 | 有卡、是學生，或在談得到課的地點 | 意圖解析（C2）、萃取（C3、C4） |

「今天幾點有課」由行事曆的那一行告訴正文，這裡不重複。

**C0**（正文不寫 id）

```
學籍：滬海城市大學，廣告系大三（第 1 學期第 3 週，共 8 週）
在修的課：
- c3 攝影史（滬海城市大學，週二、週四 19:00-21:00）：到課 4／5，上一堂沒去。目前：兩週後交一組街拍。
- c7 形象課（B3 會員區）：上了 6 次。
等主角決定：夜間進修班（滬海城市大學，週二、週四 19:00-21:00）
```

`note` 只在人在上課的地點時接在後面。「上一堂沒去」從隔天起才寫。

**C1 正文**

```
到課是遊戲在記，正文不用報數字。要不要去上課由玩家決定：不替主角出門上課，也不用每一段都提醒。老師與同學的反應照到課的情形寫；遊戲不會因為缺課就讓她不及格或退學，要不要走到那一步由故事決定。
```

**C2 意圖解析**

```
attend_class：玩家說去上課、把這堂課上完時用（人要在上課的地方；course 寫清單上的 id，只有一門時省略）。上課花的時間與精力由引擎算。說不想去、要翹課時什麼都不用送，也不要取消行事曆上的課。
enroll_course：玩家說主角要報名、要選某一門課時用，course 寫清單上的 id 或課名。話裡有猶豫（「好像可以」「應該可以吧」）時標 "ask": true。只是打聽、說再想想，不用。
drop_course：玩家明確說退掉清單上的某一門課時用。
```

**C3 萃取**

```
課程（學校的課、進修班、培訓、教練課這類要去很多次的）用 record_course 記：對方這一輪向主角介紹的課，和主角這一輪報名、正在上的課。
- 只記主角自己的。同學、朋友上的課不記；只去一次的講座與體驗課不記；療程不是課。
- 清單上已經有的，寫它的 id，只寫這一輪有改變的欄位。
- name 短名稱。place 上課的地點 id 或名稱。time 每週什麼時候，照這種寫法：「週二、週四 19:00-21:00」「每天 10:00-16:00」；沒有固定時段就省略。note 在教什麼、班上是什麼樣的人，一兩句。
- status：正文寫主角報了名，而且玩家這一輪自己說了要報，寫 "taking"，並把玩家的那句話照抄在 said；對方介紹了、主角還在想，寫 "proposed"；上完了或退掉了，寫 "ended"。
- now：這門課目前的情形，一句話（作業、考試、成績、老師或同學的事）。有變化才寫，整句換掉舊的。
- attended：正文寫主角這一輪真的去上了課才寫，一堂寫 1，好幾堂寫幾堂。判定結果已經寫了上課的、只是提到課的、在考慮要不要去的、翹課的，都不寫。
- paid：這一輪主角為這門課付掉的錢（元），遊戲會從帳戶扣；同一筆不要再送 spend。還沒付清的用 owe 記。
- 上課時間由遊戲排進行事曆，不要再用 add_calendar_entry 記。
```

**C4 萃取**（是學生才有）

```
主角的學籍有變化時用 note_school 記：text 改成現在的一句話；正文寫學校已經讓她離校、或她畢業了，加上 "left": true。主角自己提出休學或退學、而玩家沒說過的，寫進 majorDecisions，不記。
```

**C5 開選修清單**（`upkeepJobs` 的「要寫的」）

```
"courses": [{"name": "課名", "time": "週二、週四 19:00-21:00", "note": "在教什麼、老師與班上是什麼樣的人，一兩句"}]：寫這間學校新學期開給主角選的 4 到 6 門選修課。
- 種類分散：和主角的科系有關的、輕鬆好過的、要花力氣的、有點特別的。修過的不再開。
- 一門課一週一到兩次，一次一到三小時，在 08:00 到 22:00 之間，彼此盡量不要撞在一起。time 照上面的寫法。
- 課名與人名自己取，不用真實的學校與人名。不寫會發生什麼事，不寫成績。
```

**面板「課程」**（分頁 `work`，自己也宣告這個分頁）：

- 學籍一行，加「第 1 學期第 3 週」。
- 在修的：課名；時段・地點；「到課 4／5」或「上了 6 次」；目前。按鈕「退掉」。
- 等決定的：「報名」「不要」。
- 選修清單：一門一列，按鈕「選」。按了排進下一輪，可以一次選好幾門再送出。還沒選時有角標；學期開始後收起來，標題「還可以加選」。
- 結束的收起來。編輯時才有「改」「刪」「加一門課」。
- 不列哪一天有課，那是行事曆的事。撞時間由行事曆標「時間衝突」，這裡不擋。
- 沒有學籍也沒有卡時不顯示。

## 7. 驗收條件（每一條一個測試）

| # | 做什麼 | 要看到 |
|---|---|---|
| 1 | 不是學生、沒有卡、不在談得到課的地點 | 三種提示詞、按鈕、面板都和沒載入時一字不差；沒有事件 |
| 2 | 報名每週二、四的課，過三週 | 行事曆任何時候最多排到 7 天後；三週後應到 6；沒有提醒的鉤子 |
| 3 | 一次跳過三週 | 應到一樣是 6，只算一次 |
| 4 | 上課前 40 分鐘按「上課」 | 時間到下課、精力扣了、到課 1、應到 1、沒有呼叫正文與萃取 |
| 5 | 按了之後萃取又寫 `attended: 1`；同一堂再按一次 | 還是 1；按鈕灰掉 |
| 6 | 沒按，萃取寫 `attended: 1`：上課前、上課中、下課後同一天、隔天 | 前三種記到同一堂；隔天不記 |
| 7 | 打斷的機率設 1；另一個模組貢獻 `classRisks` | 停在第一小時、有鉤子、寫正文、算到課；別的模組的也擲得到 |
| 8 | 沒有固定時段的課 | 不進行事曆；按一次上 2 小時；同一天第二次不算；沒有應到 |
| 9 | 上班蓋過一堂課 | 班照上、應到加一、到課不變、沒有任何懲罰 |
| 10 | 猶豫的報名、`said` 對不上、正文自己替主角報名 | 確認卡；等決定；等決定。都不排課 |
| 11 | 沒有卡，玩家當場報名進修班，萃取補上時段與學費（又送一次同金額的 `spend`） | 一張卡、排進行事曆、錢只扣一次 |
| 12 | 學期結束，到課 0 與全到各一次 | 都只有一條事實與一個鉤子，沒有不及格、退學 |
| 13 | 新的學期：AI 回五門、回壞掉的 JSON、丟例外、玩家已經選了 | 換成五門；後三種照目錄的清單，不再呼叫；重播與切換版本不呼叫 AI |
| 14 | 一次選兩門撞時間的 | 兩門都在修，行事曆標衝突 |
| 15 | 玩家改時段 → 重生成 | 還是改過的；舊的行程在下一次時間推進時消失；之前的應到不變 |
| 16 | 行程被取消（停課） | 不算應到，也沒有再排回去 |
| 17 | `note_school` 帶 `left` | 不再有清單；選修結束；撤銷之後都回來 |
| 18 | 舊存檔 | 讀得進來，沒有學籍、沒有課 |
