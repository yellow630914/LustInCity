# M3-relations

- 交給：lic-feature
- 目標：主角和人物的關係：好感（affinity）、信任（trust）兩個數值與一句態度（attitude）；籌碼（leverage）由貢獻點衍生。寫成題材模組 `relations`。
- 設計書出處：12 章 §1（不含 `knownIdentities`、`knownFacts`、`history`、`status`，那些是 `social` 與人物事實）；03 章 §2（人際群組，預設摺疊）、§7；06 章 §5.5（私人借款 → 籌碼）；`dev/adr/0031-M3生活基盤的模組設計取捨.md` §14；`dev/work/M3-overview.md` §3.5
- 層：題材模組（`engine/src/modules/common/relations/`）
- 前置：`M3-core`（`ctx.gather`、`core.people` 收集 `personProfile`、面板）
- 可以改的路徑：
  - `engine/src/modules/common/relations/`（新資料夾）
  - `engine/tests/M3-relations.test.ts`（把 `engine/tests/pending/M3-relations.test.ts` 移過來）
- 可以用的介面：kernel 公開入口；`ctx.entities.find('npc', ref)`；查詢 `core.people.label`、`core.people.isProtagonist`；`core.people` 的事件 `npc_removed { npcId }`（訂閱）；`ctx.state.npcs[id].lastSeenTurn`（最後一次在場的輪次，排序用）
- 不可以做的事：
  - 不 import 別的模組；不改 `core.people`。
  - **不改 `engine/src/modules/common/index.ts`**；不改 kernel、pipeline、ui、世界包資料。
  - 一次變多少不設上限（參數說明寫一般範圍），只夾值域；態度的長度要求寫在參數說明，程式只截到安全網 300 字。
  - 沒有能直接改籌碼的指令（12 §1：衍生計算）。
- 驗收測試：`engine/tests/pending/M3-relations.test.ts` 全部通過（移到 `engine/tests/`）；`npm test`、`npm run typecheck` 不變紅。
- 完成時回報：改了哪些檔、測試結果、和這張單不一樣的地方。

## 要做的事

入口：`engine/src/modules/common/relations/index.ts` 匯出 `relationsModule`（`GameModule<RelationsState>`）、`RELATIONS_ID`、`ATTITUDE_MAX` 與本單列出的型別；驗收測試從這裡 import。

### 1. 型別與狀態

```typescript
export const RELATIONS_ID = 'relations'
export const ATTITUDE_MAX = 300   // 安全網；「60 字內」寫在參數說明

export interface Relation {
  /** −100–100 整數 */
  affinity: number
  /** −100–100 整數 */
  trust: number
  /** 對方怎麼看主角、想要什麼、主角是否依賴對方 */
  attitude?: string
}

export type RelationsState = Record<string, Relation>   // 人物 id → 關係；沒有紀錄的人是 0 / 0
```

開局：`world.start.modules.relations`：`Record<人物 id, { affinity?, trust?, attitude? }>`（夾值、人物要是世界包的角色，`checkData` 檢查）。這個模組沒有 `world.modules.relations` 資料。

### 2. 籌碼（衍生）

- 收集 `ctx.gather<{ value: number; why: string }>('leverage', npcId)`（本模組是收集者；檔頭寫明形狀；`value` 不是有限數字的略過）。
- 籌碼 = clamp(round(Σ value), 0, 100)；理由 = 每一份的 `why`。

### 3. 指令

人物參照：`ctx.entities.find('npc', ref)` 剛好一個；主角（`core.people.isProtagonist`，或 ref 是 `pc`）→ 拒絕「不能和自己建立關係」；找不到 → 拒絕「沒有這個人」；好幾個同名 → 拒絕「有好幾個〈名字〉，請用 id」。

