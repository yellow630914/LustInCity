# M3-core

- 交給：lic-architect（核心框架）
- 目標：M3 的題材模組要用到、框架還沒有的三個掛點：世界包的模組資料、貢獻點（`ctx.gather`）、面板（`panels`）；加上狀態欄的 `panel`、`collapsed`、`note`，介面指令的標籤進意圖解析，`core.people` 的人物檔案收集關係行，萃取引起的後續指令略過合理性，測試模組 `panelFixture`。
- 設計書出處：01 章 §6（`GameModule`、`uiPanels`）、03 章 §2、§7（狀態欄的摺疊、檔位）、11 章 §2（App 以 `uiPanels` 註冊）；`dev/adr/0030-M3新掛點（模組資料、貢獻點、面板）.md`；`dev/work/M3-overview.md` §2
- 層：核心框架（world、kernel、pipeline、`modules/core`、testing）
- 前置：M2 全部提交（`world/pack.ts`、`kernel/*`、`pipeline/turn.ts`、`pipeline/intent.ts`、`modules/core/people.ts` 在 M2 收尾批裡有改動，以提交後的程式為準）。
- 可以改的路徑：
  - `engine/src/world/types.ts`、`engine/src/world/pack.ts`、`engine/src/world/load.ts`
  - `engine/src/kernel/types.ts`、`engine/src/kernel/kernel.ts`、`engine/src/kernel/index.ts`
  - `engine/src/pipeline/panels.ts`（新）、`engine/src/pipeline/turn.ts`、`engine/src/pipeline/intent.ts`、`engine/src/index.ts`
  - `engine/src/modules/core/people.ts`
  - `engine/src/testing/fixtures.ts`
  - `engine/tests/`（含把 `engine/tests/pending/M3-core.test.ts` 移到 `engine/tests/M3-core.test.ts`）
  - `dev/architecture.md`、`dev/invariants.md`、`dev/adr/0030-M3新掛點（模組資料、貢獻點、面板）.md`（狀態改成採用、補實作）
- 不可以做的事：
  - 不寫任何題材模組（`modules/common/*`）的內容；不改 `ui/`。
  - 框架的程式碼不寫死模組 id、查詢名與貢獻點以外的模組概念（`tests/layers.test.ts`；貢獻點的名稱只出現在收集它的模組裡，`core.people` 收集 `personProfile` 可以）。
  - 不做不經回合的即時指令（ADR 0030 決定 4）。
- 驗收測試：`engine/tests/pending/M3-core.test.ts` 全部通過；`npm test`、`npm run typecheck` 不變紅；`cd ui && npm run build` 通過（新欄位都是可選的，ui 不用改）。
- 完成時回報：改了哪些檔、測試結果、和這張單不一樣的地方（寫進 ADR 0030 的「實作」）。

## 要做的事

### 1. 世界包的模組資料（`world/`）

```typescript
// world/types.ts
export interface WorldPack {
  // …既有欄位
  /** 題材與世界觀模組的資料表（模組 id → JSON 物件）；格式由各模組定義（ADR 0030） */
  modules?: Record<string, Record<string, unknown>>
}
export interface StartDef {
  // …既有欄位
  /** 開局的模組初始值（模組 id → JSON 物件）：開局的錢、衣服、關係……；模組的 initState 讀 */
  modules?: Record<string, Record<string, unknown>>
}
export interface World {
  // …既有欄位
  /** 所有包合併後的模組資料；loadWorld / mergePacks 一定會填（沒有時是 {}）。型別可選：舊的 World 字面值不用改 */
  modules?: Record<string, Record<string, unknown>>
}
```

- `sanitizeWorldPack`：
  - `r.modules` 是物件時，每個值是 JSON 物件（不是陣列、不是 null）才保留（`structuredClone`）；不是的丟掉，問題 `{ where: 'modules.<id>', message: '模組資料要是物件，已略過' }`。
  - `r.start.modules` 同樣處理，問題的 `where` 是 `start.modules.<id>`；放進 `pack.start.modules`（沒有就不寫這個欄位）。
- `mergeModuleData(a, b)`（匯出）：回傳新物件，不改輸入。對 `b` 的每個模組 id：`a` 沒有 → 深拷貝 `b` 的；兩邊都有 → 逐鍵：
  - 兩邊都是陣列、而且兩邊每個元素都是有字串 `id` 的物件 → 依 `id` 合併：`a` 的順序，同 id 由 `b` 的整筆取代，`b` 新的 id 依序接在後面；
  - 兩邊都是物件（不是陣列）→ 淺合併 `{ ...a[k], ...b[k] }`；
  - 其他 → `b` 的值。
