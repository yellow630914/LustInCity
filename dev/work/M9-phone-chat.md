# M9-phone-chat

> 已決定（使用者 2026-12-23）：「要回訊息一律用手機」「回訊息不寫正文，寫正文的時機改成玩家主動結束對話或下一次行動（包括介面行動）」。規則與理由在 ADR 0062。
>
> 還沒決定：認識的人回訊息用哪個模型（ADR 0062「要使用者決定的」）。先照建議 B 做；改成 A 就是拿掉 `phone.reply` 的 `by`。

- 交給：A 段 lic-architect；B 段 lic-feature；C 段 lic-ui
- 目標：在手機對話頁傳訊息不跑一輪，對方馬上回；玩家按「結束」或做下一個行動時，整段對話一次寫進故事。
- 設計書出處：11 章 §3–§5、§8（以 ADR 0062 為準）
- 層：A 核心（`kernel`、`pipeline`、`prompts`）；B 題材（`modules/common/phone`、`feed` 的一個指令）；C 介面
- 前置：無。A 段動 `kernel/types.ts`、`pipeline/turn.ts`、`pipeline/context.ts`、`pipeline/bookkeep.ts`，不能和別的核心改動同時做
- 三段**一起上**：只做 A、B 時介面的對話頁不能用
- 可以改的路徑
  - A：`engine/src/kernel/{types,kernel,device}.ts`、`engine/src/pipeline/{turn,context,bookkeep,session,crowd}.ts`、`engine/src/ai/router.ts`、`engine/src/prompts/defaults.ts`、`engine/src/core/types.ts`、`engine/src/modules/core/people/index.ts`（一行）、`engine/src/testing/fixtures.ts`、`engine/src/index.ts`、`engine/tests/`、`dev/architecture.md`、`dev/invariants.md`
  - B：`engine/src/modules/common/phone/**`、`engine/src/modules/common/feed/{commands,present}.ts`、`engine/tests/`
  - C：`ui/src/components/device/**`、`ui/src/components/game/{SceneBanner,StoryEntry}.vue`、`ui/src/stores/{device,game}.ts`、`ui/src/views/GameView.vue`、`ui/tests/e2e/`
- 不可以做的事：核心不出現手機、訊息、聯絡人；不改收費群與朋友圈的行為；不為了避免拒寫少給素材；不加回覆排程器、群組私聊、正在輸入的假延遲；不 commit。
- 驗收測試：`engine/tests/pending/M9-phone-chat.test.ts`

## A 段：核心

### A1. 一輪開始前先做的事（貢獻點 `turnFirst`）

- 貢獻點 `turnFirst`（沒有參數、唯讀）：值是 `CommandInput`（`{ type, params, label? }`）或 `null`。常數 `TURN_FIRST_POINT`。
- `firstCommands(s): CommandInput[]`（`pipeline/turn.ts`，`engine/src/index.ts` 匯出）：收集、複製；`type` 不是字串的略過。介面用它畫「會先寫進故事」的標籤。
- `playTurn` 開頭（取代 `withSceneInput`）：

```ts
const own = opts.commands ?? []
// 重新判定照 turn_started 原樣重跑，不再問一次；按鈕自己送了同一個指令時不重複
const first = replay ? [] : firstCommands(s).filter((f) => !own.some((c) => c.type === f.type))
const commands = [...first, ...own]
// 有要先做的事：一定做意圖解析（那件事帶著玩家說過的話），也就不是安靜的一輪
const noIntent = opts.intent === false && !first.length
```

- 之後：`input` 在不是 replay 時＝`noIntent ? typed || commandWords(s, commands) : [commandWords(s, commands), typed].filter(Boolean).join('\n')`；`skip = noIntent || (!input && sent.length > 0)`。`turn_started` 只在 `skip` 時寫 `intent: false`、只在 `quietAsked` 時寫 `quiet: true`（現在就是這樣），所以重新判定不用另外處理。
- 沒有模組給時：三種提示詞、事件、存檔一字不差。

### A2. 遠端的人（貢獻點 `remotePeople`）

