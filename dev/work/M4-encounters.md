# M4-encounters

- 交給：lic-feature
- 目標：移動中的偶遇：判定的移動之後，依路段（交通方式、起訖地點）擲世界包的偶遇表，一次移動最多一則；小插曲寫成事實，短場景進入「偶遇」場景模式交給正文。寫成題材模組 `encounters`。
- 設計書出處：04 章 §6.3、§7.1–7.3、§7.5（不含 §7.4 身分曝光、§7.2 的 `who` 居民池與 `effects`）；01 章 §7（場景模式；`elevator` 由這裡的「偶遇」取代）；`dev/adr/0039-M4舞台的模組設計取捨.md` §6；`dev/adr/0038-…md` §5、§6；`dev/work/M4-overview.md` §3.3
- 層：題材模組（`engine/src/modules/common/encounters/`）
- 前置：`M4-core`（`moved.legs`、`core.space.within / ancestors`、安靜的一輪遇到場景模式時改寫正文）
- 可以改的路徑：
  - `engine/src/modules/common/encounters/`（新資料夾）
  - `engine/tests/M4-encounters.test.ts`（把 `engine/tests/pending/M4-encounters.test.ts` 移過來）
- 可以用的介面：kernel 公開入口（`dayPartOf`）；`ctx.rng`（只在訂閱的 `run` 裡）；`ctx.scene.enter / blocked / exit`；查詢 `core.space.within`、`core.people.label`；`core.space` 的事件 `moved { from, to, legs?, with? }`（訂閱）；場景模式的範例 `engine/src/testing/fixtures.ts` 的 `sceneFixture`（`test_encounter`）
- 不可以做的事：
  - 不 import 別的模組；不改 `core.space`。
  - **不改 `engine/src/modules/common/index.ts`**；不改 kernel、pipeline、ui、世界包資料。
  - 不寫世界觀名詞（表、條目、文字、交通方式都在世界包）；沒有資料時不擲。
  - 不做效果（曝光、傳聞、關係、物品標記）：之後的模組訂閱 `encounter_happened`。不做路途中停在中途。
  - 萃取的到達、撤銷、重播不擲（INV-58）。
- 驗收測試：`engine/tests/pending/M4-encounters.test.ts` 全部通過（移到 `engine/tests/`）；`npm test`、`npm run typecheck` 不變紅。
- 完成時回報：改了哪些檔、測試結果、和這張單不一樣的地方。

## 要做的事

入口：`engine/src/modules/common/encounters/index.ts` 匯出 `encountersModule`（`GameModule<EncounterState>`）、`ENCOUNTERS_ID`（`'encounters'`）、`ENCOUNTER_SCENE`（`'encounter'`）、`ENCOUNTER_LENGTH`（`{ min: 100, max: 300 }`）與本單的型別；`dependencies: ['core.space', 'core.people', 'core.time']`。

### 1. 資料與狀態

```typescript
/** world.modules.encounters */
export interface EncounterData { tables?: EncounterTable[] }
export interface EncounterTable {
  id: string
  /**
   * 哪些路段擲這張表（都要符合）：via——那一段的交通方式是其中之一；from / to——那一段的起點／終點是這些地點或在它們裡面
   * （core.space.within）。省略的條件不限
   */
  on?: { via?: string[]; from?: string[]; to?: string[] }
  /** 一段路擲中的機率（0–1） */
  chance: number
  entries: EncounterEntry[]
}
export interface EncounterEntry {
  id: string
  /** 權重（> 0，預設 1）。反覆出現的小梗：權重低、沒有冷卻 */
  weight?: number
  /** 只在這些時段（世界包 dayParts 的 id）；省略：都可以 */
  parts?: string[]
  /** 遇到的人（world.characters 的 id）；文字的 {npc} 換成名稱；短場景時是場景的參與者 */
  npc?: string
  /** 一兩句（陣列時隨機挑一句） */
  text: string | string[]
  /** vignette（預設）：一兩句的事實；scene：進入偶遇的短場景，交給正文 */
  form?: 'vignette' | 'scene'
  /** 短場景給正文的方向（進判定摘要的鉤子） */
  hook?: string
  /** 冷卻（分鐘）：上一次發生之後多久內不再抽到 */
  cooldown?: number
  /** 只發生一次 */
  once?: boolean
}
export interface EncounterState {
  /** "表 id:條目 id" → 發生次數與最後一次的遊戲時間 */
  seen: Record<string, { count: number; last: number }>
}
```

