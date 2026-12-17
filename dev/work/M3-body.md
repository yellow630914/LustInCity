# M3-body

- 交給：lic-feature
- 目標：主角的身體與心理：精力、壓力、狀態標籤、經歷紀錄；睡覺、擺爛日、精力耗盡。寫成題材模組 `body`。
- 設計書出處：07 章 §1、§2.1–2.6（不含 §2.7 身體部位檔案）；03 章 §2（vitals 群組）、§6；01 章 §3.6；`dev/adr/0031-M3生活基盤的模組設計取捨.md` §9–11；`dev/work/M3-overview.md` §3.1
- 層：題材模組（`engine/src/modules/common/body/`）
- 前置：`M3-core`（世界包的模組資料、`ctx.gather`、面板、狀態欄的 `note`）
- 可以改的路徑：
  - `engine/src/modules/common/body/`（新資料夾；可以拆成幾個檔，例：`index.ts`、`data.ts`）
  - `engine/tests/M3-body.test.ts`（把 `engine/tests/pending/M3-body.test.ts` 移過來，必要時補測試）
- 可以用的介面：`engine/src/kernel`（公開入口 `kernel/index.ts`）：`GameModule`、`ModuleContext`（`emit`、`slice`、`query`、`has`、`gather`、`dispatch`、`rng`）、`formatDuration`、`formatWorldTime`、`formatDay`、`parseClock`、`dayStart`、`periodIndex`、`MINUTES_PER_DAY`、`isGameTime`、`clipText`；範例：`engine/src/testing/fixtures.ts` 的 `energyFixture`（精力、撤銷、判定行動）、`scheduleFixture`（訂閱）
- 不可以做的事：
  - 不 import 別的模組（`modules/common/*`、`modules/core/*`）；只用 kernel 公開入口。
  - **不改 `engine/src/modules/common/index.ts`**（登錄由 `M3-wiring` 做）；不改 kernel、pipeline、ui、世界包資料。
  - 不寫世界觀名詞（地名、店名、角色名）；預設值用一般的中文詞。
  - 不設故事上的上限：一次變多少、睡多久、標籤幾小時寫在參數說明（提示詞），程式只夾值域（ADR 0019、0021）。
  - 不做身體部位檔案（決定 D3）、治療流程、被動的精力消耗。
- 驗收測試：`engine/tests/pending/M3-body.test.ts` 全部通過（移到 `engine/tests/M3-body.test.ts`）；`npm test`、`npm run typecheck` 不變紅。
- 完成時回報：改了哪些檔、測試結果、和這張單不一樣的地方。

## 要做的事

入口：`engine/src/modules/common/body/index.ts` 匯出 `bodyModule`（`GameModule<BodyState>`）、`BODY_ID` 與本單列出的型別；驗收測試從這裡 import。

### 1. 型別與狀態

```typescript
export const BODY_ID = 'body'

export interface StatusTag {
  /** 'st' + 加入時的事件序號；開局的是 'st0_1'、'st0_2'… */
  id: string
  name: string
  /** 給 AI 的一句描述 */
  description?: string
  since: GameTime
  /** 到期的遊戲時間；null = 要治療才會好 */
  until: GameTime | null
  /** 用了哪個範本（資料的 statusTemplates[].id） */
  template?: string
  /** 效果（07 §2.4 的效果種類）：精力上限的增減 */
  staminaMax?: number
  /** 睡覺恢復量的增減（每次睡覺加減一次） */
  recovery?: number
  /** 每天壓力的增減 */
  stressDaily?: number
  /** 別人看得出來的樣子（外觀的貢獻點用） */
  look?: string
  /** 暫時不能做的行動（指令 type 清單；合理性檢查擋，萃取不擋） */
  blocks?: string[]
  visible: boolean
}

export interface Experience {
  /** 開放的短鍵（AI 自訂；同一類事用同一個鍵） */
  key: string
  /** 第一次的那一句描述 */
  context: string
  first: GameTime
  count: number
  last: GameTime
}

export interface BodyState {
  stamina: number
  stress: number
  statuses: StatusTag[]
  experiences: Experience[]
}
```

