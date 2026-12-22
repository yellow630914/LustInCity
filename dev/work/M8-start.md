# M8-start

- 交給：lic-architect
- 目標：三個小掛點：開局的勾選項目、模組可以請便宜的 AI 開一份清單、例行的行程；寫 `M8-courses` 與 `M8-campus-data` 的驗收測試。
- 設計書出處：15 章 §2、§4；01 章 §4.5；02 章 §2.3；06 章 §7；`dev/work/M8-overview.md` §7；ADR 0049 §2、§5、§6；ADR 0006、0026、0030
- 層：核心
- 前置：`M8-core`（同樣會改 `maintain.ts` 與開局的部位）
- 可以改的路徑：`engine/src/world/`（新檔 `start.ts`、`types.ts`、`pack.ts`）、`engine/src/pipeline/maintain.ts`、`engine/src/modules/core/calendar.ts`、`engine/tests/`、`dev/architecture.md`、`dev/invariants.md`
- 不可以做的事：不動 kernel；不新增 AI 任務種類；核心不出現「學生」「課程」；不做開局劇本的完整結構（15 章 §2，M10）；不 commit。
- 驗收測試：`engine/tests/M8-start.test.ts`

## A. 開局的勾選項目

```typescript
interface StartDef { /* 既有 */ options?: StartOption[] }

interface StartOption {
  id: string; label: string; hint?: string
  needs?: string                               // 勾了哪一個才出現
  description?: string                         // 取代預設的主角描述
  locationId?: string; npcIds?: string[]       // 取代
  modules?: ModuleData                         // 疊在 start.modules 上；鍵的值是 null 就拿掉那個鍵
  picks?: {                                    // 勾了之後，再從世界資料的一份清單挑幾個
    module: string; from: string               // world.modules[module][from]：每筆要有 id、name
    where?: string                             // 只列這個鍵是 true 的
    to: string                                 // 挑的 id 寫到 start.modules[module][to]
    title: string; default?: string[]
  }
}

/** 沒勾任何項目時回傳原本的 start。純函式 */
function applyStart(world: World, chosen: { id: string; picks?: string[] }[]): StartDef
```

- 疊的規則重用 `mergeModuleData`（照 id 合併、其他取代），只多「null 拿掉」。依 `options` 的順序套用；`needs` 沒勾的略過。
- 世界包的結構檢查：`id`、`label` 必填；`needs`、`picks` 對不上的略過並回報。
- 引擎不分學生或別的；M10 的六個劇本可以寫成「預先勾好的項目加上自己的資料」。

## B. 貢獻點 `upkeepJobs`

模組回傳 `UpkeepJob[]`，`maintain.ts` 在內建的工作之後送出，一樣算進 `UPKEEP_PER_TURN`：

```typescript
interface UpkeepJob {
  key: string; label: string                   // 工作的名稱是 mod:<模組>:<key>
  input: { title: string; text: string }[]     // 給 AI 看的
  spec: string                                 // 「要寫的」
  command: string; params?: Record<string, unknown>   // 結果用這個指令交回去：{ ...params, result: 解析出來的物件 }
  once?: true                                  // 失敗就不再試（模組自己有預設）
}
```

- 用 `summarization`，不新增任務種類。只解析 JSON；內容由收指令的模組檢查。
- 指令由 `system` 送，一定要是登錄它的模組自己的；被拒絕算失敗。寫入在 `kernel.atomic` 裡。
- 形狀不對的貢獻略過。沒有人貢獻時和現在一字不差。
- `once`：這個工作失敗過就不送。沒寫的照既有的 2、4、8 輪退避。

## C. 例行的行程

`add_calendar_entry` 多一個 `routine`，**只有模組用後續指令送的才讀**（和 `ref` 一樣），存在項目上：

- 加入與取消都不進本輪變化、不寫判定結果。
- 不提醒，沒有鉤子。不這樣做的話，每一堂課都會讓安靜的一輪改寫正文。
- 狀態欄只列今天與明天的，免得課把真正的約定擠掉。給正文的兩天內行程、給 AI 的行程清單、衝突標示照舊。
- 結束時照常發 `calendar_entry_ended`。

## 要測的

- 沒有 `options`、有但沒勾：開局和現在完全相同。勾了：地點、人物、模組資料照疊；`null` 的鍵不見了；挑的 id 寫進去；沒勾前提的略過。
- 貢獻一個工作：成功、壞掉的 JSON、指令拒絕、丟例外、按停止；`once` 失敗後不再送；重播、切換版本不呼叫 AI；內建的工作已經三個時排到下一輪。
- 例行的行程：安靜的一輪跨過它還是安靜的；AI 送的 `routine` 沒有作用；狀態欄與衝突。
