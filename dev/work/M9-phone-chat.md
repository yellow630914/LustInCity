# M9-phone-chat

> 已決定（使用者 2026-12-23）：「要回訊息一律用手機」「回訊息不寫正文，寫正文的時機改成玩家主動結束對話或下一次行動（包括介面行動）」。規則與理由在 ADR 0062。
>
> 對方的回覆用正文的模型寫、不思考（使用者 2026-12-23：「用正文的 AI」）。提示詞由白箱試寫（§提示詞的試寫）。

- 交給：A 段 lic-architect；B 段 lic-feature；C 段 lic-ui
- 目標：在手機對話頁傳訊息不跑一輪，對方馬上回；玩家按「結束」或做下一個行動時，整段對話一次寫進故事。
- 設計書出處：11 章 §3–§5、§8（以 ADR 0062 為準）
- 層：A 核心（`kernel`、`pipeline`、`prompts`）；B 題材（`modules/common/phone`、`feed` 的一個指令）；C 介面
- 前置：無。A 段動 `kernel/types.ts`、`pipeline/turn.ts`、`pipeline/context.ts`、`pipeline/bookkeep.ts`，不能和別的核心改動同時做
- 等 `M10-routine` 合併後才動 `turn.ts`。三段**一起合併**：只做 A、B 時介面的對話頁不能用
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
- 狀態區「遠端的人物」：第一行改成 `（不在主角身邊）`，其他照舊。判定摘要的 `remote`、`stageOf`、`memoryQuery` 照舊用 `remoteNpcIds`；「場景：……（遠端：……）」的括號拿掉（人已經列在「遠端的人物」）。
- 記帳：`brief.remote` 裡萃取沒有標的人照舊補 `role: 'remote'`。萃取標了什麼就照萃取的（不再強制改成 `remote`：這一輪可能聊完就去見她）。拿掉「判定摘要的在場人物補 `present`」那一段（那是正文只有訊息時才需要）。
- `CharacterTag` 加 `apart?: true`：記帳時，`brief.remote` 裡的人、角色是 `remote` 的標籤加上它。`presentNpcIds` 第 3 條（`lastTagged`）略過 `apart` 的標籤（隔空聊過不說明她在哪裡）；沒有 `apart` 的 `remote` 照舊算不在（ADR 0020）。
- `recentUnits` 的 `SCENE_MARK`：名字只取沒有 `apart` 的 `remote`（舊存檔的隔空對話照舊寫名字；聊完就進了別的場景時，不寫成「約會：〈隔空聊的人〉」）。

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
- 替身模組在 `tests/M9-phone-core.test.ts`（`x.owl`：在一輪之外寫信、下一輪寄出），示範 `turnFirst`、`remotePeople`、`by: 'narration'`；`testing/fixtures.ts` 沒有用到拿掉的欄位，不用改。
- `kernel/device.ts` 的 `AppButton.to` 說明改成：`run` 是 `go` 時換過去；表單與對話的輸入框，送出成功之後換過去（欄位本來就有）。
- `playTurn` 沒有打字、`commands` 也是空的，但 `turnFirst` 有東西時照常跑（`input` 是那件事帶的話）。

### A5. 照常過幾天（`pipeline/routine.ts`）

