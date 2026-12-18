# M5-housing

- 交給：lic-feature（題材模組）
- 目標：居住選項：主角的住處（開局的老小區、租下的地方）、看房（租約的邀約）、搬入（容器、門禁卡）、搬出（東西併到另一個住處、收卡）、最後一個住處不能自己退租、住處的睡眠品質、地圖註記與功能標籤。
- 設計書出處：04 章 §4.2、§6.4–6.5、§9；06 章 §6.5（`residence_binding` 的精神：住處和合約綁在一起）、§6.8（租約）；07 章 §2.2（精力恢復）；`dev/adr/0042-M5組織職業合約住處的模組設計取捨.md` §8；`dev/work/M5-overview.md` §3.4、決定 D10
- 層：題材（`engine/src/modules/common/housing/`）
- 前置：M5-contract（租約、`contract.preview`、`contract_signed`／`contract_ended`）；M5-support（`grant_item`、`revoke_item`、`add_container`、`remove_container`）。
- 可以改的路徑：
  - `engine/src/modules/common/housing/**`（新）
  - `engine/tests/`（把 `engine/tests/pending/M5-housing.test.ts` 移到 `engine/tests/M5-housing.test.ts`）
  - `dev/invariants.md`（INV-69 移到上表）
- 可以用的介面：`kernel/index.ts`；查詢 `core.space.find`、`core.space.within`、`core.people.label`、`contract.get`、`contract.contracts`、`contract.preview`、`inventory.containers`、`inventory.items`、`economy.format`（後三個可選）；後續指令 `offer_contract`、`add_container`、`remove_container`、`grant_item`、`revoke_item`。
- 不可以做的事：
  - 不 import 其他模組；不自己扣錢、加房租（那是租約的條款，`contract` 做）。
  - 不做室友、隱私、房況、搬家費、找房的搜尋（決定 D10）；不做設備欄（決定 D11）。
  - 不改 `modules/common/index.ts`。
- 驗收測試：`engine/tests/pending/M5-housing.test.ts` 全部通過；`npm test`、`npm run typecheck` 不變紅。
- 完成時回報：改了哪些檔、測試結果、和這張單不一樣的地方。

## 1. 資料

```typescript
export interface HousingPlace {
  /** 租約範本 id（contract 的資料；kind 應是 lease） */
  lease: string
  /** 房東：人物 id 或名稱（合約的 party；省略：「房東」） */
  landlord?: string
  /** 睡在這裡的精力恢復倍率（預設 1） */
  quality?: number
  /** 簽約時發的卡（inventory 目錄 id） */
  card?: string
  /** 搬進來時建立的容器 */
  containers?: { name: string; kind: string }[]
}

/** world.modules.housing：地點 id → 出租的資料（開局的住處也寫在這裡，給睡眠品質與退租用） */
export interface HousingData { places: Record<string, HousingPlace> }

/** world.start.modules.housing */
export interface HousingStart { homes: string[] }
```

`checkData`：地點存在；`quality` 是 0.5–1.5 的數；`containers` 的 `name`、`kind` 非空；開局的 `homes` 是存在的地點。範本與卡跨模組，不查（`M5-stage-data` 的測試查）。

## 2. 狀態、查詢

```typescript
export interface HousingState { homes: { place: string; since: GameTime }[] }
```

`dependencies: ['contract']`。住處的租約不存在這裡：要的時候用 `contract.contracts()` 找 `kind === 'lease'`、`subject === place` 的。

| 查詢 | 回傳 |
|---|---|
| `housing.homes()` | 住處的地點 id（依搬入順序） |
| `housing.isHome(locId)` | 這個地點是住處或在住處裡面（`within`） |
| `housing.listing(locId)` | 出租的資料（`HousingPlace` 複本）或 `null` |

## 3. 指令 `ask_lease { place? }`（L1；`['ui', 'intent']`；`label` 看房）

- `validate`：`place` 照 id 或名稱找地點（省略：目前地點）；不在 `places` 裡「這裡不出租」；已經是住處「這裡已經是主角的住處」。
- `resolve`：`dispatch('offer_contract', { template: lease, party: landlord ?? '房東', partyName: core.people.label(landlord) ?? landlord ?? '房東', subject: place })`；事實「看了〈地點名稱〉」。已經有同一份邀約時，後續指令被拒絕（「已經有這份邀約」），照樣進判定摘要。

