# M6-phone

- 交給：lic-feature（題材模組）
- 目標：手機的訊息、通訊錄、NPC 主動傳訊息：聯絡人；傳訊息（手機訊息的遠端場景，傳出的話經過意圖解析）；讀訊息；NPC 主動傳訊息（時機由引擎、內容在讀的那一輪由正文寫）；對話紀錄的面板；手機分頁（App 格）；記憶掛點（最近的往來）。
- 設計書出處：11 章 §1–§3、§5、§6、§8；02 章 §2.1、§2.2.1–2.2.2、§3.1；01 章 §7；12 章 §1（好感）；`dev/adr/0044-…md`（遠端場景、`input`、角標、版面）；`dev/adr/0045-M6手機與商店的模組設計取捨.md` §1–§4、§9、§10；`dev/work/M6-overview.md` §3.1、決定 D1–D6、D13、D14
- 層：題材（`engine/src/modules/common/phone/`）
- 前置：M6-core（`SceneModeDef.remote`、`SceneModeDef.input`、`CommandHandler.input`、`PanelDef.badge`、`TabDef.layout`）。
- 可以改的路徑：
  - `engine/src/modules/common/phone/**`（新）
  - `engine/tests/`（把 `engine/tests/pending/M6-phone.test.ts` 移到 `engine/tests/M6-phone.test.ts`）
  - `dev/invariants.md`（INV-73 的模組部分、INV-75 完成時移到上表）
- 可以用的介面：`kernel/index.ts`（含 `formatWorldTime`、`clipText`、`echo`）；查詢 `core.people.find`、`core.people.label`、`relations.get`（可選：沒有載入時好感當 0）；`ctx.scene`（`enter`、`exit`、`current`、`blocked`）；`ctx.state.narrative`（讀那一輪的正文，唯讀）。
- 不可以做的事：
  - 不 import 其他模組；不改 `modules/common/index.ts`（登錄由 M6-wiring 做）。
  - 不做回覆排程器、群組、平台私訊、通知中心、相簿、手機鎖（ADR 0045）；不檢查手機這件物品（決定 D13）。
  - 不自己送 `add_calendar_entry`、`spend`：訊息裡的約定與轉帳由意圖解析照提示詞送。
  - 不限制聊天中的指令（`SceneModeDef.commands` 不寫；決定 D14）。
  - prompt 不寫真實的通訊軟體名稱（寫「訊息」「手機」）。
- 驗收測試：`engine/tests/pending/M6-phone.test.ts` 全部通過；`npm test`、`npm run typecheck` 不變紅。
- 完成時回報：改了哪些檔、測試結果、和這張單不一樣的地方。

## 1. 資料

```typescript
/** world.modules.phone */
export interface PhoneData {
  /** NPC 主動傳訊息（11 §5）；省略時不主動傳 */
  proactive?: {
    /** 一個聯絡人一天大約傳幾次（0–24） */
    perDay: number
    /** 好感至少多少才會主動傳（relations 的 affinity；沒有載入 relations 時當 0；預設 0） */
    minAffinity?: number
    /** 清醒時段 [起, 迄) 的整點（0–24，起 < 迄；預設 [9, 23]） */
    hours?: [number, number]
    /** 傳訊息的理由（隨機挑一個，給正文寫內容的方向；預設 ['閒聊近況']） */
    reasons?: string[]
  }
  /** 個別聯絡人的覆蓋：人物 id → 一天幾次、理由 */
  people?: Record<string, { perDay?: number; reasons?: string[] }>
}

/** world.start.modules.phone */
export interface PhoneStart { contacts: string[] }
```

`checkData`（每一條問題寫出有問題的 id 或欄位）：`perDay` 是 0–24 的數；`minAffinity` 是 −100–100；`hours` 是兩個 0–24 的整數、起 < 迄；`reasons` 是非空字串的清單；`people` 的鍵與開局的 `contacts` 是世界包的人物（`world.characters`）。

## 2. 狀態、查詢

```typescript
export interface PhoneState {
  contacts: string[]
  /** 往來：一輪一筆（那一輪的正文就是對方的訊息，ADR 0045 §1）；依時間 */
  log: { with: string; turn: number; at: GameTime; text?: string }[]
  /** 還沒讀的訊息：誰、理由、時間（內容在讀的那一輪由正文寫，ADR 0045 §4） */
  inbox: { from: string; reason: string; at: GameTime }[]
}
```

`initState`：`contacts` 是開局資料裡存在的人物（去重、照順序）；`log`、`inbox` 空的。

| 查詢 | 回傳 |
|---|---|
| `phone.contacts()` | 聯絡人 id（複本） |
| `phone.isContact(id)` | 布林 |
| `phone.unread(id?)` | 未讀則數（省略：全部） |
| `phone.chatting()` | 正在傳訊息的對象 id（在 `phone_chat` 裡時），否則 `null` |