- `mergePacks`：`modules` = 所有包依序 `mergeModuleData`（**所有**包，不只 base；從 `{}` 開始）；`start`（含 `start.modules`）照舊取 base。
- `exportWorldPack` 不用改（JSON 原樣），測試確認來回一致。

### 2. 模組的資料檢查與開局

```typescript
// kernel/types.ts，GameModule
/** 世界資料的問題（給人看的句子，例：「物品目錄的 white_shirt 沒有名稱」）。只讀 world */
checkData?(world: World): string[]
```

- `Kernel.dataProblems(world): { module: string; problem: string }[]`：依模組順序收集。
- 開局：模組在 `initState(world, state)` 讀 `world.start?.modules?.[自己的 id]`（框架不用改；`architecture.md` §4 寫明這個慣例：資料缺的欄位用模組的預設；讀進來的值要做結構檢查與夾值，不信任資料）。

### 3. 貢獻點

```typescript
// kernel/types.ts
export type ContributionFn = (ctx: ModuleContext, ...args: any[]) => unknown
export interface Contribution<T = unknown> { module: string; value: T }

// GameModule
/** 貢獻點（ADR 0030）：點的名稱 → 這個模組的貢獻。點由收集它的模組定義（名稱、參數、值的形狀）；唯讀 */
contributes?: Record<string, ContributionFn>

// ModuleContext
/** 收集某個貢獻點的值：依模組順序；回傳 null / undefined 的不列；在唯讀範圍執行（不能擲骰、送後續指令、進出場景） */
gather<T = unknown>(point: string, ...args: unknown[]): Contribution<T>[]
```

- kernel 建構時依模組順序登記；`ctx.gather` 在 `readOnly` 裡呼叫每個貢獻（判定中呼叫也一樣是唯讀：貢獻裡 `ctx.dispatch`、`ctx.rng` 會丟 `KernelError`），結束後回到原本的 phase。
- 貢獻丟出的其他錯誤照樣往外丟（寫錯程式）。

### 4. 面板

```typescript
// kernel/types.ts
export interface PanelButtonDef {
  label: string
  /** 開放給介面（sources 含 ui）的指令 */
  command: string
  params?: Record<string, unknown>
  /** 按下去要先問玩家一個值（例：還多少錢、套裝叫什麼）；填進 params[param] */
  ask?: { param: string; label: string; kind?: 'text' | 'number'; placeholder?: string }
  hint?: string
}
export interface PanelRow {
  id: string
  label?: string
  text?: string
  /** 第二行小字 */
  sub?: string
  kind?: 'text' | 'meter' | 'tags'
  value?: number
  /** 數值條的下限（預設 0；好感這類 −100–100 的寫 -100） */
  min?: number
  max?: number
  tags?: string[]
  /** 淡色（例：不在身邊的衣物） */
  muted?: boolean
  /** 強調（warn：逾期、不夠；good：剛好、達標） */
  emphasis?: 'warn' | 'good'
  buttons?: PanelButtonDef[]
}
export interface PanelSection { id: string; title?: string; note?: string; collapsed?: boolean; rows: PanelRow[] }
export interface PanelDef {
  /** 全域唯一，慣例「模組 id.名稱」 */
  id: string
  title: string | ((ctx: ModuleContext, subject?: string) => string)
  icon?: string
  /** 小的在前；預設 100 */
  order?: number
  /** game：遊戲的面板（工具列、狀態欄打開）；person：人物對話框裡的一頁，subject 是 'pc'（主角）或人物 id。預設 game */
  scope?: 'game' | 'person'
  /** game 面板：在介面的工具列放一個入口 */
  toolbar?: boolean
  when?(ctx: ModuleContext, subject?: string): boolean
  /** 回傳 null 或空陣列時不顯示 */
  render(ctx: ModuleContext, subject?: string): PanelSection[] | null
}

// GameModule
panels?: PanelDef[]

// 引擎算好的（給介面）
export interface PanelButtonView {
  label: string
  command: { type: string; params: Record<string, unknown> }
  ask?: PanelButtonDef['ask']
  hint?: string
  /** 有值時灰掉，這是理由（不含行動名稱）；和真的送出時被拒絕的理由相同（INV-26） */
  disabled?: string
}
export interface PanelRowView extends Omit<PanelRow, 'buttons'> { buttons?: PanelButtonView[] }
export interface PanelSectionView extends Omit<PanelSection, 'rows'> { rows: PanelRowView[] }
export interface PanelView {
  id: string
  /** 登錄它的模組 */
  module: string
  title: string
  icon?: string
  order: number
  scope: 'game' | 'person'
  toolbar: boolean
  sections: PanelSectionView[]
}
```

