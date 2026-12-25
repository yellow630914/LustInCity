# goods-tab：世界書畫面的「商品」頁

- 交給：lic-ui
- 目標：世界包清單寫出每個包有幾件商品；世界書畫面多一個和「條目、角色、地點」並列的「商品」頁，可以查看、搜尋、篩選、新增、修改、刪除、還原衣物、用品、刺青圖案。
- 設計書出處：01 章 §4.6（完整規則）、05 章 §6.7、07 章 §2.8 最後一條；`dev/adr/0072-世界書的商品清單（模組宣告、只存改過的那一筆）.md`；`dev/architecture.md` §45
- 層：介面
- 前置：引擎這半邊已完成（`engine/src/world/lists.ts`、`WorldPack.edits`、`worldLists`）
- 可以改的路徑：`ui/src/stores/world.ts`、`ui/src/views/WorldView.vue`、`ui/src/components/world/GoodsPage.vue`（新）、`ui/tests/e2e/world-goods.spec.ts`（新）、`ui/README.md`（世界書畫面那一段）
- 可以用的介面（都是純函數，不改輸入）：
  - `@engine/pipeline/session`：`worldLists(modules)`
  - `@engine/world/lists`：`packCounts`、`listParts`、`listRows`、`rowFilters`、`findRows`、`shownFields`、`saveEntry`、`removeEntry`、`restoreEntry`、`PART`；型別 `ModuleList`、`ListField`、`ListRow`
  - `@engine/world/pack`：`mergePacks`
- 不可以做的事：
  - 不改 `engine/`。欄位、範圍、選項、檢查都在引擎；畫面**不寫死**「衣物」「用品」「刺青」或任何欄位名稱，一律照宣告畫（之後多一份清單，畫面不用改）。
  - 不碰 `stores/game.ts`、條目頁與角色頁的行為。
  - 不做一次改很多筆、不做排序選項。
  - 不 commit。
- 驗收：`npm run build` 通過；`npm run e2e:ui` 全綠，含新的 `world-goods.spec.ts`（桌機與手機兩個專案都跑）；桌機、手機各兩張截圖（清單、編輯中）。
- 完成時回報：改了哪些檔、e2e 結果、截圖路徑、需要引擎改的事。

## 1. store（`stores/world.ts`）

```ts
const LISTS = worldLists(WORLD_DEF.modules)                 // 模組宣告的清單，固定不變，不用 ref
/** 不含「玩家修改」的世界：列商品、還原時要和它比 */
const below = computed(() => mergePacks(/* activePacks() 去掉最後的 overrides，一樣做 JSON 複本 */))
```

- `PackSlot.count` 改成 `counts: string[]`：依序是「N 條條目」「N 個地點」「N 個角色」，後面接 `packCounts(p, LISTS).map((c) => c.text)`；**0 的都不寫**。全部是 0 時清單寫「沒有內容」。
- 「玩家修改」那一列同樣的寫法：條目、角色、`packCounts(overrides, LISTS)`（文字已經含「刪掉 N 件衣物」）、停用 N 人；都沒有時寫「還沒有修改」。
- `saveGoods(list, at, draft): string | null`：呼叫 `saveEntry(list, below.value, overrides.value, at, draft)`；`ok` 是假的就回傳 `reason`，真的就把 `edits` 寫回去。成功時也要讓畫面知道那一筆現在的 `of`（新增、改名後選中的還是它），回傳形狀自己定。
- `removeGoods(list, at)`、`restoreGoods(list, at): string | null` 同理（`restoreEntry` 也可能回理由）。
- 寫回 `overrides.value.edits` 前做一次 JSON 複本；是空清單時 `delete overrides.value.edits`（和 `removeCharacters` 一樣）。
- `load`、匯出、匯入、「清除」不用改：`sanitizeWorldPack` 認得 `edits`，舊的「玩家修改」沒有這個欄位也照讀。
- 匯入一份「玩家修改」（`meta.id` 是 `user-overrides`）時和內建包一樣換一個新的 id，否則會和自己的那一份搞混。
- **存不進瀏覽器要說**：現在 `localStorage.setItem` 失敗時不出聲。改成記一個 `saveFailed`（ref），世界書畫面最上面顯示「瀏覽器存不下了：這次的修改關掉頁面就會不見。可以先匯出「玩家修改」。」；之後存成功就消失。