對方的話：`log` 的一筆對到 `ctx.state.narrative` 裡同一輪（`turn` 相同）的 `body`。面板、記憶掛點都這樣拿（`bodyOf(ctx, turn)`：找不到時空字串）。

## 3. 場景模式 `phone_chat`

```typescript
{
  id: 'phone_chat',
  label: '手機訊息',
  enter: 'player',
  remote: true,
  input: 'send_message',
  length: { min: 10, max: 300 },
  prompt: [/* §8 的三段 */],
  turn(ctx) { /* 這一輪沒有傳也沒有讀（log 的最後一筆不是這一輪）→ ctx.scene.exit('放下了手機') */ },
}
```

參與者是對方（`participants: [人物 id]`），框架把她當遠端的人（不在場、狀態區另列、紀要標 `remote`、記憶照在場打分；ADR 0044 §1）。

## 4. 指令

| 指令 | 層 | 來源 | 參數 | 說明 |
|---|---|---|---|---|
| `send_message` | L1 | `['ui']` | `with`（人物 id 或名字；省略：正在傳訊息的對象）、`text` | `input: 'text'`；`label` 傳訊息 |
| `read_messages` | L1 | `['ui', 'intent']` | `with`（省略：最早的未讀） | `label` 看訊息 |
| `add_contact` | L2 | `['intent', 'extraction', 'system']` | `person` | `label` 加聯絡人 |
| `npc_message` | L2 | `['extraction', 'system', 'director']` | `from`、`reason` | `label` 傳來訊息 |

### 4.1 `send_message`

- `validate`：
  - `text` 去頭尾空白後是空的 →「訊息是空的」；超過 500 字截到 500（`clipText`，`severity: 'clamp'`）。
  - 對象：`with` 照聯絡人找（id；否則 `core.people.find` 的結果裡是聯絡人的那一位）；省略時用 `phone.chatting()`；都沒有 →「要寫傳給誰」；不是聯絡人 →「還沒有〈名字〉的聯絡方式」。
  - 在別的場景模式裡（`ctx.scene.current` 有值、不是 `phone_chat`）→「現在不方便看手機（〈場景名稱〉中）」。
  - 驗證後把 `with` 換成人物 id（`severity: 'clamp'` 的 `fixed`，和 `add_calendar_entry` 的換算一樣）。
- `resolve`：
  1. 不在和這個人的 `phone_chat` 裡 → `ctx.scene.enter('phone_chat', { participants: [id] })`（在和別人的聊天裡時 kernel 會先結束那一個）。
  2. `message_sent { with, text }`；事實「傳訊息給〈名字〉」。
  3. 這個人有未讀：`messages_read { with, items }`，鉤子（§4.2 的寫法）。

### 4.2 `read_messages`

- `validate`：`with` 照聯絡人找（同上）；省略時取 `inbox` 最早的那一位；沒有未讀 →「沒有未讀的訊息」；指定的人沒有未讀 →「〈名字〉沒有新訊息」；在別的場景模式裡同上。
- `resolve`：進入和這個人的 `phone_chat`（同上）；`messages_read { with, items }`（那個人的全部未讀）；事實「看了〈名字〉傳來的 N 則訊息」；鉤子「〈名字〉傳來、主角現在才看的訊息：『理由』（時間）、『理由』（時間）——照這些理由先寫出這幾則訊息的內容」。

### 4.3 `add_contact`

- `validate`：`person` 用 `core.people.find`（恰好一位；沒有 →「不認得〈名字〉」；好幾位 →「〈名字〉有好幾位，要寫 id」）；已經是聯絡人 →「〈名字〉已經在聯絡人裡」。
- `resolve`：`contact_added { person }`；事實「加了〈名字〉的聯絡方式」。可以撤銷（AI 提出的）：`contact_removed`。

### 4.4 `npc_message`

- `validate`：`from` 是聯絡人（找法同 `send_message`；不是 →「〈名字〉不在聯絡人裡」）；`reason` 非空、截到 60 字；那個人已經有 3 則未讀 →「〈名字〉已經有 3 則沒讀的訊息」。
- `resolve`：`message_queued { from, reason }`（`at` 是現在）；事實「〈名字〉傳來訊息（還沒看）」。不能撤銷（之後會讀，撤銷要連動）。

## 5. tick：主動傳訊息（`hour`）