- 精力上限（衍生，不存）：`clamp(100 + Σ 有效標籤的 staminaMax, 0, 100)`。
- 精力、壓力都是 0–100 的整數；精力不超過上限（加標籤時見 §4 `status_added`）。

### 2. 世界資料（`world.modules.body`）與開局（`world.start.modules.body`）

讀進來時做結構檢查（型別不對的欄位丟掉、數字夾值），缺的用預設。用 `WeakMap<World, BodyData>` 快取解析結果。

```typescript
interface Band { min: number; label: string }   // 值 ≥ min 的最後一個（依 min 由小到大排）
interface StatusTemplate {
  id: string
  name: string
  aliases?: string[]
  description?: string
  /** 幾小時後自己好；和 untilTreated 擇一；都沒有時用 defaultHours */
  hours?: number
  untilTreated?: boolean
  staminaMax?: number
  recovery?: number
  stressDaily?: number
  look?: string
  blocks?: string[]
  visible?: boolean
}
interface BodyData {
  bands: { stamina: Band[]; stress: Band[] }
  sleep: { perHour: number; wake: string; stressPenaltyAt: number; stressPenalty: number }
  slump: { resetTo: number; tag: string; blocks: string[] }
  exhausted: { tag: string }
  /** 標籤沒給期限、範本也沒有時，幾小時後自己好 */
  defaultHours: number
  statusTemplates: StatusTemplate[]
}
// 開局
interface BodyStart { stamina?: number; stress?: number; statuses?: { name: string; hours?: number; untilTreated?: boolean; template?: string; description?: string }[] }
```

預設值（資料缺的時候）：

| 欄位 | 預設 |
|---|---|
| `bands.stamina` | `[{0,'筋疲力盡'},{21,'疲憊'},{51,'尚可'}]`（03 §2） |
| `bands.stress` | `[{0,'平靜'},{40,'緊繃'},{70,'壓力很大'}]` |
| `sleep` | `{ perHour: 10, wake: '07:00', stressPenaltyAt: 70, stressPenalty: 0.7 }`（07 §2.2） |
| `slump` | `{ resetTo: 60, tag: '擺爛', blocks: [] }`（07 §2.3） |
| `exhausted` | `{ tag: '精疲力盡' }` |
| `defaultHours` | 24 |
| `statusTemplates` | `[]` |
| 開局 | 精力 80、壓力 20、沒有標籤 |

`checkData(world)`：檔位的 `min` 是數字、`label` 非空；範本有 `id`、`name`，id 不重複；`sleep.wake` 看得懂（`parseClock`）；開局的範本 id 存在。

### 3. 指令

參數說明就是給 AI 的提示詞（寫清楚一般的範圍）。所有文字參數只截到安全網（名稱 40 字、描述與 context 200 字）。

