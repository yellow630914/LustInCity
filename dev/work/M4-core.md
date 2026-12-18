# M4-core

- 交給：lic-architect（核心框架）
- 目標：M4 的題材模組與介面要用到、框架還沒有的掛點：最短路徑與路程、地點的層級、地點標籤（遊戲中加的與功能衍生的）、同行的人、安靜的一輪、地圖（`mapNodes`、`placeNote`、`Kernel.preview`、`pipeline/map.ts`）；狀態行的上層與標籤；architecture 與不變式。
- 設計書出處：04 章 §3.1–3.3、§6.2–6.5、§13；01 章 §4.2、§7；05 章 §6.1.1；`dev/adr/0038-M4新掛點（路徑、地點層級與標籤、安靜的一輪、地圖）.md`；`dev/work/M4-overview.md` §2
- 層：核心框架（world、kernel、pipeline、`modules/core/space.ts`、testing）
- 前置：M3 全部提交。
- 可以改的路徑：
  - `engine/src/world/types.ts`、`engine/src/world/pack.ts`
  - `engine/src/kernel/types.ts`、`engine/src/kernel/kernel.ts`、`engine/src/kernel/index.ts`
  - `engine/src/core/types.ts`（`NarrativeBrief`、`NarrativeEntry`）
  - `engine/src/pipeline/map.ts`（新）、`turn.ts`、`context.ts`、`narrate.ts`、`bookkeep.ts`、`extract.ts`、`intent.ts`、`session.ts`、`engine/src/index.ts`
  - `engine/src/modules/core/space.ts`（可以拆成 `modules/core/space/` 資料夾）
  - `engine/src/prompts/`（萃取的地點段落說明、「最近的正文」裡的系統紀錄）
  - `engine/src/testing/fixtures.ts`
  - `engine/tests/`（把 `engine/tests/pending/M4-core.test.ts` 移到 `engine/tests/M4-core.test.ts`；因最短路徑而改變的分鐘數期望）
  - `dev/architecture.md`、`dev/invariants.md`、`dev/adr/0038-…md`（狀態改成採用、補實作）
- 不可以做的事：
  - 不寫題材模組（`modules/common/*`）與世界包資料；不改 `ui/`（新欄位都是可選的）。
  - 框架不寫死模組 id、查詢名稱、等級或時段的名詞（`tests/layers.test.ts`）；貢獻點的名稱只出現在收集它的 `core.space`。
  - 不做不經回合的即時移動、不做交通方式的模擬（票價、末班車、天氣）。
  - 規則與判定不讀地點標籤（INV-56）。
- 驗收測試：`engine/tests/pending/M4-core.test.ts` 全部通過；`npm test`、`npm run typecheck` 不變紅；`cd ui && npm run build` 通過。
- 完成時回報：改了哪些檔、測試結果、改了哪些既有測試的期望（逐條原因）、和這張單不一樣的地方（寫進 ADR 0038 的「實作」）。

## 要做的事

### 1. 世界包的型別（`world/types.ts`、`world/pack.ts`）

```typescript
export interface LocationLink {
  to: string
  minutes: number
  /** 交通方式（給人看、偶遇表比對），例：電梯、地鐵。省略：走路或不重要 */
  via?: string
}
export interface LocationDef {
  // …既有欄位
  /** 樓層（整數，地下是負數）：只給地圖排版與顯示。只來自世界包，敘事新建的地點沒有（INV-55） */
  level?: number
}
```

`sanitizeWorldPack`：`via` 是 1–20 字的字串，否則丟掉並回報問題；`level` 是整數，否則丟掉並回報；`parentId` 指到不存在的地點時回報（不丟掉，和現在一樣是參照）；上層形成環時回報並丟掉造成環的 `parentId`。

### 2. 最短路徑（`core.space`）

- `route(ctx, from, to)`：連結雙向（世界包的與敘事新建的），權重是分鐘；Dijkstra。同分時：段數少的優先，再依「世界包地點的順序、連結的順序」先找到的優先（結果確定，不用亂數）。`from === to` 或任一端不認得 → `null`。兩端都認得但沒有路 → 一段 `{ from, to, minutes: DEFAULT_TRAVEL_MINUTES }`。
- 查詢 `core.space.route(from, to)` → `Route | null`：

  ```typescript
  export interface RouteLeg { from: string; to: string; minutes: number; via?: string }
  export interface Route { minutes: number; legs: RouteLeg[] }
  ```