- 沒有 `proactive` 或 `perDay` 是 0 的人跳過。
- 這次推進（`span`）裡清醒時段內的整點數 `h`（整點 `T` 在 `(span.from, span.to]`、`T` 的時刻在 `hours` 內）；`h` 是 0 時不擲。
- 依 `contacts` 的順序，每個符合的人（沒有未讀、不是正在傳訊息的對象、好感 ≥ `minAffinity`；好感是 `relations.get(id)?.affinity`，沒有資料或沒有載入 relations 時當 0）擲 `ctx.rng.chance(min(1, perDay × h / (迄 − 起)))`；中的人裡用 `ctx.rng.pick` 取一位（一次推進最多一則，INV-75）。
- 理由：`people[id].reasons` → `proactive.reasons` → `['閒聊近況']`，`ctx.rng.pick`。
- 發 `message_queued { from, reason }`（tick 是系統，不經過 `npc_message` 的驗證也照同樣的上限）；事實「〈名字〉傳來訊息（還沒看）」。

## 6. 事件

| 事件 | payload | 摘要 | 撤銷 |
|---|---|---|---|
| `contact_added` | `{ person }` | 「加了〈名字〉的聯絡方式」 | `contact_removed` |
| `contact_removed` | `{ person }` | 不顯示 | — |
| `message_sent` | `{ with, text }` | 「傳訊息給〈名字〉：〈前 20 字〉」 | 不能 |
| `messages_read` | `{ with, items }` | 「看了〈名字〉的 N 則訊息」 | 不能 |
| `message_queued` | `{ from, reason, at }` | 「〈名字〉傳來訊息」 | 不能 |

- `message_sent`、`messages_read` 的 reducer 都在 `log` 記一筆 `{ with, turn: e.turn, at: e.time }`（`message_sent` 帶 `text`）；`log` 最後一筆已經是同一輪、同一個人時併成一筆（有 `text` 的留 `text`）。`messages_read` 把那個人的未讀從 `inbox` 拿掉。
- `log` 的上限：每個人保留最後 100 筆（結構的安全網）。

## 7. 面板、狀態欄、分頁

- 分頁：宣告 `{ id: 'phone', title: '手機', icon: 'phone', order: 30, layout: 'apps' }`。
- 狀態欄群組 `phone.unread`（分頁 `phone`、`order` 10、`icon: 'message'`、`panel: 'phone.messages'`）：有未讀時每個人一項「〈名字〉：N 則未讀」；沒有時 `null`。
- 面板 `phone.messages`（訊息 App；`scope: 'game'`、分頁 `phone`、`icon: 'message'`、`order` 10；`when`：有聯絡人；`badge`：全部未讀則數）：
  - 每個聯絡人一節（有未讀的在前、依最早的未讀；其他依最後一次往來新到舊；沒有往來的照聯絡人順序）；節的 `note`：「N 則未讀」或最後一次往來的時間；沒有未讀的節 `collapsed`。
  - 每一節：最後 3 輪往來（每輪一列：`label` 時間、`text`「你：〈前 60 字〉」或「（讀了訊息）」、`sub` 那一輪正文的前 80 字），最後一列放按鈕：「傳訊息」（`send_message { with }`，`ask { param: 'text', label: '傳給〈名字〉的訊息', kind: 'text' }`）、有未讀時「看訊息」（`read_messages { with }`）。
- 面板 `phone.thread`（人物對話框的一頁：`scope: 'person'`、分頁 `phone`、`title` 訊息；`when`：`subject` 不是 `pc`、是聯絡人或有往來；`badge`：那個人的未讀）：最後 20 輪往來（同上的列）＋按鈕（不是聯絡人時沒有按鈕，`note`「沒有聯絡方式」）。

## 8. prompt、萃取提示

- 狀態片段 `phone.state`（`placement: 'state'`、`tasks: ['narration', 'intent']`）：有未讀時「手機：〈名字〉傳來 N 則訊息還沒看」；意圖解析另外加「手機的聯絡人：〈名字〉、……」（最多 20 個）。都沒有時 `null`。
- `phone_chat` 的三段（`placement: 'state'`，對象的名字用 `core.people.label`）：
  - 意圖解析：「現在在用手機傳訊息給〈名字〉：玩家的話是傳給〈名字〉的訊息，不是當面說的話；主角不在〈名字〉身邊。訊息裡約好的事記進行事曆（add_calendar_entry，title 寫和〈名字〉做什麼）；說要轉給〈名字〉的錢用 spend（to 寫〈名字〉）；訊息裡說要去做的事（例：我現在過去）不是現在做，不送移動或其他行動。傳訊息這件事已經記下，不要再送。」
  - 正文：「這一段是手機訊息：只寫〈名字〉傳來的訊息，一行一則，格式「〈名字〉：內容」；不寫旁白、場景與主角的動作，也不重複主角傳的話。〈名字〉照自己現在的處境、心情與和主角的關係回：可以馬上回、只回一兩句，也可以只寫一行（已讀）或（沒有回覆）。判定摘要裡主角現在才看的訊息先寫。」
  - 萃取：「這一段是手機訊息：〈名字〉不在主角身邊（人物標籤 remote）；主角的位置與時間照舊，不寫移動。」