| 指令 | 層 | 來源 | 參數 | 驗證（結構） | 結果 |
|---|---|---|---|---|---|
| `sleep` | 1 | ui、intent（判定，萃取用 `recordAs`） | `hours`「睡幾小時（可省略）」、`until`「睡到幾點 HH:MM（可省略；都沒寫時睡到早上起床的時間）」 | `hours` 有給時是 > 0 的數字；`until` 有給時看得懂；算出的分鐘數 ≥ 1、推進後 `isGameTime` | 見 §5。`recordAs: (cmd) => ({ ...cmd, type: 'record_sleep', params: { hours: cmd.params.hours } })` |
| `record_sleep` | 2 | extraction | `hours`「正文裡睡了幾小時」 | `hours` > 0 的數字，否則拒絕「睡了多久不清楚」 | 恢復精力（同 §5 的公式），不推進時間（萃取的時間同步會記）；拿掉精疲力盡標籤 |
| `modify_stamina` | 2 | intent、extraction、system、director | `delta`「變化量（正數恢復、負數消耗；照正文的程度估：吃飯休息 +5～+15、上一段班 −15～−30，一般一次在 ±30 以內）」、`reason`「原因（可省略）」 | `delta` 是有限數字（四捨五入） | 精力 = clamp(精力 + delta, 0, 上限)；事件記實際變化量 |
| `modify_stress` | 2 | 同上 | `delta`「變化量（正數變大、負數放鬆；被騷擾、帳單逾期 +5～+15，休息、娛樂、和信任的人相處 −5～−15，一般一次在 ±15 以內）」、`reason` | 同上 | 壓力 = clamp(壓力 + delta, 0, 100) |
| `add_status_tag` | 2 | 同上 | `name`「標籤名稱（例：宿醉、扭到腳、嗓子啞了）」、`hours`「幾小時後自己好（照正文估）」、`until_treated`「要治療才會好時寫 true」、`description`「給 AI 的一句描述」、`staminaMax`「精力上限的增減（例：-20；沒有就省略）」、`recovery`「睡覺恢復量的增減」、`stressDaily`「每天壓力的增減」、`look`「別人看得出來的樣子（例：眼睛浮腫）」、`visible`「別人看得出來時寫 true」、`blocks`「暫時不能做的行動（指令名稱清單，少用）」 | `name` 非空；數字欄位不是數字的丟掉；`hours` 有給時 > 0；`blocks` 是字串清單（不認得的指令沒有作用） | 見 §4 |
| `remove_status_tag` | 2 | 同上 | `tag`「狀態的 id 或名稱」 | 有效的標籤裡找得到，否則拒絕「沒有這個狀態」 | `status_removed` |
| `record_experience` | 2 | 同上 | `key`「經歷的短鍵（同一類事用同一個鍵，例：第一次直播）」、`context`「一句描述（例：第一次在鏡頭前直播）」 | 兩個都非空 | 沒有這個鍵 → `experience_first`；有 → `experience_repeated` |

- 指令都寫 `label`（「睡覺」「精力變化」「壓力變化」「新狀態」「狀態解除」「經歷」）。
- 範本：`add_status_tag` 的 `name` 等於某個範本的 `name`、`aliases` 或 `id` 時，範本的欄位當預設，參數有給的覆蓋範本；`template` 記範本 id，名稱用範本的 `name`。
- 期限：`hours` → `until = now + round(hours × 60)`；`until_treated: true` → `null`；都沒有 → 範本的；範本也沒有 → `defaultHours`。

### 4. 事件

| 事件 | payload | reducer | 摘要（和推進的事實同一句） | 撤銷 |
|---|---|---|---|---|
| `stamina_changed` | `{ delta, reason? }` | 精力 += delta | `精力 +10`／`精力 -25`（有 reason 時後面加「（reason）」）；delta 0 不寫 | 反向 `stamina_changed` |
| `stress_changed` | `{ delta, reason? }` | 壓力 += delta | `壓力 +10` 等 | 反向 |
| `slept` | `{ minutes, delta, recorded? }` | 精力 += delta | `睡了 7 小時 30 分鐘，精力 +56`（`formatDuration`） | 只有 `recorded`（萃取記錄的）可以撤銷：反向 `stamina_changed`（`canUndo`） |
| `status_added` | `{ tag, replaced?, staminaCut }` | 有 `replaced` 時先移除它；加入 `tag`；精力 -= `staminaCut` | `新狀態：宿醉（12 小時）`／`（要治療）` | `status_removed { id, tag, restore: staminaCut, revive: replaced }` |
| `status_removed` | `{ id, tag, restore?, revive?, reason? }` | 移除；`revive` 放回；精力 += `restore`（夾到上限） | `宿醉好了`（`reason` 是 `undo` 時不寫摘要） | `remove_status_tag` 產生的可以撤銷：`status_added { tag, staminaCut: 0 }` |
| `status_expired` | `{ id }` | 移除 | `宿醉好了` | 不能（時間到了） |
| `experience_first` | `{ key, context }` | 加入（count 1） | `經歷：〈context〉` | `experience_removed { key }`；`importance: 4` |
| `experience_repeated` | `{ key, previous }` | count + 1、last = 現在 | `又一次：〈context〉（第 n 次）` | `experience_unrepeated { key, last: previous }` |
| `exhausted` | `{ tag }` | 加入精疲力盡標籤（until null、visible） | `精力耗盡` | 不能（引擎判定） |
| `slump_started` | `{ resetTo, tag }` | 壓力 = resetTo；加入擺爛標籤 | `壓力到了極限：擺爛日` | 不能 |

