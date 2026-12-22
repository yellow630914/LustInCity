# M8-core

> 試寫 T3 過關（四格、一次送多個部位、描述用複製不搬移都可行）。提示詞照小重送定稿。

- 交給：lic-architect
- 目標：主角的十四個身體部位、玩家直接改、維護任務；寫好其他工單的驗收測試（放 `engine/tests/pending/`）。
- 設計書出處：07 章 §2.7；15 章 §4.2；01 章 §4.5；02 章 §2.3；`dev/work/M8-overview.md` §3；`dev/adr/0048-療程由正文驅動、部位由維護任務改寫.md` §1、§2；ADR 0010、0026、0046
- 層：核心
- 前置：無
- 可以改的路徑：`engine/src/core/state.ts`、`engine/src/modules/core/people/`（新檔 `parts.ts`）、`engine/src/modules/core/turn.ts`、`engine/src/pipeline/maintain.ts`、`context.ts`、`corrections.ts`、`extract.ts`、`engine/src/world/`（開局的 `parts`）、`engine/tests/`、`dev/architecture.md`、`dev/invariants.md`
- 不可以做的事：不動 kernel；不新增 AI 任務種類；不讓意圖解析、系統、導演改部位；核心不出現「療程」；不開放直接改錢、物品、合約、地點、時間（M7 已定）。
- 驗收測試：`engine/tests/M8-core.test.ts`

## A. 部位的資料與玩家直接改

1. `BODY_PARTS`（十四筆 `BodyPartDef`）與 `Protagonist.parts`、`partWork`，型別在總覽 §3.1。
2. `partsOf(pc)`、`descriptionOf(pc)`：`parts` 省略時，從描述裡「身高／體型／膚色／特徵：」與十四個部位名稱開頭的行現算出來，描述是剩下的行。純函式，讀檔不轉檔；第一次寫入時才把兩邊存成真的。
3. `edit_protagonist { description?, parts? }`：來源只有 `ui`，`instant`。事件 `protagonist_edited` 只寫有改的欄位，值是改完的整段文字；空字串＝清空。改到的部位，還沒處理的依據（`notes`）一起丟掉；描述有改時 `seeded` 清掉。名字、年齡、代稱這次不開放。
4. 開局：`start.protagonist.parts`（世界包與開局畫面）。結構檢查：不認得的 id 略過，長度只有安全網。
5. 「玩家更正過的資料」多一行「主角的外貌改過了，以現在寫的為準」。

## B. 提示詞

- 狀態區主角那一行之後：每輪送的五欄加「被提到的」加「正在變化的」，有內容才送。被提到＝`scanText` 裡有那個部位的 `keys`；正在變化＝`bodyChanges` 裡進度沒有滿的。
- 描述有字時，前面加「（主角現在的樣子；和上面的描述不一樣時，以這裡為準）」（試寫用的原文，舊的樣子 0／8）。只給正文。
- 萃取的事件段：一行 `主角的部位：寫過的：build 體型、hair 頭髮；空著的：height 身高、marks 特徵、……。`，加上 `note_body_change` 的用法（定稿）：

```
正文寫到主角身體上會一直留著的改變（剪短或染了頭髮、留下的疤、明顯瘦了或壯了、做過的效果淡了），或第一次寫到空著的部位固定的樣子時，一定要用 note_body_change 記一筆（只寫進 facts 不算）：part 部位 id、text 變成什麼樣子（照正文，一句話）。會自己消失的（妝、美甲、腫、瘀青、曬紅、濕頭髮）用 add_status_tag，不要兩邊都記。姿勢、神情、穿著、當下的感受不記。正在慢慢變化的，進度由遊戲算，不記。玩家沒說要做的刺青、穿孔、手術寫進 majorDecisions。
```

## C. 依據與維護任務

1. `note_body_change { part, text }`：來源只有 `extraction`。事件 `body_change_noted`，可撤銷。只結構檢查。
2. 貢獻點 `bodyChanges`（`core.people` 收集）：每筆 `{ key, parts, text, step, line, turn }`。`step` 0–4（四分之幾）；`line` 是給 AI 看的進度文字；`turn` 是成立的輪次。形狀不對的略過。
3. `partsDue(state, changes)`：總覽 §3.3 的三個理由，只看 `turn` 小於這一輪的。常數 `PARTS_NOTE_GAP = 5`、`PARTS_NOTE_MAX = 4`。
4. 工作 `job: 'parts'`，排在章節、已知事實之後、人物筆記之前，算進 `UPKEEP_PER_TURN`。提示詞見下；重用 `summarization`、`fail`、退避、`kernel.atomic`。
5. 解析 `parseParts(raw, allowed, basis)`：部位要在這次送出的清單上，`from` 至少一個對得上，文字不是空的；其他略過並計數。沒有要改的也算成功。
6. 事件 `protagonist_parts_updated { parts, steps, notes, seeded? }`（system 帳，不能撤銷，有摘要「外貌更新：頭髮」）。reducer：寫部位、更新 `steps`、移除用掉的 `notes`、記 `last`。
7. 第一次分欄：描述去掉有標籤的行之後還有字、而且沒有 `seeded` → 送描述與十四個部位。只抄進部位，**不改描述**。

**維護任務「要寫的」**（定稿）。輸入的排法照 `M8-prompt.md` P5。

```
"parts": [{"part": "部位 id", "text": "這個部位現在的樣子", "from": ["依據的編號"]}]：照「依據」把部位改寫成現在的樣子。只寫有改變的部位；沒有要改的寫空的清單。
- 只寫依據裡有的改變。依據沒有提到的原有特徵（痣、疤、膚質、髮色）照原來的留著；依據沒有的細節不添加、不猜。
- 慢慢變化的照進度寫：剛開始是剛看得出來，到一半是一半的樣子，寫「完成」時才是最後的樣子。
- 寫現在的樣子，一段話，60 字以內。不寫經過、日期、項目的名稱、價錢、店名。
- 「暫時的狀態」會自己消失，不寫進部位。
- 當成第一次見到她的人在描寫：只寫現在看得到的樣子，不和以前比，不寫進度、幾分之幾或目標，也不用部位名稱開頭。
```

## D. 其他

- 查詢 `core.turn.said(話)` → 是或否：這句話去掉空白與標點後，有沒有出現在這一輪的輸入裡（`turn_started` 的 `input`，同樣處理過）。空的話、沒有輸入都是否。`treatment` 與 `courses` 共用。
- `dev/architecture.md`：模組表加 `treatment`；貢獻點表加 `bodyChanges`；整理記憶多一種工作。
- 驗收測試：`M8-support`、`M8-treatment`、`M8-stage-data`、`M8-stage` 四份，照各工單的「驗收條件」（`M8-wiring` 是「整合測試」）一條一個，寫完確認目前是失敗的。`M8-courses`、`M8-campus-data` 的由 `M8-start` 寫。**`M8-support` 那一份先寫**，它才能並行開工。

## 要測的

- 三個理由各跑一次；都沒有時 AI 呼叫次數是 0；5 輪內的第二筆依據會等。
- 這一輪剛記的不處理；撤銷之後不再是依據。
- AI 多寫一個部位、`from` 亂寫、不是 JSON、丟例外：部位不變，後兩種進退避。
- 玩家改過的部位：每個分支都在；之前的依據不會把它改回去；之後療程的下一格以玩家寫的為底稿送出。
- 重播、切換版本、存讀檔後部位相同，而且沒有呼叫 AI。
- 舊存檔：有標籤的四行分好欄；描述原文還在。
- 沒有部位、沒有依據時，提示詞和現在一字不差（除了萃取那一行）。