- `Kernel` 建構時：面板 id 重複 → `KernelError`。
- `Kernel.panels(ctx, scope = 'game', subject?)`：唯讀；篩 `scope`、`when`；`render` 回傳空的不列；依 `order`、再依登記順序排。每個按鈕：
  - 指令不存在或不開放給介面 → `KernelError`（寫錯程式，和地點動作一樣）。
  - 場景模式擋住介面的這個指令 → `disabled` = `kernel.sceneBlocked(...)` 的理由。
  - 沒有 `ask` → 用地點動作的試算（`dryRun`）填 `disabled`。
  - 有 `ask` → 不試算（參數還沒有）。
  - `params` 深拷貝。
- pipeline（`pipeline/panels.ts`，從 `src/index.ts` 匯出）：

```typescript
export function availablePanels(s: Session, scope: 'game' | 'person' = 'game', subject?: string): PanelView[]
export interface StagedCommand { label: string; command: { type: string; params: Record<string, unknown> } }
/**
 * 送出這一輪：面板按鈕排好的介面指令＋玩家打的字（ADR 0030 決定 4）。
 * - 沒有排程 → runTurn(s, input, cb)
 * - 有排程、沒有輸入 → runTurn(s, 標籤用「；」接起來, { ...cb, commands, intent: false })
 * - 都有 → runTurn(s, input, { ...cb, commands })
 * commands 的每一個帶 label（給意圖解析看）。兩個都空 → 丟 Error('沒有要送出的內容')
 */
export async function runStaged(s: Session, input: string, staged: StagedCommand[], cb: TurnCallbacks = {}): Promise<TurnResult>
```

### 5. 介面指令的標籤進意圖解析（`pipeline/turn.ts`、`pipeline/intent.ts`）

- `CommandInput` 加 `label?: string`。
- `turn_started` 的 payload：有任何介面指令帶 label 時加 `labels: string[]`（和 `commands` 同順序，沒有 label 的用指令的 `label`）；重新判定（`rejudgeTurn`）時照樣傳回去。
- 意圖解析的 prompt：介面指令（不含 `answer`）不是空的時，`extraState` 加一段 `{ id: 'staged', title: '玩家這一輪已經用介面做的事', text }`：每件一行「- 〈標籤〉」，最後一行「這些已經排好、會先執行；不要再為這些事產生指令。」

### 6. 狀態欄

```typescript
export interface StatusItem {
  // …既有欄位
  /** 數值條旁的字（例：檔位「疲憊」） */
  note?: string
}
export interface StatusGroup {
  // …既有欄位
  /** 點群組標題打開的面板 id */
  panel?: string
  /** 預設摺疊（03 章 §7「▸ 人際」） */
  collapsed?: boolean
}
```

`Kernel.status` 的回傳帶上 `panel`、`collapsed`（有值才寫）。

### 7. `core.people` 的人物檔案

`personProfile(ctx, id)`（`core.people.profile` 查詢與記憶掛點 `people` 都用它）：第一行（名字、年齡、描述）之後，接 `ctx.gather<string>('personProfile', id)` 的每一個非空字串（一行一個，依模組順序），再接人物事實。檔頭註解寫明這個貢獻點（參數 `npcId`，值是一行字串）。

### 8. 測試模組 `panelFixture`（`testing/fixtures.ts`）

放進 `ALL_FIXTURE_MODULES`（不放 `FIXTURE_MODULES`）。給 `M3-panels-ui` 的 e2e 用（`useScript(page, 劇本, 種子, { fixtures: 'all' })`）：

```typescript
export const PANEL_FIXTURE_ID = 'test.panel'
export interface PanelFixtureState { coins: number; notes: string[] }
// initState: { coins: 5, notes: [] }
// 事件：coins_spent { amount }（coins -= amount；摘要「花掉 n 枚硬幣」）、note_added { text }（notes.push；摘要「記下：text」）
// 指令（都是 L1，介面可用）：
//   test_spend { amount }：label「花硬幣」；amount 要是 ≥ 1 的整數（否則拒絕「數量無效」）；
//     coins 不夠 → 拒絕「硬幣不夠（只有 n 枚）」；resolve 發 coins_spent，事實「花掉 n 枚硬幣」
//   test_note { text }：label「記一筆」；text 要是非空字串（否則拒絕「沒有內容」）；resolve 發 note_added，事實「記下：text」
// 面板：
//   test.panel.main（game、toolbar、icon 'clipboard'、order 50、標題「測試面板」）：
//     節 coins「硬幣」：一列 meter（label「硬幣」、value coins、max 10）
//     節 acts「動作」：
//       列 spend1（text「花一枚」）：按鈕「花掉 1 枚」→ test_spend { amount: 1 }
//       列 spend99（text「花很多」）：按鈕「花掉 99 枚」→ test_spend { amount: 99 }（灰掉：硬幣不夠（只有 5 枚））
//       列 note（text「記一筆」）：按鈕「記一筆」→ test_note，ask { param: 'text', label: '要記什麼', kind: 'text', placeholder: '例：買牛奶' }
//     節 notes「記下的」（collapsed）：每條 note 一列；沒有時一列 muted「還沒有」
//   test.panel.person（person、標題「測試人物頁」）：一節（id who）一列（id who），label「對象」，text 是主角的名字（subject 'pc'）或人物的名字
// 狀態欄：群組 test.panel（標題「測試面板」、icon 'clipboard'、order 90、panel 'test.panel.main'、collapsed: true）：
//   一個 meter（label「硬幣」、value coins、max 10、note：coins ≥ 3 時「夠用」，否則「不多了」）
```