- `move` 的時間改用 `route().minutes`（取代 `travelMinutes`）；意圖解析的「可前往」照舊列直接相連的地點，有 `via` 時寫 `- id（名稱，電梯，約 N 分鐘）`，沒有時格式不變。
- `moved` 的 payload：`{ from, to, minutes?, legs?, with? }`。**`legs` 只有判定的 `move`**（介面與意圖解析）；`arrive`（萃取）與撤銷的反向 `moved` 沒有（INV-53）。`legs` 是完整的路程複本（重播不重算）。
- 事實：沒有交通方式、沒有同行者時不變 `主角從A來到B（約 N 分鐘）`；有交通方式時 `主角從A來到B（經電梯、地鐵，約 N 分鐘）`（各段的 `via` 去重、依序）；有同行者時 `主角和阿Ken、周以寧從A來到B（…）`。

### 3. 地點的層級

查詢（世界包與敘事的地點都算）：

| 查詢 | 回傳 |
|---|---|
| `core.space.ancestors(id)` | 上層 id，近的在前（不含自己）；不認得 → `[]` |
| `core.space.within(id, area)` | `id === area` 或 `area` 在 `ancestors(id)` 裡 |
| `core.space.children(id)` | 直接的下層 id（世界包的依資料順序，敘事的依建立順序） |
| `core.space.all()` | 所有地點的 `LocationDef`（複本，含正文用過的別名、合併後的標籤） |

`create_location` 的 `parentId` 參數說明改成「在哪個地點裡面（例：某一層樓、某棟建築；省略：獨立的地點）」；**不收 `level`**（參數裡有就忽略）。

### 4. 地點標籤

- 狀態：`SpaceState.tags?: Record<string, string[]>`（遊戲中加的；舊存檔沒有時當 `{}`）。
- 結構檢查（共用函式）：字串、去頭尾空白、1–12 字（`TAG_MAX_CHARS`，安全網）、照 `nameKey` 去重（和世界包的、已經加過的比）、同一個地點合計最多 20 個（`TAGS_MAX`，超過的去掉）。看不懂的去掉、不拒絕整個指令。
- 指令 `tag_location`（L2，來源：意圖、萃取、系統、導演）：`params: { location: '地點 id 或名稱（省略：目前地點）', tags: '標籤（清單），例：商店、餐廳、診所' }`；description 寫「地點是什麼樣的地方（只影響描述與顯示）」。全部是已經有的標籤時拒絕「已經有這些標籤」（不產生事件）。
- `create_location`、`arrive` 多一個 `tags` 參數（同上的檢查）；建立或到達之後發 `location_tagged`。
- 事件 `location_tagged { id, tags }`（只放新加的；摘要「〈地點〉：標上商店、餐廳」；`undo` → `location_untagged { id, tags }`）。
- 功能衍生的標籤：`core.space` 收集貢獻點 **`placeFeatures(locId) → string[]`**（功能 id），用 `world.modules['core.space'].featureTags: Record<string, string[]>` 換成標籤；對照表沒有的功能 id 不顯示。
- `core.space.tags(id)` = 世界包的 ＋ 遊戲中加的 ＋ 功能衍生的（去重，依這個順序）。`services.locationDef` 回傳的 `tags` 就是它（`Kernel.locationOf` 跟著）。
- `checkData`：`featureTags` 是 `Record<string, string[]>`，否則回報。
- 萃取：`scene` 段落多一個 `tags`（`pipeline/extract.ts` 的 `SceneExtraction.tags`，字串陣列），記帳時和 `location` 一起轉成 `arrive` 的 `tags`；段落說明加一句「新地點或到達時可以寫 `tags`：這是什麼樣的地方（商店、餐廳、診所……），只影響描述」。
- prompt：意圖解析的「所有地點」每一項在最後加 `〔標籤、標籤〕`（有才加；別名的寫法不變）。

