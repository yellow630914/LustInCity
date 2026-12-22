# M7-relations

- 交給：lic-feature
- 目標：玩家可以直接改好感、信任、態度；籌碼（`leverage`）的數字拿掉，只留一句話的理由「你欠周以寧 ¥500」。
- 設計書出處：12 章 §1；06 章 §5.5（私人借款）；`dev/adr/0046-玩家直接改資料（立刻生效、不退回、移除人物）.md` §1–§4；`dev/adr/0047-不做社會網絡模組.md` §3；介面說明 `dev/work/M7-core.md`
- 層：題材模組（改既有的 `relations`、`economy`）與世界包的一個欄位
- 前置：`M7-core`（已完成）。可以和 `M7-phone`、`M7-ui`、`M7-world-ui` 同時做；不能和 `M7-stage-data` 同時做（同一個 `base.json`）。
- 可以改的路徑：
  - `engine/src/modules/common/relations/index.ts`、`data.ts`
  - `engine/src/modules/common/economy/index.ts`、`data.ts`、`types.ts`（只動 `leverage`）
  - `engine/src/worlds/lustincity/data/base.json`（**只刪** `modules.economy.leverage` 一行）
  - `engine/tests/M3-relations.test.ts`、`M3-economy.test.ts`、`M3-life.test.ts`、`M3-wait-until.test.ts`、`M4-rewind.test.ts`（期望與測試資料）
- 可以用的介面：`CommandHandler.instant`、`PanelButtonDef.ask.value`、查詢 `core.people.active`／`core.people.label`（`engine/src/kernel/types.ts`、`dev/work/M7-core.md` §1）；既有的 `findNpc`、`clampValue`、`numberOf`、`attitudeOf`、`tidy`（`relations/index.ts`、`data.ts`）
- 不可以做的事：
  - 不改 `adjust_relation`、`set_attitude` 的規則；不改借錢與還錢的判定。
  - 不讓萃取或意圖解析用 `set_relation`（來源只有 `ui`）。
  - 不改 `ui/`。`ui/tests/e2e/life.spec.ts` 找「籌碼」的那一條在 `M7-ui` 改，這張做完到那時會紅，回報就好。
  - 不 commit。
- 驗收測試：`engine/tests/pending/M7-relations.test.ts` 全部通過；`npm run typecheck`、`npx vitest run tests/layers.test.ts` 與上面列的五個測試檔通過。
- 完成時回報：改了哪些檔、每一條既有期望的更動與原因、遇到的設計書問題。

## 1. `set_relation`

```typescript
{ type: 'set_relation', tier: 1, sources: ['ui'], instant: true, label: '改關係',
  params: { npc, affinity?, trust?, attitude? } }
```

- 寫改完的值，不是變化量。沒寫的欄位不動。`affinity`、`trust` 四捨五入、夾在 −100–100。`attitude` 照既有的長度截斷；空字串＝清空。數字也收字串（輸入框送來的是字串）；空字串或看不懂的算錯。
- 拒絕的理由（照順序）：找不到人或主角 → `findNpc` 的理由；數字看不懂 →「要寫數字」；每一欄都和現在一樣、或一欄都沒給 →「沒有要改的」。
- 事件 `relation_set { npc, set: { affinity?, trust?, attitude? } }`：
  - `set` 只放真的有變的欄位，都是絕對值。reducer 只改這幾欄，沒有紀錄時從 0／0 開始，最後 `tidy`。這個事件會在別的分支上執行，所以不能寫成增量、不能丟錯。
  - 摘要：「周以寧：好感改成 50、信任改成 30、態度改成「覺得你變了」」；清空時「態度清空」。圖示 `heart`。不提供 `undo`（再改一次就好）。
- `relation_changed`、`attitude_set` 的 `canUndo`：同一個人之後有過 `relation_set` 時不能撤銷。撤銷寫的是反向的變化量，會把玩家改的值又改掉。在 `ctx.state.events` 裡找序號比它大的 `relation_set` 就好（只有玩家手動改才有，很少）。
- 面板 `relations.person`：好感、信任、態度三列各多一個按鈕「改」，指令 `set_relation`、參數 `{ npc: subject }`：

  | 列 | `ask` |
  |---|---|
  | 好感 | `{ param: 'affinity', label: '好感（−100 到 100）', kind: 'number', value: '20' }` |
  | 信任 | `{ param: 'trust', label: '信任（−100 到 100）', kind: 'number', value: '15' }` |
  | 態度 | `{ param: 'attitude', label: '對方怎麼看你（清空也可以）', value: 現在的態度或空字串 }` |

  沒有態度時，態度那一列照樣在（既有的「還不清楚」），一樣有按鈕。按鈕要不要顯示是介面的事（平常收起來）。
- 狀態欄的「人際」不列移除過的人：用 `core.people.active` 過濾。資料不刪。
- 清單、查詢 `relations.all` 照舊回傳全部紀錄。

## 2. 籌碼改成一句話

1. 貢獻點 `leverage` 的值從 `{ value, why }` 改成字串。`relations` 收集時照模組載入順序，每個值去頭尾空白；空字串、不是字串的略過，不丟錯。檔頭的說明與 `LeverageInfo` 一起改。
2. `economy` 的貢獻：這個人是債主而且還有欠款時，回「你欠周以寧 ¥1,500」（多筆加總，名字用 `core.people.label`，金額用既有的格式化）；沒有欠款時 `null`。
3. `economy` 的資料拿掉 `leverage: { per, points, max }`：型別、預設值、解析、`checkData`。世界包還留著這個欄位時略過，不算資料問題。
4. `relations`：
   - 查詢 `relations.leverage` 回傳 `string[]`；`relations.get`、`relations.all` 不再有 `leverage`。
   - 人物檔案的一行：「關係：好感 20、信任 15；你欠周以寧 ¥1,500；對方怎麼看你：……」，多句用「；」接。沒有關係紀錄、只有欠款時照樣有這一行（「關係：好感 0、信任 0；你欠阿Ken ¥300」）。
   - 人物框：「籌碼」的數值條拿掉；有理由時多一節，標題「把柄與人情」，一句一列；沒有時整節不列。
   - 有理由、沒有關係紀錄時，原本靠 `lev.value` 判斷要不要顯示的地方改看有沒有句子。
5. 舊存檔：籌碼是衍生值，從來沒有存進狀態，不用處理。

## 3. 會變紅、要改期望的既有測試

試做時量到 10 條、4 個檔：

| 檔 | 哪些 |
|---|---|
| `M3-relations` | 開局 `get` 的 `leverage`、籌碼整組、指令清單多了 `set_relation`、人物檔案的關係行、人物頁面板第三列、INV-47 的籌碼 |
| `M3-economy` | 「意圖解析直接借到……籌碼的貢獻」「籌碼：欠得多就多……」 |
| `M3-life` | 借錢之後的籌碼 5 |

`M3-economy`、`M3-wait-until`、`M4-rewind` 的測試資料裡有 `leverage` 欄位，無害，順手刪掉。INV-47 的測試只留好感、信任那一半；`dev/invariants.md` 由 lic-architect 改。其他測試變紅時先停下來看是不是改錯了。
