# M7-social

> 草稿（2026-12-22）。`dev/work/M7-overview.md` §8 決定之後才開工。兩段提示詞的字句以「試寫」（`M7-whitebox` 第一段）的結果為準。

- 交給：lic-feature
- 目標：新的題材模組 `social`：主角的秘密（誰知道、知道多少）、圈子的風評、送給正文與萃取的提示詞、兩個檢視面板與手動修正、低機率的傳聞鉤子。
- 設計書出處：12 章 §2–§5；02 章 §3.3；`dev/adr/0047-M7社會網絡的模組設計取捨.md`、`dev/adr/0046-…md` §1；`dev/work/M7-overview.md` §3
- 層：題材模組（`engine/src/modules/common/social/`）
- 前置：`M7-core`（`instant`）。
- 可以改的路徑：
  - `engine/src/modules/common/social/`（新資料夾）：`index.ts`、`types.ts`、`data.ts`、`commands.ts`、`events.ts`、`present.ts`、`ticks.ts`
  - `engine/tests/M7-social.test.ts`（從 pending 移過來）
- 可以用的介面：`ctx.entities`（找人物）、查詢 `core.people.label`、`npc_removed` 事件、`CommandHandler.instant`、`PanelDef`、`ExtractionHint`、`TickHandler`。照 `engine/src/modules/common/phone/` 的檔案切法與寫法。
- 不可以做的事：
  - 不 import 別的模組；不寫世界觀名詞（四季國際、滬海、直播工作室、周以寧……，`tests/layers.test.ts`）。
  - 不登錄進 `modules/common/index.ts` 與世界的模組清單（`M7-wiring`）。
  - 不用 `MemoryHook.filter`；不刪改別的提示詞素材。
  - 不做曝光數值、傳播公式、嚴重度、證據物件、身分物件、人物之間的人脈圖、NPC 自己的秘密。
  - 不改別的模組的狀態：不扣好感、不加壓力（那些由正文與萃取用既有的指令記）。
  - 不加「公開秘密」「坦白」之類替主角決定的指令。
  - 程式不判斷「這是不是秘密」「重不重複」：只比對完全相同的文字（使用者 2026-12-17：限制寫提示詞）。
- 驗收測試：`engine/tests/pending/M7-social.test.ts`（決定之後再寫）；`tests/layers.test.ts`、`npm run typecheck` 通過。
- 完成時回報：改了哪些檔、測試結果、和這張單不一樣的地方。

## 1. 資料

```typescript
// types.ts
export const SOCIAL_ID = 'social'
export type Level = 'knows' | 'partial' | 'unaware'
export const LEVEL_LABEL: Record<Level, string> = { knows: '知道', partial: '聽說／起疑', unaware: '不知道' }

export interface Known { level: Level; note?: string }
export interface Secret { id: string; text: string; known: Record<string, Known> }
export interface SocialState { secrets: Secret[]; repute: Record<string, string> }

export const TEXT_MAX = 60      // 秘密、風評
export const NOTE_MAX = 40      // 說明
export const CIRCLE_MAX = 20    // 圈子的名字
export const PROMPT_SECRETS = 12  // 送進提示詞的秘密：最近記的幾條
export const PROMPT_PEOPLE = 6    // 每一條、每一檔最多列幾個人，其他寫「等 N 人」

// world.modules.social
export interface SocialData {
  /** 這個世界常見的圈子（名字）：給萃取用同一個寫法，也是面板上可以改寫風評的列 */
  circles?: string[]
  /** 傳聞鉤子：每天的機率（0–1；省略或 0 就是關掉） */
  rumorPerDay?: number
}
// world.start.modules.social
export interface SocialStart {
  secrets?: { text: string; known?: Record<string, { level: Level; note?: string }> }[]
  repute?: Record<string, string>
}
```

- 秘密的 id：`s1`、`s2`……，取現有最大號加一（撤銷與結束之後也不和現有的重複就好）。
- `checkData`：格式錯的回報一句（圈子不是字串、機率不在 0–1、開局的人物不存在、`level` 不是三檔）；執行時對錯的資料容忍（略過）。
- 舊存檔：沒有這個模組的狀態時由 `initState` 補開局的資料（既有的行為，不用寫程式）。內建開局沒有秘密，所以舊存檔讀進來是空的。
- 主角（`pc`）不能是 `known` 的鍵。

## 2. 指令

三個都是 `tier: 2`、`sources: ['ui', 'extraction', 'system', 'director']`、`instant: true`、label 給人看。意圖解析不用：玩家說的話正文與萃取都看得到。

| 指令 | 參數 | 做什麼 |
|---|---|---|
| `note_secret`（秘密） | `secret`: 既有的寫 id（例：s1），新的寫一句話；`text`: 改寫這一條（情況變了才寫）；`person`: 誰，人物 id 或名字；`level`: 知道、聽說、起疑、不知道；`note`: 一句話，他怎麼知道的、聽到的版本、主角跟他的說法、手上有什麼證據 | 見下 |
| `end_secret`（不再是秘密） | `secret`: id | 移除這一條 |
| `set_repute`（風評） | `circle`: 圈子的名字；`note`: 那裡怎麼說主角，一句話；空白＝沒有人在談了 | 設定或移除 |