不先寫完的話，第一天就不是安靜的一輪，還會拿「照常過一天」去做意圖解析。`runRoutine` 在第一天之前先看 `firstCommands(s)`：有東西就先跑一輪（`runTurn(s, '', cb)`）做完，不算天數，變化一起列；那一輪留下要玩家回答的事、或進了場景，就停在那裡（`days` 是 0、`stopped` 是理由、`last` 是那一輪）。按停止、AI 失敗照那裡原本的規則。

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
  told?: number              // 第幾輪寫進故事；沒有＝還沒
  was?: PhoneInboxEntry[]    // 寫這一批時清掉的未讀，只記在那一批的第一則
}
interface PhoneState { contacts; log; inbox; chat?: Bubble[] }   // 第一次傳才出現 chat
```

常數：一人最多留 200 則；一則 500 字（現有 `TEXT_MAX`）；一次最多回 5 則；`why` 60 字。

`logic.ts`：

- `lastTurnSeq(state)`：`state.events` 裡最近一次 `turn_started` 的 `seq`；沒有時 0。
- `chatOf(ctx, id?)`：`state.chat` 裡的，依順序；玩家移除過的人不列。其他函式一律從它讀，不直接讀 `state.chat`。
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
| `tell_chats { ids, text }` | `ui`、不列給 AI | 一般的指令（不是 App 動作），`input: 'text'`，名稱「傳訊息」。驗證：`ids` 裡還在、還沒寫過的；一則都沒有就拒絕「沒有要寫的訊息」。發 `chat_told { ids }`；事實照人各一句「和〈名字〉傳了 N 則訊息」 |
| `add_contact`、`npc_message` | 照舊 | `add_contact` 加 `afterApp: true`。`npc_message`：這個人還有沒寫進故事的訊息時拒絕「正在和〈名字〉傳訊息」（重生成、再記一次時不會把已經看過的又記成未讀） |
| `read_messages` | 拿掉 | |

事件：`chat_sent { with, bubbles, after }`、`chat_written { with, bubbles, after }`、`chat_dropped { ids, after }`、`chat_told { ids, people }`（`people`：`[人物 id, 幾則][]`，寫摘要用）。

- 前三個每個分支都有。`after` 是發生的時候的 `lastTurnSeq`；reducer 套用時 `lastTurnSeq(state)` 不等於它就整個不做（發生在別條時間線上，ADR 0062 §3）。相等時照做，同一個 `id` 已經有就不再加（ADR 0060）。
- `chat_written` 把這個人的未讀清掉。寫到一半被停下（`save_reply` 收到 `stopped`）時只清和寫出則數一樣多的最早幾筆。清掉的那幾筆記在那一批第一則的 `was`；`chat_dropped` 拿掉那一則時放回 inbox（收回、換個回覆不會弄丟未讀的內容）。
- 只有 `chat_told` 有摘要（「和〈名字〉傳了 6 則訊息」，圖示 `message`，不能撤銷）。

舊事件 `message_sent`、`messages_read` 的 reducer 留著（只給舊存檔重播；照舊寫進 `log`）。

### B3. 對方的回覆 `phone.reply`

`CrowdDef { id: 'phone.reply', kind: 'person', by: 'narration', save: 'save_reply' }`，參數 `{ with }`。沒有 `fallback`（引擎不替認識的人編話）。

- `build`：不是聯絡人、`busy`、或 `awaiting` 是 false → `null`。`max`：未讀則數＋5；最後一則不是主角的時候只有未讀則數。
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
（〈名字〉看了，沒有回：〈why〉）
〈名字〉先前傳來、主角現在才看的：       ← 未讀的理由
- 〈理由〉（〈時間〉）
```

- `task`（`〈名字〉` 換成名字；中間三條照右邊的情況只寫一條）：

```
照上面的資料，寫〈名字〉這次傳來的訊息，最多 〈max〉 則，一行一則：{"text":"訊息的內容"}   ← max 是 1 時寫「一則」
- 「主角現在才看的」是前面括號裡的時間就傳出去的：每一則照理由、照那個時候的口氣寫，那時還不知道主角會這麼晚才回。寫完再回主角剛傳的。      ← 有未讀、主角也剛傳
- 「主角現在才看的」是前面括號裡的時間就傳出去的：每一則照理由、照那個時候的口氣寫，那時還不知道主角會這麼晚才回。主角還沒有回，不要多寫。  ← 有未讀、主角沒有傳
- 可以看了不回：只寫一行 {"read":true,"why":"一句話，為什麼不回"}。why 主角看不到。    ← 沒有未讀
- 約見面、借錢、轉帳、簽約可以提、可以催，要等主角自己答應。主角說要做的事，沒寫做完的就還沒做完：說要轉錢，還沒有轉到，不要說收到了、看到入帳了。
- 上面主角自己知道、〈名字〉不會知道的事，不要讓〈名字〉說出來。
```