### 9. 萃取記錄引起的後續指令略過合理性（`kernel/kernel.ts`）

ADR 0030 決定「萃取記錄引起的後續指令」。佇列裡的後續指令（`source: 'system'`）判定時，它的連鎖起點（佇列項目的 `root`，現在用來決定後續的重大決定要不要問玩家）是 `extraction` → 驗證時略過合理性（指令的 `plausibility` 與 `plausibility: true` 的驗證規則），和萃取自己的指令一樣。

- 只改合理性這一項：來源檢查、`validate`、非合理性的驗證規則、擲骰的規則、重大決定的處理都照舊。
- 介面、意圖解析、tick、導演引起的後續指令照舊檢查合理性。
- `ModuleContext.dispatch` 的說明（`kernel/types.ts`）補一句：「萃取記錄引起的後續指令也是記錄：略過合理性（ADR 0030）」。
- 例：萃取記「她穿上了留在家裡的風衣」（`wear`）→ 衣櫃送 `move_item { to: 'carried' }` → 物品的合理性（不在身邊）不擋。

### 10. 文件

- `dev/architecture.md`：
  - §4「模組怎麼寫」的範例改成真的 `body`（`stamina`、`modify_stamina`）；加三點：17 世界包的模組資料（`world.modules[id]`、`world.start.modules[id]`、`checkData`、資料缺的時候用預設、預設不寫世界觀名詞）；18 貢獻點（收集者定義點、貢獻者照形狀回傳、唯讀、貢獻點表）；19 面板（`panels`、`scope`、按鈕只能送開放給介面的指令、灰掉的理由由引擎試算、按鈕排進下一輪）。
  - §9「還沒有的掛點」拿掉 uiPanels（改寫成「手機 App 之後用面板」）。
  - 新的一節「M3 新掛點（ADR 0030）」：貢獻點表（ADR 0030 的四個點）、面板與排程的流程、模組資料的合併規則。
- `dev/invariants.md`：把 `dev/work/M3-overview.md` §10 的 M3-INV-6、M3-INV-7、M3-INV-8 接續編號寫進去（測試欄填 `tests/M3-core.test.ts`、`tests/layers.test.ts`）；M3-INV-1～5、9 由各模組的工單完成時寫（先列在 invariants 的「待實作」或由總指揮在 M3 收尾時一起寫，擇一，回報時說明）。

## 驗收測試

`engine/tests/pending/M3-core.test.ts`：

- 世界包：`modules`、`start.modules` 清理後保留；不是物件的丟掉並記問題；匯出再讀回來相同；沒有模組資料的包合併後 `world.modules` 是 `{}`。
- `mergeModuleData`：依 id 合併陣列、淺合併物件、其他取代；不改輸入。`mergePacks` 合併所有包的 `modules`，`start.modules` 取 base 的。
- 開局：`initState` 從 `world.start.modules` 讀到值。
- `checkData` → `kernel.dataProblems`。
- `gather`：依模組順序、略過 null、傳參數；在判定中呼叫時貢獻裡送後續指令會被擋下（唯讀）。
- 人物檔案：在場人物的檔案帶上 `personProfile` 的貢獻（正文的 prompt 看得到）。
- 面板：`panelFixture` 的面板與狀態欄；試算的灰掉理由和真的送出時被拒絕的一行相同；`ask` 的按鈕不試算；人物頁只在 `person` 範圍；按鈕送不開放給介面的指令 → `KernelError`。
- `runStaged`：沒有輸入時不做意圖解析、按鈕的標籤當行動；有輸入時意圖解析的 prompt 看得到「玩家這一輪已經用介面做的事」；介面指令先判定。
- 後續指令：意圖解析引起的照樣被合理性擋下；萃取引起的略過合理性。