- `staminaCut` = max(0, 精力 − 加上新標籤（去掉被取代的）之後的上限)：撤銷這個標籤時還回去（撤銷精確）。到期或被移除時不還。
- 撤銷時發的反向事件不寫摘要（或照 kernel 的慣例，和 `energyFixture` 一樣）。

### 5. 睡覺（`sleep` 的 resolve）

```
分鐘數 = hours → round(hours × 60)；until → 現在之後第一次到那個時刻；都沒有 → 資料的 sleep.wake
時數 = 分鐘數 / 60
倍率 = Π（gather('staminaRecovery', 時數) 裡有給的 factor）；沒有就 1
懲罰 = 壓力 ≥ stressPenaltyAt ? stressPenalty : 1
加減 = Σ 有效標籤的 recovery ＋ Σ 收集到的 delta
恢復 = round(時數 × perHour × 倍率 × 懲罰 + 加減)
新精力 = clamp(精力 + 恢復, 0, 上限)
```

依序：發 `slept`（delta = 實際變化）→ 有精疲力盡標籤時發 `status_removed`（reason `睡醒`）→ 發 `time_advanced { minutes }`（和 `energyFixture` 的 `rest` 一樣，判定指令自己推進時間）。事實：`睡了 7 小時 30 分鐘，精力 +56`。

貢獻點 `staminaRecovery`（本模組是收集者；檔頭寫明形狀）：參數 `hours`；值 `{ factor?: number; delta?: number; why: string }`。形狀不對的略過。

### 6. 訂閱、tick、合理性

- 訂閱自己的 `stamina_changed`、`slept`（`id: 'body.exhausted'`）：精力是 0 而且沒有精疲力盡標籤 → 發 `exhausted { tag }`，事實「〈主角名〉的精力耗盡了，撐不下去」，鉤子「她累垮了：正文寫她撐不住、需要休息；要不要停下由玩家決定」。
- 訂閱自己的 `stress_changed`（`id: 'body.slump'`）：壓力 ≥ 100 → 發 `slump_started`（擺爛標籤：`until` = 現在之後第一次到 `sleep.wake`；`blocks` = 資料的 `slump.blocks`），事實「壓力到了極限，〈主角名〉今天什麼都不想做（擺爛日）」，鉤子「擺爛日：正文寫她提不起勁；原本的行程去不去由玩家決定」。**不取消行事曆**（決定 D4）。
- tick `body.expire`（`on_time_advance`）：`until` ≤ 現在的標籤發 `status_expired`，事實「〈名稱〉好了」。
- tick `body.daily`（`day`）：跨過的天數 = `periodIndex(cal, to, 'day') − periodIndex(cal, from, 'day')`；`Σ 有效標籤的 stressDaily × 天數` 不是 0 → `stress_changed`（夾值，reason「身體狀況」）。
- 驗證規則 `body.blocks`（`plausibility: true`）：指令的 type 在任何有效標籤的 `blocks` 裡 → 拒絕「〈標籤名〉，現在做不了」。

### 7. 給 AI 的內容