### 5. 功能的慣例（文件＋測試）

architecture §4 加一點：會建立資料、AI 掌控不了的功能（商品清單、住處……）是 L1 指令 `sources: ['ui']`，由動作或面板的按鈕開；開了之後模組貢獻 `placeFeatures` 衍生標籤；不檢查上下層（可以在 hint 提示，不擋）。M4 沒有真的功能，`M4-core.test.ts` 用測試裡的模組驗。

### 6. 同行的人

`move.params.with`：「一起去的人（人物 id 或名字，清單；只寫真的同行的人）」。`validate`：每一個用 `ctx.entities.find('npc', ref)` 換成 id；不認得的去掉（`clamp`，理由「不認得的同行者不算」）；去重；不能是主角。`moved.with` 與事實照 §2。NPC 的位置不因此改變。

### 7. 安靜的一輪（`pipeline/turn.ts` 等）

```typescript
// pipeline/turn.ts
export interface TurnOptions extends TurnCallbacks {
  // …既有
  /**
   * 安靜的一輪（ADR 0038 §5）：只在 intent: false 時有效。判定照舊；判定完之後沒有進行中的場景模式、沒有被拒絕的行動、
   * 沒有等玩家確認的事時，不呼叫正文與萃取，正文由引擎照判定摘要寫成系統紀錄
   */
  quiet?: boolean
}
export interface TurnResult { /* …既有 */ quiet?: boolean }
// core/types.ts
export interface NarrativeBrief { /* …既有 */ quiet?: boolean }
export interface NarrativeEntry { /* …既有 */ quiet?: boolean }
```

- `turn_started` 記下 `quiet`（重新判定沿用）。
- 判定完之後判斷：`opts.quiet && opts.intent === false && !s.state.scene && !res.rejected.length && !s.state.pending.length` → 安靜；否則照一般流程（正文、萃取）。
- 安靜時的正文：`[...brief.carried ?? [], ...brief.facts]`，每句補句號，換行連接（不呼叫 AI；`onText` 一次送完）。`prompts.narration` 為空的 `ComposedPrompt`（或省略；型別上改成可選時要同步 ui）——選一種並寫進 ADR 0038 的「實作」。
- 記帳：沒有萃取（`bookkeep` 收到 `null`）；回合紀要的事實是判定摘要的事實，人物標籤是 `brief.participants`（在場）。`NarrativeEntry.quiet = true`。
- 「最近的正文」（正文、萃取、意圖解析的 prompt）把安靜的一輪寫成「（系統紀錄）〈正文〉」。
- 重生成正文（`regenerateTurn`）：一律寫真正的正文並跑萃取（新版本 `quiet` 不設）。重新判定（`rejudgeTurn`）：沿用 `quiet`，照新的判定結果決定安靜與否。

### 8. 地圖

```typescript
// kernel/types.ts
export interface MapNote { text: string; icon?: string }
export interface MapNode {
  id: string
  name: string
  parentId?: string
  level?: number
  tags: string[]
  notes: MapNote[]
  /** 從目前地點過去的路程；目前地點是 null */
  route: { minutes: number; via: string[] } | null
  /** 去那裡要送的指令（介面來源）；目前地點是 null */
  go: { type: string; params: Record<string, unknown> } | null
}
export interface KernelServices {
  // …既有
  /** 地圖：所有知道的地點（世界包與敘事），依世界包的順序、再依建立順序。核心模組 core.space 提供 */
  mapNodes(ctx: ModuleContext): MapNode[]
}
// kernel/kernel.ts
/** 試算一個指令（不執行）：被拒絕時回傳理由（不含行動名稱）；和真的送出共用同一個 check（INV-26、INV-44、INV-54） */
preview(ctx: ModuleContext, cmd: { type: string; params?: Record<string, unknown> }, source?: CommandSource): string | null
```