## 2. 世界包頁

- 每一列的小字用 `counts.join(' · ')`。例：服裝庫「1,035 件衣物」；刺青與紋身「22 件用品 · 76 款刺青」；基本包「N 個地點 · N 個角色 · 54 件用品」。
- 「清除」的確認文字改成「清除世界書畫面裡做過的所有修改（條目、角色與商品）？」。
- 匯入的通知把條目數換成同一組件數（0 的不寫）。
- 上面的說明：「addon 包增加或覆蓋條目、地點、角色與商品。」

## 3. 商品頁（`GoodsPage.vue`；`WorldView.vue` 的 `PAGES` 加 `{ id: 'goods', label: '商品', icon: 'handbag' }`，放在角色後面）

版面沿用條目頁：左邊清單、右邊編輯區（`.split`）；720px 以下單欄。

**最上面**：一排小頁籤，每份清單一個（`list.title` 加件數，不含刪掉的）；`listParts(list, below.modules)` 是空的（所在的世界包都關掉了）那一份不列。下面一行 `list.note`。

**清單**

- `rows = computed(() => listRows(list, below, overrides))`；搜尋與篩選另外用 `findRows(rows, …)`，打字時不要重算 `rows`。
- 搜尋框（名稱、描述、選項的名字都找得到，空白分開是「都要有」）；`rowFilters` 每一項一個下拉（第一個選項「全部〈label〉」，其他寫「〈name〉（件數）」）；再一個狀態下拉：全部、改過、新增、刪掉。
- 寫出「符合的 N 件」（單位用 `list.unit`，例：「24 件衣物」）；沒有符合的寫「沒有符合的」。
- 每一列：名稱、小字 `row.brief`；狀態 chip：`changed`「改」、`added`「新增」、`removed`「已刪掉」（整列變淡，`off`）；`same` 不加。`:key` 用 `row.id`。
- **1,035 件要順**：一次只畫 100 列，捲到底（`IntersectionObserver` 看清單最後的一格）再加 100；搜尋、篩選、換清單時回到 100 並捲回最上面。不要用虛擬捲動套件。
- 「新增」按鈕在搜尋框旁邊。

**編輯區**：依 `shownFields(list.fields(below), draft)` 的順序畫，每一格寫 `label`，有 `hint` 的在下面一行小字。

| `kind` | 畫成 | 寫進 draft |
|---|---|---|
| `text` | 單行輸入 | 字串 |
| `long` | 多行（3 行） | 字串 |
| `number` | 數字輸入（`min`、`max` 帶上），後面寫 `unit` | 輸入的字或數字；空白就留空白，引擎會說 |
| `flag` | 打勾 | `true`／`false` |
| `choice` | 下拉；不是 `required` 的第一個是「（不填）」。`options` 是空的畫成單行輸入 | 選項的 `id`；資料寫的是名稱時也要選得中（比 `id` 或 `name`） |
| `choices` | 已選的排成一排可以點掉的 chip（照順序），後面一個「加一個」下拉列還沒選的 | `id` 的陣列，**順序要留著**（衣物的第一個風格是主要的） |
| `words` | 單行輸入，用「、」接起來 | 輸入的整句字串，交給引擎拆（逗號不是分隔） |

- `draft` 是 `row.item` 的複本。換 `kind`（種類）時其他欄位的內容留在 draft，引擎存的時候才拿掉用不到的。
- 有 `list.part` 的清單（用品）：編輯區最上面寫是哪一家（`part` 加名稱）；新增時是一個下拉（`listParts`），預設是現在篩選的那一家、沒有就第一家；已經有的不能換店。
- 按鈕：
  - `same`：「刪除」「儲存」
  - `changed`：「還原」「刪除」「儲存」
  - `added`：「刪除」「儲存」
  - `removed`：欄位唯讀（或只列內容），只有「恢復」（＝ `restoreGoods`）
  - 新增中：「取消」「儲存」