| 指令 | 層 | 來源 | 參數（說明就是提示詞） | 驗證 | 結果 |
|---|---|---|---|---|---|
| `adjust_relation` | 2 | intent、extraction、system、director | `npc`「人物 id 或名字」、`affinity`「好感的變化（正負；一般一次 ±10 以內，重大事件 ±20）」、`trust`「信任的變化（同上）」、`reason`「一句原因（可省略）」 | 人物；`affinity`、`trust` 至少一個是有限數字（四捨五入） | 夾在 −100–100；`relation_changed` 記實際變化量；兩個都是 0 時不發事件 |
| `set_attitude` | 2 | 同上 | `npc`、`attitude`「對方現在怎麼看主角、想要什麼、主角是否依賴對方（60 字內，一句話）」 | 人物；非空字串（截到 `ATTITUDE_MAX`） | `attitude_set`；和現在一樣時不發 |

- 指令的 `label`：「關係變化」「態度」。

### 4. 事件

| 事件 | payload | 摘要 | 撤銷 |
|---|---|---|---|
| `relation_changed` | `{ npc, affinity, trust, reason? }`（實際變化量） | `周以寧：好感 +5、信任 +3`（0 的不寫；有 reason 加「（reason）」） | 反向 `relation_changed` |
| `attitude_set` | `{ npc, attitude, previous? }` | `周以寧的態度：覺得你最近怪怪的` | `attitude_set { attitude: previous }`（沒有 previous 時刪掉） |
| `relation_cleared` | `{ npc, previous }` | — | — |

- 訂閱 `npc_removed`（`id: 'relations.cleanup'`）：有紀錄 → `relation_cleared`。

### 5. 給 AI 的內容

- 貢獻點 `personProfile`（本模組貢獻；參數 npcId；值是一行字串）：有紀錄或籌碼 > 0 時 `關係：好感 20、信任 15、籌碼 5（欠她 ¥500）；她怎麼看你：把你當成好相處的室友`（代名詞用「對方」也可以；沒有態度時不寫後半）；都沒有時 null。`core.people` 會把它放進在場人物的檔案與不在場人物的記憶段。
- 萃取提示（`segment: 'people'`）：「人物對主角的好感、信任明顯改變時用 adjust_relation（幅度照參數說明）；對方怎麼看主角有了新的變化時用 set_attitude，寫一句話。」
- 不另外寫 prompt 片段（人物檔案已經帶）。

### 6. 介面

- 狀態欄群組 `relations`（標題「人際」、`icon: 'users'`、`order: 40`、`collapsed: true`）：有紀錄的人，一人一列 `{ label: 名字, text: '好感 20｜信任 15' }`；最近在場的在前（`lastSeenTurn` 大的在前，沒有的在後），再依 |好感|＋|信任| 大到小；沒有紀錄時不顯示。
- 面板 `relations.person`（`scope: 'person'`，`when: subject !== 'pc'`，標題「關係」、`icon: 'users'`）：
  - 節「關係」：`{ label: '好感', kind: 'meter', value, min: -100, max: 100 }`、`{ label: '信任', kind: 'meter', value, min: -100, max: 100 }`、`{ label: '籌碼', kind: 'meter', value, min: 0, max: 100, sub: 理由用「；」接 }`。
  - 節「對方怎麼看你」：一列 text 態度；沒有時 muted「還不清楚」。

### 7. 查詢

`get(npc)` → `{ affinity, trust, leverage, attitude? }`（沒有紀錄的人 0 / 0）；`leverage(npc)` → `{ value, why: string[] }`；`all` → `Record<id, Relation>` 複本。

## 驗收測試

`engine/tests/pending/M3-relations.test.ts`：

- 開局讀 `start.modules.relations`；沒有紀錄的人是 0 / 0。
- `adjust_relation`：不設一次的上限，只夾 −100–100；撤銷精確；用名字找人；不認得的人、主角拒絕；世界包還沒登場的角色也能有關係。
- `set_attitude`：60 字以上照記，超過 300 字才截；撤銷還原。
- 籌碼：收集別的模組的貢獻、夾在 0–100、帶理由；沒有指令能改。
- 人物檔案：正文的 prompt 在場人物有關係行。
- 撤銷新人物時關係一起清掉。
- 面板與狀態欄。
- 重播一致。