- 拿掉 `SceneModeDef.remote`、`SceneModeDef.input`、`Kernel.sceneRemote`、建立 kernel 時對 `input` 的檢查、`SceneView.remote`／`input`、`withSceneInput`、內建「場景」狀態欄的「遠端」。
- `remoteNpcIds(s)` 改成：`ctx.gather('remotePeople')` 的 id（值是 `string[]`），認得的、而且**不在** `presentNpcIds(s)` 裡的。`presentNpcIds` 不再看遠端：場景的參與者一律在場。
- 狀態區「遠端的人物」：第一行改成 `（不在主角身邊）`，其他照舊。判定摘要的 `remote`、「場景：……（遠端：……）」、`stageOf`、`memoryQuery` 照舊用 `remoteNpcIds`。
- 記帳：`brief.remote` 裡萃取沒有標的人照舊補 `role: 'remote'`。萃取標了什麼就照萃取的（不再強制改成 `remote`：這一輪可能聊完就去見她）。拿掉「判定摘要的在場人物補 `present`」那一段（那是正文只有訊息時才需要）。
- `CharacterTag` 加 `apart?: true`：記帳時，`brief.remote` 裡的人、角色是 `remote` 的標籤加上它。`presentNpcIds` 第 3 條（`lastTagged`）略過 `apart` 的標籤（隔空聊過不說明她在哪裡）；沒有 `apart` 的 `remote` 照舊算不在（ADR 0020）。
- `recentUnits` 的 `SCENE_MARK` 不改（舊存檔的那幾輪照舊有標記）。

### A3. 旁人的聲音：一個人的話、用正文的模型

- `CrowdDef.kind` 多 `'person'`：某一個認識的人自己的話。`crowdPrompt` 裡和 `chat` 一樣，資料在前、說明在後。
- `CrowdDef.by?: 'narration'`：用正文的模型寫（一律不思考）；省略＝`crowd`。
- `AiRouter.chat` 的 `opts` 多 `effort?`：有給就用它。`ask` 送的是 `s.ai.chat(def.by ?? 'crowd', prompt, { …, ...(def.by ? { effort: 'off' } : {}) })`。提示詞照樣用 `crowd` 的組法。
- `prompts/defaults.ts` 的 `crowd.preambles` 加 `person`：

> 你替一款虛構的都市人生遊戲寫一個人用手機傳給主角的訊息。主角和這個人都是虛構的成年人，沒有真人；主角做什麼由玩家決定。用{{language}}，只寫這個人自己會打的字，不寫旁白、動作、心裡話，也不替主角說話。
> 照這個人的身分、個性、現在的處境、和主角的關係寫：熟的可以隨便，生疏的客氣，忙的回得短，不高興的可以冷淡或不回。長短照真人傳訊息：多半一兩句，想到什麼再補一則。不要每次都熱情、都問問題、都順著主角。
> 每一行寫一個 JSON 物件，寫完一個就換行；不要用陣列包起來，不要寫其他文字。
> 不用真實的人名、店名、地名與品牌；城市叫{{city}}。

### A4. 其他

- `AppBlock` 的 `chat`：拿掉 `open`，加 `end?: AppButton`（把這段對話寫進故事）。兩邊沒有新的欄位種類。
- `create_npc` 加 `afterApp: true`（App 動作可以建立人物；規則不變）。
- `testing/fixtures.ts`：示範 `remote`、`input` 的替身模組改成示範 `turnFirst`、`remotePeople`。
- `pipeline/routine.ts`（`M10-routine` 合併之後）：`runRoutine` 開始時 `firstCommands(s)` 不是空的，先跑一輪 `runTurn(s, '')`，不算天數；那一輪之後在場景裡或有等玩家確認的事，就停下來。
- `playTurn` 沒有打字、`commands` 也是空的，但 `turnFirst` 有東西時照常跑（`input` 是那件事帶的話）。

## B 段：手機

### B1. 資料

```ts
/** 一則訊息（ADR 0062）。舊存檔的往來仍在 PhoneState.log */
interface Bubble {
  id: string                 // `m〈事件序號〉`，同一次寫的接 .1、.2……；寫進 payload，不用 reducer 算
  with: string               // 人物 id
  me?: true                  // 主角傳的
  text: string               // 已讀不回的那一則是空字串
  read?: true                // 對方看了、沒有回
  why?: string               // 不回的理由（主角不知道，介面不顯示）
  at: GameTime
  turn: number
  after: number              // 傳的時候最近一次 turn_started 的 seq；沒有時 0
  told?: number              // 第幾輪寫進故事；沒有＝還沒
}
interface PhoneState { contacts; log; inbox; chat?: Bubble[] }   // 第一次傳才出現 chat
```