- 刪除不用再問一次（隨時可以恢復）；只有刪 `added` 的要問「刪掉「〈名稱〉」？這是你自己加的，刪了就沒有了。」
- 儲存失敗把引擎給的理由寫在按鈕旁邊（`warn-text`），draft 不動。成功時通知「已儲存」，選中的還是那一筆，內容換成清理過的（例：價錢填 -5 會變成 1）。
- 每次存、刪、還原都 `emit`／設定既有的 `dirty`：離開世界書畫面時 `game.refresh()` 讓進行中的遊戲換成新的。編輯區下面一行小字：「離開這個畫面後，進行中的遊戲就用新的。已經買到的、配送中的東西不變。」

`data-testid`：`goods-tab-〈list.id〉`、`goods-search`、`goods-filter-〈欄位 id〉`（哪一家是 `goods-filter-*`）、`goods-state`、`goods-count`、`goods-row`、`goods-new`、`goods-form`、`goods-field-〈欄位 id〉`、`goods-part`、`goods-save`、`goods-remove`、`goods-restore`、`goods-cancel`、`goods-error`；存不進瀏覽器的那一行 `world-save-failed`。

## 4. 手機

- 720px 以下：清單在上、編輯區在下；清單高度最多 45vh。點一列後把編輯區捲進畫面；編輯區最上面有「回清單」（只在手機出現）。
- 篩選的下拉可以換行，不可以把畫面撐寬（沒有左右捲動）。按鈕至少 40px 高。

## 5. e2e（`ui/tests/e2e/world-goods.spec.ts`；寫法照 `world-people.spec.ts`；1–6 桌機與手機都跑）

1. **件數**：世界包頁，服裝庫那一列寫「1,035 件衣物」，沒有條目、地點、角色那幾段；每一列用「 · 」拆開後，沒有一段是「0 條條目」「0 個地點」「0 個角色」或「0 件…」開頭的（要比整段，「10 個」也含「0 個」）；「玩家修改」寫「還沒有修改」。
2. **找得到**：商品頁，衣物頁籤寫 1,035；清單只畫 100 列，捲到底後變多；搜尋「旗袍」後每一列都和旗袍有關、數字變小；再選一個風格篩選，數字再變小或相同；清空後回到 1,035。
3. **改、還原**：挑一件衣物，價錢改成 1、描述改掉、儲存 → 清單那一列有「改」、小字「1 元」→ 重新整理後還在 → 世界包頁「玩家修改」寫「1 件衣物」→ 回來按還原 → 沒有「改」，價錢回來，「玩家修改」又是「還沒有修改」。
4. **新增、檢查、刪除**：在用品選一家店、按新增；名稱空白時存不進去並寫出理由；名稱填那家店已經有的 → 「已經有「…」了」；填好存 → 清單有「新增」；刪除 → 沒有這一列。
5. **刪掉內建的、恢復**：刪掉一款刺青 → 那一列變淡、寫「已刪掉」；狀態篩「刪掉」只剩它；世界包頁寫「刪掉 1 款刺青」；恢復後沒有痕跡。
6. **種類換欄位**：用品新增時種類選「情趣用品」才出現「怎麼用」；換成「其他」就不見。
7. **進遊戲**（桌機就好，照 `shop.spec.ts` 的方式開一局、進便利店，用假的 AI）：先開局，再到世界書把便利店的咖啡改成 25 元、刪掉雨傘 → 回到遊戲，店裡的咖啡是 ¥25、沒有雨傘；買一杯，物品的說明是改過的；再把咖啡還原 → 手上那一杯不變、店裡變回原價。
8. **匯出再匯入**：改一件後匯出「玩家修改」→ JSON 有 `edits` 一筆 → 「清除」→ 匯入剛才的檔 → 世界包清單多一個包，寫「1 件衣物」，商品頁那一件是改過的樣子（狀態是一般的，因為它來自匯入的包，不是玩家修改）。
9. **舊資料**：先在 localStorage 放一份沒有 `edits` 的「玩家修改」（改過一條條目），開啟後條目的修改還在、商品頁正常。
10. **存不下**：讓 `localStorage.setItem` 丟錯，改一件 → 出現 `world-save-failed`；畫面上的修改還在。

手機另外驗：`document.documentElement.scrollWidth` 不超過視窗寬；點一列後編輯區看得到。