## 4. 訂閱（搬入、搬出）

| 事件 | 條件 | 做什麼 |
|---|---|---|
| `contract_signed` | `contract.kind === 'lease'`、有 `subject`、不是住處 | `moved_in { place, contract }`；事實「〈地點〉成了主角的住處」；有 `inventory` 時：`containers` 各送 `add_container { id: 'home:' + place + ':' + 序號, name, kind, location: place }`（已經有這個 id 就不送）；有 `card` 時 `grant_item { def: card, ref: 合約 id, from: partyName }` |
| `contract_ended` | `contract.kind === 'lease'`、`subject` 是住處、理由不是 `replaced` | 有另一個住處而且那裡有容器：這裡的每個容器送 `remove_container { id, into: 那裡的第一個容器 }`；這份合約發過的物品（`inventory.items` 裡 `ref` 是合約 id 的）存在時送 `revoke_item { ref }`；`moved_out { place, contract, reason }`；事實「搬離了〈地點〉」；沒有住處了時鉤子「主角沒有住處了」 |

## 5. 規則 `housing.last_home`（合理性；適用 `terminate_contract`）

`contract.get(params.contract)` 是租約、`subject` 是住處、而且住處只剩這一個 → 拒絕「這是主角唯一的住處：先租好下一個地方再退租」（INV-69）。對方終止（`end_contract`）不擋：主角可以被趕出去。

## 6. 貢獻、按鈕、面板、prompt

| 點 | 值 |
|---|---|
| `staminaRecovery(hours)`（`body` 收集） | 目前地點是住處（`isHome`）而且 `quality` 不是 1：`{ factor: quality }` |
| `placeNote(locId)`（`core.space` 收集） | 住處「你的住處」（`icon: 'home'`）；出租而不是住處「出租：月租 ¥X」（`contract.preview(lease).monthly`） |
| `placeFeatures(locId)`（`core.space` 收集） | 住處 → `['residence']`（世界包的 `featureTags.residence` 換成「住處」標籤） |

- 按鈕 `housing.rent`：`label` 看房、`command` `ask_lease`、`params { place: 目前地點 }`、`when`：目前地點出租、不是住處、還沒有這裡的邀約（`contract.offers()` 沒有 `subject` 是這裡的）；`hint`「月租 ¥X，簽約先付 ¥Y」（`contract.preview`）。
- 分頁：宣告 `{ id: 'contracts', title: '合約', icon: 'file', order: 28 }`。
- 面板 `housing.homes`（分頁 contracts，`order` 10）：每個住處一列：名稱、租約的名稱與月租。
- prompt（正文、意圖解析的狀態）：「住處：〈地點〉、〈地點〉」；意圖解析加「玩家想租這裡、看房 → `ask_lease`；退租是解除租約（`terminate_contract`）」。

## 7. 事件

| 事件 | payload | 摘要 | 撤銷 |
|---|---|---|---|
| `moved_in` | `{ place, contract }` | 「〈地點〉成了主角的住處」（`importance` 3） | 不能 |
| `moved_out` | `{ place, contract, reason }` | 「搬離了〈地點〉」 | 不能 |

開局的住處（`start.homes`）在 `initState` 放進 `homes`（`since` 是開局時間），不發事件、不建容器（開局的容器在 `inventory` 的開局資料）。

## 驗收（`engine/tests/pending/M5-housing.test.ts`）

- 開局的住處、開局的租約（`contract` 的開局資料）。
- 看房按鈕只在出租的地方、提示有月租；按下去 → 邀約；簽約 → 住處、容器、卡（`ref`）、先付的錢與月租（合約的條款）。
- 住處的地圖註記與功能標籤；睡眠品質（`staminaRecovery`）。
- 有兩個住處時退掉一個：容器併過去、卡收回；最後一個不能自己退租；對方終止可以（卡收回）。
- 不出租的地方被拒絕；重播一致。