常數：一人最多留 200 則；一則 500 字（現有 `TEXT_MAX`）；一次最多回 5 則；`why` 60 字。

`logic.ts`：

- `chatOf(ctx, id?)`：**算數的**那些，依順序。算數＝`told` 有值，或 `after` 是 0，或 `after` 小於 `state.events[0].seq`（比現有的日誌還早），或 `state.events` 裡有那個序號的 `turn_started`。其他函式一律從它讀，不直接讀 `state.chat`。
- `untold(ctx, id?)`：`chatOf` 裡沒有 `told` 的。
- `toldNow(ctx)`：`told === state.turn` 的。
- `awaiting(ctx, id)`：要不要請對方說話：有未讀，或最後一則是主角的。
- `busy(ctx)`：在場景模式裡（`phone_chat` 除外：舊存檔）→「現在不方便看手機（〈場景〉中）」。

### B2. 指令

| 指令 | 來源 | 做什麼 |
|---|---|---|
| `send_message { with, text }` | `ui`（App 動作）、`intent`、`system` | 拒絕的理由照舊（空的、不是聯絡人、在場景裡）；`with` 必填。發 `chat_sent`。`app: true`、`afterApp: true`，不再有 `input`。意圖解析送的在這一輪之內，`told` 直接是這一輪，寫事實「傳訊息給〈名字〉」。系統可以帶 `before`（對方先傳的那一則原文，記成對方的一則，排在前面） |
| `save_reply { with, items }` | `ui`、不列給 AI | 旁人的聲音存回用（App 動作）。發 `chat_written`，把這個人的未讀清掉 |
| `unsend_message { id, keep? }` | `ui`、不列給 AI | App 動作。`id` 是這個人最後一則主角傳的、還沒寫進故事的；否則拒絕「已經寫進故事了」。拿掉它和它後面的；`keep: true` 只拿掉後面的。發 `chat_dropped` |
| `tell_chats { ids, text }` | `ui`、不列給 AI | 一般的指令（不是 App 動作），`input: 'text'`，名稱「傳訊息」。驗證：`ids` 裡還在、還沒寫過的（算數與否不看，重新判定時才對得上）；一則都沒有就拒絕「沒有要寫的訊息」。發 `chat_told { ids }`；事實照人各一句「和〈名字〉傳了 N 則訊息」 |
| `add_contact`、`npc_message` | 照舊 | `add_contact` 加 `afterApp: true`。`npc_message`：這個人還有沒寫進故事的訊息時拒絕「正在和〈名字〉傳訊息」（重生成、再記一次時不會把已經看過的又記成未讀） |
| `read_messages` | 拿掉 | |

事件：`chat_sent { bubble, before? }`、`chat_written { with, bubbles }`、`chat_dropped { ids }`、`chat_told { ids }`。前三個的 reducer 要可以重做：同一個 `id` 已經有就不再加（ADR 0046、0060）。只有 `chat_told` 有摘要（「和〈名字〉傳了 6 則訊息」，圖示 `message`，不能撤銷）。舊事件 `message_sent`、`messages_read` 的 reducer 留著（只給舊存檔重播；照舊寫進 `log`）。

### B3. 對方的回覆 `phone.reply`

`CrowdDef { id: 'phone.reply', kind: 'person', by: 'narration', save: 'save_reply' }`，參數 `{ with }`。沒有 `fallback`（引擎不替認識的人編話）。

- `build`：不是聯絡人、`busy`、或 `awaiting` 是 false → `null`。`max`：未讀則數＋5。
- `context` 依序（沒有內容的段不寫）：

```
傳訊息的人：
〈core.people.profile〉
主角：〈名字〉（〈年齡〉 歲，〈代稱〉）
現在：〈時間〉，〈日期與星期〉
他們最近的往來：                      ← 她是 present 或 remote 的紀要，最後 5 筆
- 〈時間〉　〈紀要文字〉
他上次出現的那一段（說話的樣子照這裡）：  ← 她是 present 的最後一輪正文，最後 600 字
〈正文〉
和他有關的事：                        ← 已知事實提到她名字或稱呼的最後 8 條、7 天內提到她的行程、欠她的錢
- 〈一條〉
手機上的訊息（舊的在前）：              ← chatOf 最後 20 則；沒有 chat 的舊往來不列
主角：〈文字〉
〈名字〉：〈文字〉
〈名字〉先前傳來、主角現在才看的：       ← 未讀的理由
- 〈理由〉（〈時間〉）
```