- `core.space` 提供 `mapNodes`：`notes` 收集貢獻點 **`placeNote(locId) → MapNote | MapNote[] | null`**（形狀不對的略過）；`go` 是 `{ type: 'move', params: { to: id } }`。沒有提供者時 kernel 的退路：世界包的地點、沒有路程與註記、`go` 為 null。
- `Kernel.preview`：場景模式的限制（`sceneBlock`）→ 原本私有的 `dryRun`；指令不存在或不開放給 `source` → 回傳理由（不丟錯）。`actions` 與 `panels` 改用它（行為不變）。
- `pipeline/map.ts`（新）：

  ```typescript
  export interface MapNodeView extends MapNode { here: boolean; disabled: string | null }
  /** 地圖：mapNodes ＋ 目前地點 ＋ 灰掉的理由（Kernel.preview，來源 ui）。只讀 */
  export function mapView(s: Session): MapNodeView[]
  /** 點地圖前往：不認得 → 丟「沒有這個地點」；目前地點 → 丟「已經在這裡」；灰掉的 → 丟 rejectionText(go.type, disabled)，不開始這一輪 */
  export async function runTravel(s: Session, to: string, opts?: TurnCallbacks & { describe?: boolean }): Promise<TurnResult>
  ```

  `runTravel` 送 `runTurn(s, '前往〈名稱〉', { ...cb, commands: [{ ...go, label: '前往〈名稱〉' }], intent: false, quiet: !opts.describe })`。`engine/src/index.ts` 匯出 `mapView`、`runTravel` 與型別。

### 9. 狀態行（`pipeline/context.ts`）

正文、萃取、意圖解析的「地點」一行：`地點：〈名稱〉（〈上層的名稱〉）〔標籤、標籤〕——〈描述〉`；沒有上層、沒有標籤的部分省略（和現在一樣）。上層只寫最近的一層。「時間」一行不改（I6）。

### 10. 文件

- architecture §3：04 的列改成「垂直地圖、門禁、時段、偶遇 → 題材 `access`、`hours`、`encounters`＋世界包資料」「居住選項 → M5」「城市節點 → 世界包資料」；§4 加功能的慣例；§24 的貢獻點表加 `placeNote`、`placeFeatures`；新的 §26「M4 的掛點」（路徑、層級、標籤、安靜的一輪、地圖、`Kernel.preview`）。
- `dev/invariants.md`：INV-53～59 從「待實作」移到上表，填測試的位置。
- ADR 0038：狀態改成已採用，補「實作」。

## 驗收測試

`engine/tests/pending/M4-core.test.ts`（測試世界：在魔都迷途的世界包上加一組 `t_` 開頭的地點；測試裡的模組）：

- 最短路徑：家 → 九樓辦公室走地鐵、電梯、走廊三段，分鐘是各段相加；`moved.legs` 三段；事實「經地鐵、電梯」；同分時結果固定；沒有路的地點算一段預設分鐘。
- 萃取的到達沒有 `legs`；撤銷的反向 `moved` 沒有 `legs`。
- 層級查詢：`ancestors`、`within`、`children`；敘事新建、掛在九樓的地點也在大樓裡；`create_location` 給的 `level` 被忽略。
- 標籤：`create_location`/`arrive` 的 `tags`、`tag_location`（結構檢查、去重、全部重複時拒絕）、撤銷；意圖解析的「所有地點」有〔標籤〕；正文的地點行有上層與標籤。
- 功能衍生的標籤：測試模組的按鈕（只開放給介面）開了功能 → `tags` 有對照的標籤；撤銷 → 消失；意圖解析與萃取送那個指令都被拒絕；上下層都能開。
- 同行的人：`with` 的名字換成 id、不認得的去掉；事實「主角和…」。
- 地圖：`mapView` 有上層、樓層、標籤、測試模組貢獻的註記、從這裡過去的分鐘；被測試模組的合理性規則擋的地點灰掉，`runTravel` 丟出的就是送出時被拒絕的那一行；打字（意圖解析）也是同一句。
- 安靜的一輪：`runTravel` 沒有正文與萃取的請求、正文是判定摘要的事實、`NarrativeEntry.quiet`；下一輪正文的 prompt 看得到（系統紀錄）；`describe: true` 寫正文；判定時進入場景模式（測試模組的訂閱）→ 改寫正文、篇幅照模式；重生成寫真正的正文；重新判定沿用安靜。
- 存讀檔、每個分支都能重播（`legs`、標籤、安靜的一輪）。