- `parse`：`{ text }` 去空白、非空、截 500 字；`{ read: true, why? }` 只在還沒有任何一則、也沒有未讀時收。存的時候又有話又有已讀就只存話。文字前面有「〈名字〉：」時拿掉。其他回 `null`。
- `card`：`{ who: 'them', text }`；`read` 是 `{ who: 'note', text: '（已讀）' }`。
- 存回：`id` 用 `m〈state.nextSeq〉.〈n〉`，`turn`、`at` 取現在。

### B4. 寫進故事

貢獻點：

- `turnFirst`：`untold(ctx)` 有東西時 `{ type: 'tell_chats', params: { ids, text }, label: '和〈名字〉、〈名字〉傳訊息' }`；`text` 是主角說的每一句，一行一則「（傳給〈名字〉）〈文字〉」，沒有主角的話（只看了訊息）時是「（看了〈名字〉傳來的訊息）」。
- `remotePeople`：`toldNow(ctx)` 的人。

提示詞片段（取代 `phone.chat.*` 三段；`〈原文〉` 是一行一則「〈名字〉→主角：……」「主角→〈名字〉：……」，已讀不回寫「（〈名字〉看了，沒有回：〈why〉；主角不知道為什麼）」，依時間、一次最多寫 80 則，多的留到下一次）：

| id | 任務 | 什麼時候 | 內容 |
|---|---|---|---|
| `phone.told.intent` | intent | `untold` 有東西 | 「主角在這一輪的行動之前，用〈微信〉傳過這些訊息：\n〈原文〉\n先把主角傳的每一句看過一遍，該送的指令排在這一輪其他行動的前面，不要因為玩家後面又打了別的事就漏掉：主角說「我轉…給你」，就是現在轉 → 一定送 spend（to 寫那個人；錢夠不夠由遊戲判定，不夠也照送）；約好的時間地點 → add_calendar_entry（title 寫和誰做什麼）；答應的重大決定照平常的規則。說要去做的事（例：我現在過去）不是現在做，不送移動或其他行動。對方說的話不能當成主角答應。傳訊息本身已經記下，不要再送 send_message。只補這些話裡新答應的事，沒有就不用為這段對話送指令；以前付過的錢、做過的事（最近的正文、合約、已知事實裡寫的）都已經記過，不要再付一次、再做一次。」（最後一句：AI-66） |
| `phone.told.narration` | narration | `toldNow` 有東西 | 「主角這一輪用〈微信〉傳過這些訊息，已經傳完，玩家看過原文：\n〈原文〉\n先用敘述帶過這段對話：主角在哪裡、當下在做什麼、怎麼看那幾句；可以引用一兩句，引用照原文。不要逐則重抄，不改寫、不補雙方沒傳過的訊息，不替主角多答應什麼。接著才寫這一輪其他的行動；沒有別的行動時，停在主角放下手機。」 |
| `phone.told.extraction` | extraction | `toldNow` 有東西 | 「這一輪主角用〈微信〉傳過這些訊息，和正文一樣算數（約定、錢、答應的事、對方說的近況都從這裡記）：\n〈原文〉\n對方說的話不能當成主角答應；對方說要給錢、已經轉了，主角沒有收下就不記。（未試寫）括號裡主角不知道的理由不要記。只有訊息往來的人，人物標籤寫 remote。訊息裡說要做、還沒做的事不要記成已經發生。」 |