- 萃取提示（`extraction`，`segment: 'events'`）：「正文寫主角和某人交換了聯絡方式 → add_contact」「正文寫某人傳訊息或打電話來、主角還沒看 → npc_message（from、reason 一句話）」。
- 指令的 `description` 寫給意圖解析與萃取看（`read_messages`：玩家說要看手機、看誰傳來的訊息）。

## 9. 記憶掛點 `phone.recent`（02 §2.1「最近訊息」、§3.1）

- `tasks`：`['narration']`；`collect(ctx, q)`：`q.present` 與 `q.mentioned` 裡有往來的人，各一段：
  - `id`：`phone:<人物 id>:<最後一輪>`；`kind`：`message`；`importance`：3；`time`：最後一筆的 `at`；`entities`：`[人物 id]`；`reasons`：`['手機訊息']`。
  - `text`：「和〈名字〉的手機訊息（〈第一筆的時間〉起）：」＋最後 3 輪，每輪「主角：〈text〉」（有才寫）與那一輪正文（前 200 字）；全文截到 600 字。
  - `coveredBy`：`['turn:<最後一輪>']`（最後一輪的正文已經在最近正文裡時不送）。

## 驗收（`engine/tests/pending/M6-phone.test.ts`）

- 開局聯絡人（不存在的 id 拿掉）；`checkData`；分頁 `phone` 是 App 格。
- 「傳訊息」按鈕（`runStaged`，沒打字）：意圖解析看到那句話、送的 `add_calendar_entry` 成立（附錄 C 驗證一）；進入遠端的 `phone_chat`；`log` 有那句話；正文 prompt 有聊天的提示詞與遠端的人物；紀要標 `remote`。
- 聊天中打字＝下一則；按地點動作或移動（沒有傳訊息）的一輪自動結束聊天；按「結束」也可以。
- 不是聯絡人、空的訊息、別的場景模式中 → 被拒絕。
- `npc_message`（系統）→ 未讀、角標、狀態欄群組；`read_messages` → 進入聊天、鉤子有理由、未讀清空、`log` 有一筆（沒有 `text`）；上限 3 則；不是聯絡人被拒絕；萃取可以送、意圖解析不行。
- tick：機率改成 1 → 一次推進一則；好感不夠、已經有未讀、正在聊的人不傳；同一個種子結果相同。
- `add_contact`：意圖解析與萃取可以；重複、不認得被拒絕；撤銷。
- 對話紀錄的面板（遊戲與人物對話框）；記憶掛點（對象在場時有「和〈名字〉的手機訊息」、最後一輪被最近正文蓋掉）。
- 存讀檔、每個分支都能重播。

## 修正批（2026-12-22，M6 審查與白箱之後；使用者決定照建議）

依據：`dev/reviews/review-2026-12-21-M6.md` 必修-2、建議-3、建議-4；`dev/reviews/whitebox-2026-12-21-M6.md`「萃取重記 `npc_message`」。設計書已同步（11 章 §3.2、§3.5、§5.2、§8.1）。和上面各節不一致時以這一節為準。

| 項目 | 改成 |
|---|---|
| 必修-2 按鈕送出的第一則，意圖解析看不到手機的提示（§8 的 `phone_chat` 片段只在聊天中出現） | `phone.contacts`（有聯絡人時一直都在的意圖解析片段）在名單後面加通則：「已經用介面做的事」裡的「傳訊息：……」是主角用手機傳給對方的話；傳訊息本身已經記下；訊息裡約好的事照常記進行事曆；說要去做的事不是現在做；主角不在對方身邊。框架另有一句通則（`M6-core` 修正批） |
| 萃取重記主動傳訊息（白箱 T18、T21：未讀從 1 變 2） | 萃取提示 `phone.incoming` 加：「判定摘要已經寫了某人傳來訊息（還沒看）的，是遊戲記的，不要再送 npc_message」 |
| 建議-4 記憶掛點的時間 | §9 的「〈第一筆的時間〉起」改成這 3 輪的第一筆的時間（不是整段往來的第一筆） |
| 建議-3 `M6-stage` 驗證二 | 加 `expect(r.brief.participants).toContain(周以寧)`（引擎依 D15 算的在場）；`record.characters` 的斷言留著，註解寫明只是確認萃取的標籤有記下 |

測試：`engine/tests/M6-phone.test.ts` 補「不在聊天中用 `runStaged` 送 `send_message`，那一輪的意圖解析 prompt 含通則」；`M6-stage.test.ts` 照建議-3。
