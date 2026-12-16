# ADR 0017：kernel 要用的模組能力（不寫死模組名稱）

- 日期：2026-12-16
- 狀態：採用
- 來源：審查報告 `dev/reviews/2026-12-16-M1.md` 的 L-4（低）
- 相關：ADR 0001（三層切分）、ADR 0009（L3 實體）、ADR 0013（地點動作）、ADR 0014（場景模式）；`dev/architecture.md` §2；INV-10、INV-30

## 背景

kernel 的開頭寫著「kernel 本身不認得任何具體的系統」，但有兩處直接用了核心模組的查詢名稱：

- `Kernel.actions`：`ctx.query('core.space.find', 目前地點)`，取地點定義的 `actions`（`at: 'listed'` 的按鈕）。
- 內建的狀態欄「場景」：`ctx.query('core.people.label', id)`，參與者的名稱。

管線（`pipeline/session.ts` 的 `locationOf`、`personName`）也用同樣的字串。兩處都有退路（世界包的地點、id），所以不會壞；但 kernel（L2）因此知道了 L4 模組的公開名稱，分層測試抓不到（是字串，不是 import）。

## 選項

| 選項 | 說明 | 缺點 |
|---|---|---|
| A. 改用 L3 實體：`ctx.entities.find('location', id)`、`ctx.entities.find('npc', id)` | 已有的機制 | `EntityRef` 只有 id、名字、別名、分辨用的描述，沒有地點的 `actions`；還是寫死了種類名稱 `'location'`、`'npc'`（也是模組登記的） |
| B. 在 architecture.md 明文把這兩個查詢列為 kernel 可以依賴的核心契約 | 不用改程式 | 契約只寫在文件裡；換一套世界觀時提供者的 id 一定要叫 `core.space`；分層測試沒辦法區分「契約」與「偷用」 |
| C. kernel 定義自己要的能力（型別化的介面），模組用 `GameModule.services` 提供 | kernel 只認得自己定義的介面；提供者是誰無所謂；型別檢查簽名；一項能力最多一個提供者（重複時建立 kernel 就報錯）；沒有提供者時 kernel 有退路 | 多一個掛點 |

## 決定

**C**，外加分層測試抓字串依賴。

```typescript
// engine/src/kernel/types.ts
interface KernelServices {
  /** 地點的定義（世界包的與敘事生成的；含別名；複本）。只認 id；不認得時 undefined */
  locationDef(ctx: ModuleContext, id: string): LocationDef | undefined
  /** 人物給人看的名稱（同名的加上分辨）；不認得時 undefined。主角由 kernel 自己處理 */
  personLabel(ctx: ModuleContext, id: string): string | undefined
}
interface GameModule { services?: Partial<KernelServices> }
```

- 提供者：`core.space` 提供 `locationDef`，`core.people` 提供 `personLabel`。
- kernel 的入口（只讀，`read` 階段）：`Kernel.locationOf(ctx, id)`（沒有提供者或不認得時用 `world.locations[id]`）、`Kernel.personLabel(ctx, id)`（主角 → 主角的名字；其他 → 提供者 → 人物或世界包角色的名字 → id）。
- 管線的 `locationOf(s, id)`、`personName(s, id)` 改成呼叫這兩個入口；介面照舊用管線的函式，不受影響。
- 模組之間照舊用 `ctx.query('模組 id.查詢名')`：`core.space.find`、`core.people.label` 等查詢保留。`services` 只給 kernel 與管線用，不是模組之間的通道。
- 能力的名稱刻意不和實體種類同名（`locationDef` 不是 `location`），免得被字串檢查誤判。
- 要加一項能力之前先問：換一套世界觀，這一項還用得上嗎？只有任何世界都有的東西（地點、人物）才放這裡。

分層測試（`tests/layers.test.ts`，INV-30）：從核心、題材、每一套世界觀與測試用模組收集模組 id 與實體種類，掃 core / infra / kernel / pipeline 的程式碼（註解以外）的字串常值：

- core / infra / kernel / pipeline：不出現模組 id，也不出現「模組 id.查詢名」。
- core / infra / kernel：也不出現實體種類（`npc`、`location`……）。管線可以 import 核心模組的登錄檔，記帳要用實體種類，所以不檢查。
- 樣板字串只看 `${…}` 之外的片段；動態組出來的名稱抓不到（這是測試的極限，靠審查）。

## 後果

- kernel 不認得任何具體模組：換掉 `core.space`（例：一套用別種空間模型的世界觀）時，新模組提供 `locationDef` 就好，kernel 與管線不用改。
- 場景模式的參與者裡如果有主角，狀態欄顯示主角的名字（原本顯示 id）。
- 審查要注意的：`services` 只能放 kernel 與管線本身要用的東西；模組之間的協作仍是查詢、訂閱、後續指令（ADR 0012）。