- `task`（`〈名字〉` 換成名字；沒有未讀時不寫第一條）：

```
照上面的資料，寫〈名字〉這次傳來的訊息，一到五則，一行一則：{"text":"訊息的內容"}
- 先把「主角現在才看的」每一則照理由寫出來，再回主角剛傳的。
- 可以看了不回：只寫一行 {"read":true,"why":"一句話，為什麼不回"}。why 主角看不到。
- 約見面、借錢、轉帳、簽約可以提、可以催，要等主角自己答應。主角說要做的事，沒寫做完的就還沒做完：說要轉錢，不要說已經收到。
- 上面主角自己知道、〈名字〉不會知道的事，不要讓〈名字〉說出來。
```

- `parse`：`{ text }` 去空白、非空、截 500 字；`{ read: true, why? }` 只在還沒有任何一則時收（`index === 0`），之後的都不要。文字前面有「〈名字〉：」時拿掉。其他回 `null`。
- `card`：`{ who: 'them', text }`；`read` 是 `{ who: 'note', text: '（已讀）' }`。
- 存回：`id` 用 `m〈state.nextSeq〉.〈n〉`，`after`、`turn`、`at` 取現在。

### B4. 寫進故事

貢獻點：

- `turnFirst`：`untold(ctx)` 有東西時 `{ type: 'tell_chats', params: { ids, text }, label: '和〈名字〉、〈名字〉傳訊息' }`；`text` 是主角說的每一句，一行一則「（傳給〈名字〉）〈文字〉」，沒有主角的話（只看了訊息）時是「（看了〈名字〉傳來的訊息）」。
- `remotePeople`：`toldNow(ctx)` 的人。

提示詞片段（取代 `phone.chat.*` 三段；`〈原文〉` 是一行一則「〈名字〉→主角：……」「主角→〈名字〉：……」，已讀不回寫「（〈名字〉已讀，沒有回：〈why〉；主角不知道為什麼）」，依時間、最多 80 則）：

| id | 任務 | 什麼時候 | 內容 |
|---|---|---|---|
| `phone.told.intent` | intent | `untold` 有東西 | 「主角在這一輪的行動之前，用〈微信〉傳過這些訊息：\n〈原文〉\n主角的話裡答應的事照常產生指令：約好的時間地點 → add_calendar_entry（title 寫和誰做什麼）；說要轉的錢 → spend（to 寫那個人）；答應的重大決定照平常的規則。說要去做的事（例：我現在過去）不是現在做，不送移動。對方說的話不能當成主角答應。傳訊息本身已經記下，不要再送 send_message。」 |
| `phone.told.narration` | narration | `toldNow` 有東西 | 「主角在這一輪的行動之前，用〈微信〉傳過這些訊息，已經傳完，玩家看過原文：\n〈原文〉\n先用敘述帶過這段對話：主角在哪裡、當下在做什麼、怎麼看那幾句；可以引用一兩句，引用照原文。不要逐則重抄，不改寫、不補雙方沒傳過的訊息，不替主角多答應什麼。接著才寫這一輪的行動；沒有別的行動時停在放下手機。」 |
| `phone.told.extraction` | extraction | `toldNow` 有東西 | 「這一輪主角用〈微信〉傳過這些訊息，和正文一樣算數（約定、錢、答應的事、對方說的近況都從這裡記）：\n〈原文〉\n括號裡主角不知道的理由不要記。只有訊息往來的人，人物標籤寫 remote。訊息裡說要做、還沒做的事不要記成已經發生。」 |

- `phone.state`（narration）多一句：「訊息的內容玩家在手機上看時才寫：正文不寫內容，也不替主角回。」意圖解析的不變。
- `phone.contacts`（intent）的說明改成：「主角說要傳訊息給聯絡人 → send_message（with、text 寫主角要傳的話）；對方的回覆玩家在手機上看，不要替對方回。」
- 記憶掛點 `phone.recent`：改成寫過的最後 12 則（`toldNow` 的不算，原文已經在上面）；`coveredBy` 拿掉。

### B5. 畫面