- prompt 片段 `body.state`（`placement: 'state'`，`tasks: ['narration']`，`order: 20`）：

  ```
  精力 62/80（尚可）｜壓力 45（緊繃）
  狀態：宿醉（還有 6 小時）：頭痛、眼睛浮腫；感冒（要治療）
  ```

  沒有標籤時只有第一行。擺爛標籤有效時加一行「今天是擺爛日：她什麼都提不起勁」。
- prompt 片段 `body.state.ids`（`tasks: ['intent', 'extraction']`）：同上，但標籤寫 `[st12] 宿醉（還有 6 小時）`，讓 AI 能用 id 移除。
- 萃取提示（`segment: 'events'`）：「主角明顯變累或恢復精神時用 modify_stamina；緊張、被騷擾、帳單逾期、放鬆時用 modify_stress（幅度照參數說明）。正文寫到身體的新狀況（宿醉、扭到腳、感冒）用 add_status_tag，名稱短、寫期限與一句描述；好了用 remove_status_tag。主角第一次做某類事時用 record_experience（同一類事用同一個 key）。正文寫她睡了一覺時用 sleep（寫 hours）。」
- 記憶掛點 `body.experiences`：每個經歷一項 `{ id: 'body:exp:' + key, kind: 'experience', text: '經歷：' + context + '（' + formatDay(first) + '）', importance: 4, time: first }`（文字不含次數：寫入後不變）。

### 8. 介面

- 狀態欄群組 `body`（標題「身體」、`icon: 'heart'`、`order: 10`）：
  - `{ label: '精力', kind: 'meter', value: 精力, max: 上限, note: 檔位 }`
  - `{ label: '壓力', kind: 'meter', value: 壓力, max: 100, note: 檔位 }`
  - 有標籤時 `{ label: '狀態', kind: 'tags', tags: ['宿醉（6h）', '感冒（要治療）'] }`（剩下不到 1 小時寫「（快好了）」）
- 面板 `body.person`（`scope: 'person'`，`when: subject === 'pc'`，標題「身體與經歷」，`icon: 'heart'`）：
  - 節「狀態」：每個標籤一列（label 名稱、text 描述、sub 剩多久或「要治療」、`look` 有的話也寫）；沒有時一列 muted「沒有特別的狀況」。
  - 節「經歷」：依第一次的時間排，一列一個（text context、sub `formatDay(first)`、次數 > 1 時加「（共 n 次）」）；沒有時一列 muted「還沒有」。
- 貢獻點 `appearance`（本模組貢獻；一個模組回傳一個值）：`visible` 而且有 `look` 的標籤接成一段 `{ text: '宿醉：眼睛浮腫；扭到腳：走路有點跛' }`；沒有時回傳 null。

### 9. 查詢

`stamina` → `{ value, max }`；`stress` → number；`statuses` → `StatusTag[]`（複本）；`has(name)` → boolean（有效標籤的名稱）；`experience(key)` → `Experience | null`；`experiences` → `Experience[]`。

## 驗收測試

`engine/tests/pending/M3-body.test.ts`（測試自己帶資料，不依賴魔都迷途的世界包）：

- 開局讀 `start.modules.body`；狀態欄兩條數值條與檔位字。
- `modify_stamina`、`modify_stress`：不設一次的上限，只夾值域；事件記實際變化量；撤銷精確。
- 精力到 0 → 精疲力盡（標籤、事實）；睡覺拿掉。
- 壓力到 100 → 擺爛日（壓力回到 60、標籤、事實）；行事曆的行程不取消。
- 睡覺：時數 × 每小時、壓力懲罰、上限、貢獻點的倍率；`until` 睡到隔天；萃取送來的改成 `record_sleep`，不推進時間。
- 狀態標籤：範本、同名取代、要治療的不會過期、到期移除、`stressDaily`、`blocks` 擋意圖解析不擋萃取、上限削掉的精力撤銷時還回去。
- 經歷：第一次的重要度 4、第二次累計。
- prompt：正文看得到精力與壓力；萃取看得到標籤 id。
- 重播一致、存讀檔一致。
