# M1-rulings-ui

- 交給：lic-ui
- 目標：配合 M1 裁決批（引擎，ADR 0019、0020）更新介面的 e2e 測試：世界包角色的在場規則改了（WB-3），白箱的 WB-3 測試從「預期失敗」改成一般的測試，白箱腳本裡自己算的「期望的在場」改成新規則。介面的程式不必改。
- 設計書出處：02 章 §2.2.1（人物標籤）、03 章 §7（狀態欄的在場）、04 章 §5（時段）；`dev/adr/0020-常駐地點與時段.md`、`dev/adr/0019-限制寫在提示詞.md`
- 層：介面
- 可以改的路徑：
  - `ui/tests/e2e/whitebox-m1.spec.ts`
- 可以用的介面：
  - `presentNpcIds(s)`（`engine/src/pipeline/context.ts`）：狀態欄已經用它，不必改
  - `dayPartIndex(parts, t)`（`engine/src/world/calendar.ts`，kernel 公開入口 `engine/src/kernel/index.ts` 也有）
- 不可以做的事：
  - 不改 `engine/`。
  - 不在介面元件裡寫在場的規則（`StatusPanel.vue` 照樣呼叫 `presentNpcIds`）。
  - 不 commit。

## 引擎介面有什麼變了

| 東西 | 在哪裡 | 說明 |
|---|---|---|
| 在場（`presentNpcIds`） | `engine/src/pipeline/context.ts` | 世界包角色在常駐地點不再一律在場。以萃取最後一次把她放進人物標籤的紀要為準：那一筆和現在在同一個時段時，那一筆在這個地點標 `present` 才在場；之前的時段或從來沒有記錄過，就在常駐地點。場景模式的參與者、上一筆紀要在這裡的 `present` 照舊 |
| 時段 | `World.dayParts`、`DEFAULT_DAY_PARTS`、`dayPartIndex`、`dayPartOf` | 預設是 04 章 §5 的五個時段（02:00、06:00、09:00、18:00、22:00 開始）；世界包的 base 包可以自己定 |
| 主角的稱呼（BND-9） | `TurnResult.warnings` | 萃取把名單上別人的名字或稱呼寫成主角的稱呼時不記，多一條警告：「「小周」是周以寧的稱呼，沒有記成林夏的稱呼」。畫面現有的警告列表照樣顯示 |
| 預設篇幅（P-4） | `defaultPromptSet().narrationLength` | 1500–2000 字；提示詞組版本 2。存在 localStorage 的舊預設（600–1500）讀進來時換成新預設，玩家改過的不動。提示詞畫面不必改 |

## 要做的事

1. `whitebox-m1.spec.ts` 的「白箱 WB-3：正文寫室友出門了，狀態欄的在場不再列出她」：拿掉 `test.fail(true, …)` 那一行與上面「待架構師決定」的註解（改成一句：規則見 ADR 0020）。
2. 同一個檔案的每輪檢查（約第 159 行「在場：引擎的規則」）：期望的在場改成 ADR 0020 的規則。照下面寫（`st` 是存檔的狀態，`WORLD_CHAR` 是世界包的角色；魔都迷途的世界包沒有 `dayParts`，用預設）：

   ```typescript
   import { dayPartIndex } from '../../../engine/src/world/calendar'

   // 在場：引擎的規則（ADR 0020）：場景參與者＋上一筆紀要在這裡的 present＋世界包角色在常駐地點
   //（同一個時段以最後一次記錄她的紀要為準，下一個時段回到常駐地點）
   const expectIds = new Set<string>(st.scene?.participants ?? [])
   if (rec.location === st.locationId) for (const c of rec.characters) if (c.role === 'present') expectIds.add(c.id)
   const now = dayPartIndex(undefined, st.time)
   for (const c of Object.values(WORLD_CHAR)) {
     if (c.locationId !== st.locationId || expectIds.has(c.id)) continue
     const seen = [...st.records].reverse().find((r) => r.characters.some((x) => x.id === c.id))
     const tag = seen?.characters.find((x) => x.id === c.id)
     if (seen && dayPartIndex(undefined, seen.time) === now) {
       if (tag!.role === 'present' && seen.location === st.locationId) expectIds.add(c.id)
     } else expectIds.add(c.id)
   }
   ```

   `State` 型別要有 `records`（含 `characters`、`time`、`location`）；沒有就補上。從 `engine/` 用相對路徑 import 純函式在 Playwright 的測試裡可以用（`world/calendar.ts` 只 import `core/types.ts`）；不行的話照 `DEFAULT_DAY_PARTS` 的五個開始時刻自己寫一個同樣的函式，並註明出處。
3. 跑 `npm run build` 與 `npm run e2e:ui`。`e2e:ai`（真 AI）不必重跑。

## 驗收

- `ui/` 下 `npm run build` 通過。
- `npm run e2e:ui` 全過：「白箱 WB-3」在 desktop 與 mobile 都是一般的通過（現在是「Expected to fail, but passed」，算紅）。其他 e2e 測試不受影響。

## 完成時回報

改了哪些檔、測試結果，以及介面其他自己算「在場」的地方（若有）。