- 對話頁：一個 `rounds` 一段連續的往來——主角的一則開一段，對方接著的放進 `lines`；沒有主角的一則開頭時只有 `lines`。舊的 `log` 照舊（`chatLines` 切那一輪正文），排在前面。`turn` 不再寫。
- `more`：`awaiting` 而且不 `busy` 時 `{ crowd: 'phone.reply', params: { with } }`。
- `send`：`run: 'app'`、`send_message`。`busy` 時照試算灰掉（現成的）。
- `end`：`untold` 有東西時 `{ label: '結束', run: 'turn', command: 'tell_chats', params }`（參數和 `turnFirst` 同一份）；`note`：「下一次行動時寫進故事」。
- 最後一段、主角那一則還沒寫進故事時，`buttons`：「收回」（`unsend_message { id }`）、有回覆時「換個回覆」（`{ id, keep: true }`），都是 `run: 'app'`。
- 列表頁的最後一句、排序改讀 `chatOf`，沒有時讀舊的 `log`。
- 人物面板 `phone.thread`、遊戲面板 `phone.messages` 的 `render`：最後 20 則，一則一列，沒有按鈕（傳訊息用 `jump`）。
- 查詢 `phone.chatting` 拿掉；`contacts`、`isContact`、`unread` 不變。

### B6. 其他

- 主動傳訊息的 tick：跳過 `toldNow` 的人（剛聊完）；這個人最後一則是已讀不回時，理由改成「回主角上次傳的那一則」。機率、上限不變。
- 場景 `phone_chat` 留一個空殼給舊存檔：`{ id, label: '手機訊息', enter: 'player', turn: (ctx) => ctx.scene.exit('放下了手機') }`。
- `feed` 的 `answer_dm`：`app: true`，拿掉 `input`；後續指令照舊是 `create_npc`、`add_contact`、`send_message`（帶 `before: d.text`），不用 `byPlayer`、不寫事實。`present.ts` 的 `send.run` 改成 `app`。

## C 段：介面

1. `ChatBlock.vue`：拿掉「對話就是一輪」的部分——`live`、`sending`、`startTurn`、`read`、`open`、重生成／切版本／再記一次、`inScene`、`chat-end` 的 `end_scene`；`stores/device.ts` 的 `sending`、`failed`、`leaveChat` 裡相關的。傳出去一律走現有的 `run: 'app'`，回覆走現有的 `more`（和收費群同一條路）。
2. 回覆在寫的時候，輸入框可以打字，送出鈕等它寫完；停止＝停下這一批。
3. `end`：放在標題列右邊。按下去收起手機、回到故事，看著正文寫出來。一輪在跑時灰掉。
4. 「收回」：成功後把那一句放回輸入框（輸入框有字時不蓋掉）。
5. 主畫面輸入框旁邊用 `firstCommands(s)` 畫標籤「會先寫進故事：和周以寧傳訊息」，不能拿掉，點了打開那個對話。
6. `GameView` 的提示字、`SceneBanner`、`StoryEntry` 裡讀 `scene.input`、`scene.remote` 的拿掉。`StoryEntry` 的玩家輸入可能有好幾行（現成的樣式會換行）。
7. 陌生私訊回出去之後，直接開到訊息 App 的那個對話。
8. e2e：`phone*.spec.ts`、`phone-shell`、`wb-m6-bugs`、`change-ai`、`reextract`、`whitebox-m1` 裡傳訊息跑一輪的改寫；新增一支：傳三則（假 AI）→ 沒有新的一輪 → 按地點 → 故事多一輪、列出三句、對話頁沒有「結束」了。

## 既有測試

會紅、要改寫或刪掉的（不是壞掉）：`M6-core`、`M6-core-edges`（遠端場景、場景的輸入）、`M6-phone`、`M6-stage`、`M7-phone`、`M7-fixes`、`M9-phone`、`M9-feed`（`answer_dm`）、`M9-reextract`、`m1-rulings`。確切的條目由驗收測試那一份補上。

## 交接

- 白箱要看：B 與 A 兩種模型各試十題（熟人、生疏、債主、吵架後、已讀不回、三則未讀一起看、約見面、說要轉錢、錢不夠、半夜），比像不像本人、多久跳出第一則；寫進故事那一輪的正文有沒有逐則重抄、有沒有補訊息。
- `M10-intimacy`：`remote` 的場景不存在了，「先結束〈場景〉」不用再排除它。