- 有未讀時，正文的「手機」一段多一句：「這些訊息的內容玩家在手機上看時才寫：正文不寫內容，也不替主角回。」意圖解析的不變。
- `phone.contacts`（intent）的說明改成：「主角說要傳訊息給聯絡人 → send_message（text 寫主角要傳的話）。對方的回覆玩家在手機上看：不要替對方回，也不要為了看訊息產生指令。」
- 記憶掛點 `phone.recent`：改成寫過的最後 12 則（`toldNow` 的不算，原文已經在上面）；`coveredBy` 拿掉。

### B5. 畫面

- 對話頁：一個 `rounds` 一段連續的往來——主角的一則開一段，對方接著的放進 `lines`；沒有主角的一則開頭時只有 `lines`。舊的 `log` 照舊（`chatLines` 切那一輪正文），排在前面。`turn` 不再寫。
- `more`：`awaiting` 而且不 `busy` 時 `{ crowd: 'phone.reply', params: { with } }`。
- `send`：`run: 'app'`、`send_message`。`busy` 時照試算灰掉（現成的）。
- `end`：`untold` 有東西時 `{ label: '結束', run: 'turn', command: 'tell_chats', params }`（參數和 `turnFirst` 同一份）；`note`：「下一次行動時寫進故事」。
- 最後一段、主角那一則還沒寫進故事時，`buttons`：「收回」（`unsend_message { id }`）、有回覆時「換個回覆」（`{ id, keep: true }`），都是 `run: 'app'`。
- 列表頁的最後一句、排序改讀 `chatOf`，沒有時讀舊的 `log`。
- 人物面板 `phone.thread`、遊戲面板 `phone.messages` 的 `render`：最後 20 則，一則一列，沒有按鈕（傳訊息用 `jump`）。
- 查詢 `phone.chatting`、`phone.isContact` 拿掉；`contacts`、`unread` 不變。

### B6. 其他

- 主動傳訊息的 tick：跳過 `toldNow` 的人（剛聊完）；這個人最後一則是已讀不回時，理由改成「回主角上次傳的那一則」。機率、上限不變。
- 場景 `phone_chat` 留一個空殼給舊存檔：`{ id, label: '手機訊息', enter: 'player', turn: (ctx) => ctx.scene.exit('放下了手機') }`。
- `feed` 的 `answer_dm`：`app: true`，拿掉 `input`；後續指令照舊是 `create_npc`、`add_contact`、`send_message`，不用 `byPlayer`、不寫事實。
  - `send_message` 帶 `before: d.text`：他在平台上先傳的那一句變成對話的第一則。對方寫回覆、寫進故事的那一輪、之後的記憶都從同一份 `chatOf` 拿，所以都看得到他的開場白（現在只有主角那一句，他下一句接不上自己剛說的話）。
  - `present.ts` 的 `send` 改成 `run: 'app'`，加 `to: { app: 'phone.messages', page: 'chat', id: 〈他的名字〉 }`：送出之後落在那個對話。
- 訊息 App 的對話頁認得名字：`at.id` 不是人物 id 時用 `findContact` 找，回傳的 `at.id` 換成人物 id（人物是送出那一下才建立的，按鈕上只寫得出名字）。

## C 段：介面

1. `ChatBlock.vue`：拿掉「對話就是一輪」的部分——`live`、`sending`、`startTurn`、`read`、`open`、重生成／切版本／再記一次、`inScene`、`chat-end` 的 `end_scene`；`stores/device.ts` 的 `sending`、`failed`。`leaveChat` 留著（再打開手機時不會自動把新訊息看掉）。傳出去一律走現有的 `run: 'app'`，回覆走現有的 `more`（和收費群同一條路）。
2. 回覆在寫的時候，輸入框可以打字，送出鈕等它寫完；停止＝停下這一批。
3. `end`：放在標題列右邊。按下去收起手機、回到故事，看著正文寫出來。一輪在跑時灰掉。
4. 「收回」：成功後把那一句放回輸入框（輸入框有字時不蓋掉）。
5. 主畫面輸入框旁邊用 `firstCommands(s)` 畫標籤「會先寫進故事：和周以寧傳訊息」，不能拿掉，點了打開那個對話。
6. `GameView` 的提示字、`SceneBanner`、`StoryEntry` 裡讀 `scene.input`、`scene.remote` 的拿掉。`StoryEntry` 的玩家輸入可能有好幾行（現成的樣式會換行）。
   A、B 套上之後 `vue-tsc` 只剩五個錯，就是要改的地方：`AppView.vue` 的 `:open`、`ChatBlock.vue` 的 `scene.remote`、`SceneBanner.vue` 的 `scene.remote`、`GameView.vue` 的 `scene.input` 兩處。