`note_secret` 的判定：

1. `secret` 是現有的 id（去空白、大小寫不分），或和現有某一條的文字完全相同 → 那一條；其他 → 新的一條（看起來像 id 但不存在的，`s99`，拒絕：「沒有這一條秘密」）。
2. 有 `text` → 改寫；和原本相同就略過。
3. 有 `person` → 記他知道多少。`level` 認「知道」「聽說」「起疑」「懷疑」「不知道」與三個英文值；沒寫當「知道」；認不得就拒絕。人物用 `ctx.entities.find('npc', …)`；找不到拒絕（「沒有這個人」）；是主角拒絕。
   - `unaware` 而且沒有 `note` → 等於把這個人從這一條拿掉（預設就是不知道）。
   - 沒有寫 `note` 時保留原本的說明；`level` 與 `note` 都沒變就不發事件。
4. 一次可以同時建立並寫一個人；同一輪建立之後再寫別人，用同一句話就會對到。
5. 什麼都沒變 → 不發事件，也不算被拒絕。

文字去頭尾空白、壓成一行、超過長度截斷。不寫 `out.facts`、`out.hooks`（`instant` 的限制；秘密不進紀要的事實，正文本身已經是紀錄）。

## 3. 事件

| 事件 | payload | 摘要（本輪狀態變化） | 撤銷 |
|---|---|---|---|
| `secret_noted` | `{ id, text, previous? }` | 「秘密：〈text〉」／改寫時「秘密改成：〈text〉」 | 新的 → 移除；改寫 → 改回 |
| `secret_known` | `{ id, npc, level, note?, previous? }`（`previous` 是原本的 `Known`，沒有就不寫） | 「〈人名〉知道了：〈text〉」「〈人名〉聽說或起疑：〈text〉」「〈人名〉不知道：〈text〉」＋（〈note〉） | 改回 `previous` |
| `secret_ended` | `{ secret, index }`（整條，撤銷時放回原位） | 「不再是秘密：〈text〉」 | 放回 |
| `repute_set` | `{ circle, note, previous? }` | 「〈circle〉怎麼說你：〈note〉」；移除時「〈circle〉沒有人在談你了」 | 改回 |
| `social_person_cleared` | `{ npc }` | 不顯示、不能撤銷 | — |
| `rumor_stirred` | `{ secret }` 或 `{ circle }` | 隱藏（只給除錯看鉤子從哪來） | — |

- `secret_known` 的 `importance` 是 4（02 §2.2.1：身分曝光至少 4）。
- `canUndo`：那一條還在，而且現在的值就是這個事件寫下的（後來玩家手動改過就不能撤銷）。
- 訂閱 `npc_removed`（撤銷新人物）→ `social_person_cleared`，照 `relations` 的寫法。

## 4. 傳聞鉤子（`ticks.ts`）

- `interval: 'day'`。`rumorPerDay` 是 0 或沒寫 → 什麼都不做。
- 候選：有任何人 `knows` 或 `partial` 的秘密，加上有內容的風評。沒有候選 → 什麼都不做。
- 過了 n 天擲一次：機率 `1 − (1 − p)^n`。中了從候選挑一個，發 `rumor_stirred`，寫一句到 `out.hooks`：
  - 秘密：「可能有人在傳「〈text〉」這件事（知道的人：〈名字〉）。這一輪可以寫有人提起、試探，或主角察覺氣氛不對；接不上就不寫。」
  - 風評：「〈circle〉可能又有人談起主角：〈note〉。這一輪可以寫主角聽到或感覺到；接不上就不寫。」
- 不改秘密與風評。誰因此知道了，由正文寫、萃取記。

## 5. 提示詞（`present.ts`）

### 5.1 固定的通則：`social.rules`（`placement: 'setting'`，只給正文，標題「誰知道什麼」）

```
人物只照這些說話和行動：他在場時發生的事、別人告訴過他的事、他看得到的東西。
- 給你的事實、前情與記憶，是主角這邊知道的事。紀要開頭標著當時在場的人；沒在場、也沒有人告訴他的，他就不知道。
- 「主角的秘密」每一條寫著有誰知道；沒寫到的人都不知道，照他以為的情況和主角相處。
- 看得到的跡象（東西、衣著、對不上的時間、電話裡的聲音）可以讓他好奇、多問一句；能猜到哪裡，看他看到了多少。
- 聽說或起疑的人，照括號裡他知道的版本反應。
- 玩家沒有說要坦白時，主角守著秘密；玩家說了謊話，就照那個說法演。
- 有人在這一輪發現了，寫清楚他看到或聽到什麼才發現的。
```

一直都在（和有沒有秘密無關），內容固定，前段快取不會失效。

### 5.2 秘密與風評：`social.state`（`placement: 'state'`，只給正文，標題「主角的秘密」）

```
（沒寫到的人都不知道）
- 林夏在星橋直播工作室當直播助理。知道：方若瑜（面試她的人）；不知道：周以寧（林夏跟她說在公司做行政）
- 林夏向阿Ken借了兩百元。知道：阿Ken
大家怎麼說主角：
- 四季國際中心：都在猜 15 樓新來的女孩做什麼工作
```