`initState`：`{ seen: {} }`。`checkData`：表 id 重複；`chance` 不在 0–1；條目 id 在表內重複；權重 ≤ 0；`parts` 的時段不存在；`npc` 不是 `world.characters` 的 id；`on.from/to` 的地點不存在；`text` 是空的；`form` 不是兩種之一；`form: 'scene'` 的條目寫了 `{npc}` 卻沒有 `npc`。

### 2. 擲法（訂閱 `moved`）

只處理 payload 有 `legs` 的（判定的移動）。現在的時間 `t = ctx.state.time`（訂閱執行時：移動結束時）、時段 `dayPartOf(world.dayParts, t).id`。

```
for leg of legs:                     // 依路段順序
  for table of tables:               // 依資料順序
    if !符合(table.on, leg): continue
    候選 = table.entries 裡：時段符合、once 的沒發生過、冷卻已過（t - last >= cooldown）、npc 存在
    if 候選是空的: continue
    if !ctx.rng.chance(table.chance): continue
    條目 = 依權重抽（ctx.rng.next()）；文字 = 陣列時 ctx.rng.int 挑一句，{npc} 換成 core.people.label(npc)
    發 encounter_happened；結束（一次移動最多一則）
```

- 事件 `encounter_happened { table, entry, text, npc?, form, at: leg.to, leg: 第幾段 }`（引擎判定，不能撤銷；reducer 更新 `seen`；摘要用 `text`；圖示 `sparkles`）。重播只套用事件，不再擲。
- `out.facts.push(text)`。
- `form: 'scene'`：`ctx.scene.blocked(ENCOUNTER_SCENE)` 為 `null` 時 `ctx.scene.enter(ENCOUNTER_SCENE, { participants: npc ? [npc] : [] })`，`hook` 推進 `out.hooks`；被擋時（例：玩家自己進的場景不讓引擎打斷）當成小插曲（只有事實）。

### 3. 場景模式「偶遇」

```typescript
scenes: [{
  id: ENCOUNTER_SCENE,
  label: '偶遇',
  enter: 'engine',
  length: ENCOUNTER_LENGTH,
  prompt: [/* 正文：「偶遇的短場景：只寫這一段相遇，停在可以接話或錯身而過的地方」 */],
  turn: (ctx) => ctx.scene.exit('偶遇結束'),
}]
```

進入的那一輪：正文照模式的篇幅寫（安靜的一輪會改寫正文，ADR 0038 §5）；下一輪玩家的行動判定完之後結束（和 `sceneFixture` 的 `test_encounter` 一樣）。

### 4. 查詢

| 查詢 | 回傳 |
|---|---|
| `encounters.seen(表 id, 條目 id)` | `{ count, last }` 或 `null` |
| `encounters.tables()` | 解析後的表（複本；介面除錯用） |

## 驗收測試

`engine/tests/pending/M4-encounters.test.ts`（測試資料：在魔都迷途的世界包上加 `e_` 開頭的大堂、樓層與一段 `via: '電梯'` 的連結、一段沒有 `via` 的；測試的偶遇表）：

- 機率 1 的電梯表：坐電梯的移動一定有 `encounter_happened`、事實是條目的文字；走沒有 `via` 的路不擲；機率 0 不擲。
- 一次移動最多一則（兩段都會中時只有第一段）。
- 萃取的到達（`arrive`）不擲；撤銷那次移動不擲；重播（`saveAndLoad`、`eachBranchReplays`）結果一樣，不再擲。
- 條件：時段、`once`、`cooldown`、`on.to`（終點在某一區裡）。
- `{npc}` 換成名稱；短場景進入「偶遇」模式（參與者是那個人、鉤子進判定摘要、正文的 prompt 有 100–300 字的篇幅）；下一輪結束。
- 安靜的一輪（`runTravel`）：小插曲寫進系統紀錄、不呼叫正文；短場景改寫正文。
- 同一個種子、同樣的操作，抽到的條目相同（確定性）。
- `checkData` 抓得到壞資料；沒有資料時不擲。