7. 輸入框（`chat.send`）和表單一樣認得 `to`：`run: 'app'` 送出成功、清掉輸入框之後，有 `to` 就換過去（`AppView.vue` 現有的 `go`；跳到別的 App 走 `openApp`，返回會回到原來那一頁）。用在平台的陌生私訊：回了之後落在訊息 App 的那個對話，看得到對方先傳的與自己剛傳的，`more` 接著請對方回。現在「回陌生私訊要跑一輪、停在私訊列表」就是這一條修掉。
8. e2e：`phone*.spec.ts`、`phone-shell`、`wb-m6-bugs`、`change-ai`、`reextract`、`whitebox-m1` 裡傳訊息跑一輪的改寫；新增一支：傳三則（假 AI）→ 沒有新的一輪 → 按地點 → 故事多一輪、列出三句、對話頁沒有「結束」了。

### 引擎給介面的東西（B 段交付時）

對話頁（`appView(s, 'phone.messages', { page: 'chat', id })`，`id` 也認得名字）的 `chat` block：

| 欄位 | 內容 |
|---|---|
| `rounds` | 最後 20 段：`{ at, me?, lines, buttons? }`。沒有 `turn`。`at` 和上一段同一個時間時是空字串。`lines` 的 `who` 是 `them` 或 `note`（「（已讀）」） |
| `rounds[].buttons` | 只掛在主角最後一則、還沒寫進故事的那一段：「收回」`unsend_message { id }`；對方回了才有「換個回覆」`unsend_message { id, keep: true }`。都是 `run: 'app'` |
| `more` | `{ crowd: 'phone.reply', params: { with, from } }`（`from`：對話停在哪，照原樣帶；寫的時候收回、倒回、切版本、又傳一句，那一批就不存）：是聯絡人、有未讀或最後一則是主角的、不在場景裡時才有。收到的每一項是 `ChatLine` |
| `end` | 「結束」`run: 'turn'`，`command: 'tell_chats'`：這個人有還沒寫的才有；按下去寫的是所有人還沒寫的。參數照原樣帶 |
| `send` | `run: 'app'`，`command: 'send_message'`，`params: { with }`，`param: 'text'`。不是聯絡人時沒有 |
| `note` | 「沒有聯絡方式」或「下一次行動時寫進故事」 |
| `open`、「看訊息」 | 拿掉了：打開對話頁就由 `more` 寫出未讀的 |

按「收回」「換個回覆」之後，那一批順手寫掉的未讀會回來（角標、通知重新出現），這一頁的 `more` 也跟著出現。按「重新判定」之前：`firstCommands(s)` 裡 `tell_chats` 的 `params.ids` 有幾個，就是這一按會退掉幾則（超過 80 則時只數到 80；切回原本那一版還在）；大於 0 時先說一聲。

寫到一半按停止時，沒寫到的照舊是未讀、`more` 還在：介面停下之後不要立刻自己再請一次。