- 沒有秘密也沒有風評時整段不出現。只有其中一種時只寫那一種。
- 秘密取最近記的 `PROMPT_SECRETS` 條，照記下的順序；每一檔最多 `PROMPT_PEOPLE` 人，知道 → 聽說／起疑 → 不知道；沒有人的檔不寫。
- 不限場景模式：手機的遠端場景照樣在。

### 5.3 給萃取：`social.state.extraction`（`placement: 'state'`，`tasks: ['extraction']`，標題「已經記下的秘密與風評」）

```
- [s1] 林夏在星橋直播工作室當直播助理。知道：方若瑜（面試她的人）；不知道：周以寧（林夏跟她說在公司做行政）
- 四季國際中心的風評：都在猜 15 樓新來的女孩做什麼工作
已經列出的不要再記；程度或說法變了才用同一個 id 記。
常用的圈子：四季國際中心、15 樓的直播圈
```

條數與 5.2 相同（AI 看不到的它會再記一次，所以兩段一定要列同一批）。沒有任何紀錄時只留最後一行；世界包沒有圈子時那行也不寫。

### 5.4 萃取的提示（`extraction`）

事件一段（`segment` 省略）：

```
主角的秘密：主角瞞著某些人、被知道會有後果的事（身分、工作、關係、錢）。這一輪主角開始瞞一件新的事、或有人新知道、聽說、起疑，才用 note_secret 記，一個人一筆；主角對某個人說了別的說法，記成 level 不知道、note 寫那個說法。
一般的心情、沒有刻意瞞的事、別人自己的秘密都不記在這裡。大家都知道了、或事情已經結束，用 end_secret。
set_repute 只在正文寫到一群人在談主角時用，一個人的看法不算。
多數時候這一輪沒有要記的，就不用這三個指令。
```

人物一段（`segment: 'people'`）：

```
某個人知不知道主角的秘密、信了主角的什麼說法，由別的欄位記，不寫進 npcNotes。
```

## 6. 面板

分頁 `social`（人際）：`relations` 已經宣告；這個模組也宣告同一個 id 與標題（同 id 以先載入的為準）。

**遊戲面板 `social.secrets`「秘密與風評」**（`scope: 'game'`，`tab: 'social'`，圖示用既有的）

- 節「你的秘密」：一條一列，`text` 是秘密，`sub` 是「知道：……；聽說／起疑：……；不知道：……」（沒有人時「沒有別人知道」）。按鈕「改寫」（`ask` 問 `text`，帶 `secret`，`value` 填原文）、「不再是秘密」（`end_secret`）。最後一列按鈕「記一條秘密」（`ask` 問 `secret`）。
- 節「大家怎麼說你」：世界包的圈子加上已經有風評的圈子，一個一列；沒有內容的淡色寫「還沒有人談起」。按鈕「改寫」（`ask` 問 `note`，帶 `circle`，`value` 填原文）、有內容時「拿掉」。世界包沒有圈子、也沒有風評時整節不列。

**人物面板 `social.person`「他知道的事」**（`scope: 'person'`，`tab: 'social'`；主角與沒有任何秘密時不顯示）

- 每一條秘密一列：`label` 是程度、`text` 是秘密、`sub` 是說明。按鈕是另外兩個程度，加上「改說明」（`ask` 問 `note`，帶原本的程度，`value` 填原文）。

按鈕全部是 `instant` 的指令，按了立刻生效。面板顯示全部紀錄，包括主角還沒察覺的（D7）。

## 7. 查詢

`social.secrets` → 複本；`social.knows(npcId, secretId)` → 程度。M7 沒有讀者，只給之後的模組與測試用。

## 驗收測試要驗的（決定之後寫）

- 建立、改寫、記誰知道、結束、風評；同一句話不會建兩條；`s99` 被拒絕；不存在的人、主角被拒絕；`unaware` 沒有說明＝拿掉。
- 撤銷每一種；玩家手動改過之後，萃取那一筆不能撤銷；撤銷新人物時他的紀錄清掉。
- 正文的提示詞：有秘密時有清單、寫著誰知道；空的時候沒有標題；通則一直在、在前段；意圖解析看不到兩段。
- 萃取的提示詞：帶 id 的清單、「不要再記」、圈子；兩段列的是同一批秘密（超過 12 條時）。
- 拆成多個請求的萃取：人物一段有「不寫進 npcNotes」。
- 傳聞鉤子：沒有別人知道 → 永遠不觸發；機率 1 → 過一天有一句鉤子、秘密與風評不變；機率 0 → 不擲骰。
- 不影響判定：同一個狀態只改秘密與風評的內容，不擲骰的指令判定結果相同；模組沒有驗證規則、不送後續指令。
- 面板：按鈕都是 `instant`；`runInstant` 改了程度，下一輪正文的提示詞就是新的。
- 對抗性回應：`level` 亂寫、`person` 是物件、`note` 五千字、`secret` 空白 → 不丟錯，拒絕或截斷。
- 存檔讀檔、每個分支重播一致。