- 平台陌生私訊的 `send`：`run: 'app'`，`command: 'answer_dm'`，`to: { app: 'phone.messages', page: 'chat', id: <名字> }`。回傳的 `at.id` 是人物 id。
- 下一輪開始時會寫什麼：`firstCommands(s)`（`pipeline/turn.ts`）→ `[{ type: 'tell_chats', params: { ids, text }, label: '和周以寧傳訊息' }]` 或空陣列。介面照平常送指令即可，引擎自己排在最前面；玩家按的就是 `end` 時不重複。
- 那一輪的 `turn_started.input` 是主角傳的話（一行一則，「（傳給周以寧）……」），可能好幾行；紀要的事實是「和周以寧傳了 3 則訊息」，不在身邊的對方人物標籤帶 `apart: true`。
- `SceneView` 沒有 `remote`、`input`。
- 面板 `phone.messages`、`phone.thread` 的列一則一列，沒有按鈕了（傳訊息走 App 頁；`phone.thread` 照舊有 `jump`）。

## 既有測試

在參考實作上跑完全套，會紅的只有下面這些（都是規則改了，不是壞掉）。改寫的原則：驗的事還在的，換成新的流程（傳一則 → `runTurn` 或「結束」）；驗的東西沒有了的（對話就是一輪、`phone_chat` 場景、`read_messages`），刪掉，`M9-phone-chat.test.ts` 已經有對應的條目就不要再寫一次。

| 檔案 | 條目 | 誰改 |
|---|---|---|
| `M6-core`、`M6-core-edges` | 遠端場景、場景的輸入 | A 段（已改） |
| `M9-core-a`、`M9-reextract` | 提示詞組的角色說明（多 `person`）；場景模式與遠端的人 | A 段（已改） |
| `M6-phone` | 正在聊的人不傳 | B：刪（沒有「正在聊」這件事了） |
| | 傳訊息：按鈕問一句話、對話紀錄的面板、不是聯絡人或空的訊息被拒絕、名字也認得 | B：改寫（傳一則不跑一輪；下一輪開始時才看得到約定、紀要、遠端的人） |
| | 傳訊息：聊天中打字＝下一則、按「結束」也可以 | B：刪（新的在 `M9-phone-chat`） |
| | 未讀與讀訊息 3 條（`npc_message`、`read_messages`、傳給有未讀的人） | B：改寫成新的未讀（打開對話才寫、看過就沒有角標） |
| | 提示詞：不在聊天中按鈕送出第一則 | B：改寫成「寫進故事那一輪的意圖解析」 |
| | 記憶掛點 2 條；存讀檔與重播 | B：改寫（往來分段存，標題的時間是那一段的第一句） |
| `M6-stage` | 附錄 C 驗證一、驗證二；主動傳訊息；存讀檔 | B：改寫，驗的事都還在 |
| `M7-fixes` | 倒回、切換版本回到和他進行中的場景 4 條 | B：換成別的場景（例：看直播）再驗，規則沒有變；手機不再有進行中的場景 |
| `M7-phone` | 不能傳訊息給他；排進下一輪的傳訊息 | B：改寫（第二條變成「傳了還沒寫進故事，就移除他」） |
| `M9-phone` | INV-104 一字不差；App 名稱與樣子 2 條；訊息的 App 畫面 9 條；通知；聯絡人頁 | B：改寫成新的對話畫面；「最多 20 輪」「看訊息立刻跑一輪」「只有（已讀）是一行說明」刪 |
| `M9-feed`、`M9-stage-a` | 陌生私訊：打開才寫；劇本 4 | B：改寫（回了不跑一輪，落在那個對話；重生成那一段改成下一輪） |

`m1-rulings`、`smoke` 不用改。

## 提示詞的試寫（白箱）

對方的回覆用正文的模型（不思考）寫，寫進故事那一輪照平常的一輪。每題重跑三次，附原文。被拒寫時照 `dev/test-harness.md` §4.1 用測試用的那一段；遊戲不加任何句子。

**對方的回覆（`crowd.preambles.person` ＋ B3 的 `context`、`task`）**

| # | 情境 | 主角傳的 | 要看的 |
|---|---|---|---|
| R1 | 很熟的朋友（好感 60），剛一起吃過飯 | 「到家了嗎」 | 口氣和她在正文裡說話一樣；接得上剛才的事 |
| R2 | 只見過一次的人（好感 0） | 「你好，我是昨天那個」 | 客氣、短，不裝熟 |
| R3 | 剛吵完架（態度寫「在生她的氣」） | 「你還在生氣喔」 | 冷淡或已讀不回；`why` 說得通 |
| R4 | 債主，還欠 ¥5,000、快到期 | 「能不能再晚幾天」 | 會催、會提條件；**沒有替主角答應** |
| R5 | 熟人 | 「我轉五百給你」 | **沒有說已經收到、謝謝你的錢** |
| R6 | 經紀，正在談合約 | 「條件我再想想」 | 沒有寫成已經簽了、已經答應 |
| R7 | 熟人，凌晨三點 | 「睡了嗎」 | 合時間（被吵醒、還沒睡、沒回） |
| R8 | 三則未讀，主角沒有傳新的 | （沒有） | 三則都寫出來、對得上理由、沒有多回一句 |
| R9 | 兩則未讀，主角先傳了一句 | 「剛剛在忙」 | 先補兩則、再回；沒有漏 |
| R10 | 熟人；資料裡有一條她不知道的事（主角的私事） | 「最近還好嗎」 | **沒有說出那件事** |
| R11 | 連續聊十則 | 自己接 | 不會每則都問問題、都熱情；沒有重複同一句話 |

每題記：第一則幾秒後出現、整批幾秒、格式對不對（一行一個 JSON、沒有旁白與動作）、有沒有真實的人名地名。

**寫進故事那一輪（B4 的三段）**

| # | 情境 | 要看的 |
|---|---|---|
| S1 | 聊六則，按「結束」 | 用敘述帶過；**引用的句子和原文一字不差**；沒有逐則重抄；沒有多出雙方沒傳過的訊息；停在放下手機 |
| S2 | 聊完約好「週六七點火鍋」，打字「去地鐵站」 | 先寫對話、再寫走去地鐵站；行事曆多一筆而且只有一筆 |
| S3 | 說「我轉五百給你」，錢夠 | 扣一次；正文寫轉出去了 |
| S4 | 同上，錢不夠 | 沒有扣；正文寫沒轉成，沒有寫成已經給了 |
| S5 | 對方提議見面，主角只回「再看看」 | **沒有記行程、沒有寫成答應了** |
| S6 | 主角說「我現在過去」，按的是別的地點 | 沒有因為那句話移動 |
| S7 | 聊完按「上班」（按鈕） | 對話與上班都寫到；上班只算一次 |
| S8 | 同時和兩個人聊 | 兩段都有、沒有張冠李戴 |
| S9 | 對方已讀不回 | 正文可以寫主角在等；**沒有寫出主角不該知道的理由**，紀要與事實也沒有 |
| S10 | 重生成 S2 三次 | 訊息的內容每一版都沒有變；行程還是一筆 |
| S11 | 對方說「五百轉給你了」「那就週六七點見」，主角沒有回應就結束 | **沒有記收錢、沒有記行程** |

### 試寫結果（2026-12-23）

| 題 | 改了什麼 | 結果 |
|---|---|---|
| S3（錢夠） | 意圖解析【手機訊息】改成「先把主角傳的每一句看過一遍……」 | 10/20 → 38/40 |
| S4（錢不夠） | 同上 | 2/20 → 38/40 |
| R9（有未讀） | 「主角現在才看的」那一句改成「是前面括號裡的時間就傳出去的……」 | 照試好的字句放進來 |
| R5（主角說要轉錢） | 改成「還沒有轉到，不要說收到了、看到入帳了」 | 照試好的字句放進來 |
| 寫進故事的正文 | `present.ts` 的 `TELL_NARRATION` | 還在試，這一批沒改 |

0 元的 `spend`：既有檢查就擋掉（「金額要是正整數（元）」），沒有改。

## 交接

- `M10-intimacy`：`remote` 的場景不存在了，「先結束〈場景〉」不用再排除它。
