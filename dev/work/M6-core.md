# M6-core

- 交給：lic-architect（核心框架）
- 目標：M6 的手機、商店與介面要用到、框架還沒有的掛點：遠端場景、玩家的話在參數裡、場景的輸入、面板角標、App 版面、最近正文標出場景；architecture 與不變式。
- 設計書出處：01 章 §3.6、§4、§7；02 章 §2.1、§2.2.1、§3.1；11 章 §2、§3、§8；`dev/adr/0044-M6新掛點（遠端場景、玩家的話、場景的輸入、角標與App版面）.md`；`dev/work/M6-overview.md` §2
- 層：核心框架（kernel、pipeline、world、core）
- 前置：M5 全部提交。
- 可以改的路徑：
  - `engine/src/kernel/types.ts`、`engine/src/kernel/kernel.ts`
  - `engine/src/core/types.ts`（`NarrativeBrief.remote`）
  - `engine/src/world/types.ts`、`engine/src/world/*.ts`（`TabDef.layout` 與世界包的清理）
  - `engine/src/pipeline/context.ts`、`turn.ts`、`bookkeep.ts`、`memory.ts`、`panels.ts`、`session.ts`
  - `engine/tests/`（把 `engine/tests/pending/M6-core.test.ts` 移到 `engine/tests/M6-core.test.ts`）
  - `dev/architecture.md`、`dev/invariants.md`、`dev/adr/0044-…md`（狀態改成採用、補「實作」）
- 可以用的介面：既有的 kernel、pipeline。
- 不可以做的事：
  - 不寫題材模組（`modules/common/*`）與世界包資料；不改 `ui/src/`（新欄位都是可選的）。
  - 不加回覆排程器、通知中心、場景模式的結構化輸出、紀要的 open → final（ADR 0044 §6）。
  - 框架不寫死模組 id、查詢名稱、世界觀名詞（`tests/layers.test.ts`）；不寫「手機」「訊息」這類題材的字（遠端場景的字用「遠端」「不在身邊」）。
- 驗收測試：`engine/tests/pending/M6-core.test.ts` 全部通過；`npm test`、`npm run typecheck` 不變紅；`cd ui && npm run build` 通過。
- 完成時回報：改了哪些檔、測試結果、和這張單不一樣的地方（寫進 ADR 0044 的「實作」）。

## 要做的事

### 1. 遠端場景（`kernel/types.ts`、`pipeline/context.ts`、`turn.ts`、`bookkeep.ts`、`memory.ts`、`session.ts`）

```typescript
export interface SceneModeDef {
  // …既有欄位
  /**
   * 參與者不在主角身邊、遠端互動（ADR 0044 §1；例：手機訊息、視訊、書信）。
   * 參與者不算在場（presentNpcIds 不含，remoteNpcIds 回傳）；狀態區另列「遠端的人物」；判定摘要帶 remote；
   * 紀要補 role remote 的人物標籤；記憶檢索照在場打分
   */
  remote?: boolean
}

// core/types.ts
export interface NarrativeBrief {
  // …既有欄位
  /** 遠端場景的參與者（ADR 0044 §1）；沒有時不寫 */
  remote?: string[]
}
```

- `context.ts`：
  - `presentNpcIds`：第 1 條（場景的參與者）只在模式**不是** `remote` 時加入。
  - 新的 `export function remoteNpcIds(s: Session): string[]`：模式是 `remote` 時回傳參與者（濾掉不認得的 id，和 `presentNpcIds` 一樣），否則 `[]`。
  - `presentNpcIds` 第 3 條（ADR 0020：世界包角色在常駐地點，看最後一筆標了她的紀要）：找「最後一筆標了她的紀要」時，**略過遠端場景那一輪的 `remote` 標籤**（紀要的 `sceneMode` 是 `remote` 的模式、而且她的 role 是 `remote`）——手機上聊天不說明她人在哪裡（決定 D15）。一般正文的 `remote`（萃取在沒有遠端場景時標的，例：「她打電話說在公司加班」）照舊算「不在這裡」。判斷模式是不是遠端用 kernel 的新方法 `sceneRemote(mode: string): boolean`（和 `sceneLabel` 放在一起；不認得的模式是 `false`）。
  - `stateSections`：「在場人物」之後，有遠端的人物時加一段 `{ id: 'remote', title: '遠端的人物', text }`，第一行「（〈場景名稱〉：不在主角身邊）」，之後是每個人的檔案（`personProfile`，萃取時帶 `ids`，和在場人物同一個寫法，用空行分開）。正文、意圖解析、萃取都放（和「在場人物」同一套條件）。
  - `renderBrief`：`b.remote` 有值時「場景」那一行寫成「場景：〈名稱〉（遠端：〈名字〉、〈名字〉）」（名字用 `personName`）。
- `turn.ts` 的 `playTurn`：判定摘要加 `...(remote.length ? { remote } : {})`（`remoteNpcIds`，判定完之後算，和 `participants` 同時）。
- `bookkeep.ts`：人物標籤算完後，`brief.remote` 裡每個萃取沒有標的人補 `{ id, name, role: 'remote' }`（名字照 `participants` 那一行的寫法）；萃取已經標了的照萃取的。萃取失敗（`ex` 是 null）時也補。
- `memory.ts` 的 `memoryQuery`：`present` 是 `presentNpcIds(s)` 加上 `remoteNpcIds(s)`（去重）。`RecallQuery.present` 的說明改成「在場人物 id（presentNpcIds）＋遠端場景的參與者（打分照在場；人物檔案已經在狀態區）」。
- `session.ts` 的 `SceneView` 加 `remote?: true`（只有遠端時寫）；`sceneOf` 照填。

### 2. 玩家的話在參數裡：`CommandHandler.input`（`kernel/types.ts`、`kernel.ts`、`turn.ts`、`panels.ts`）

```typescript
export interface CommandHandler {
  // …既有欄位
  /**
   * 這個參數是玩家說的話（ADR 0044 §2；例：傳訊息的內容）。指令的來源要含 ui，params 要有這個鍵（建立 kernel 時檢查）。
   * 介面送的這個指令帶了話、玩家又沒有打字時，那句話就是這一輪的輸入，照常做意圖解析（INV-73）
   */
  input?: string
}
```

- `kernel.ts`：註冊指令時（或建立完之後統一檢查）：`input` 有值但不是 `params` 的鍵、或 `sourcesOf(def)` 不含 `ui` → `KernelError`（「指令「〈type〉」的 input「〈key〉」……」）。
- `turn.ts` 的 `playTurn`：`input` 是空的時，從 `uiCommands`（依順序）找 `s.kernel.command(c.type)?.input` 有值、`params[那個鍵]` 去頭尾空白後是非空字串的，用 `\n` 接起來當這一輪的 `input`（在算 `skip`、發 `turn_started` 之前）。這時不跳過意圖解析（`opts.intent === false` 時照舊跳過）。
- `panels.ts` 的 `runStaged`：沒有打字時，排程裡有帶話的指令（同上的判斷）→ `runTurn(s, '', { ...cb, commands })`（不傳 `intent: false`，交給 `playTurn` 換成那句話）；沒有帶話的照舊（標籤接起來、`intent: false`）。檔頭的說明與 `runStaged` 的註解跟著改。

### 3. 場景的輸入：`SceneModeDef.input`（`kernel/types.ts`、`kernel.ts`、`turn.ts`、`session.ts`）

```typescript
export interface SceneModeDef {
  // …既有欄位
  /**
   * 這個模式裡玩家打的字變成這個介面指令（ADR 0044 §3；例：手機訊息 → send_message）。
   * 那個指令要有 CommandHandler.input、來源要含 ui（建立 kernel 時檢查）。
   * 只在這一輪開始時已經在這個模式裡、會做意圖解析、有輸入、排程裡沒有同一個指令也沒有 end_scene 時包裝
   */
  input?: string
}
```

- `kernel.ts`：建立完所有模組後檢查：`input` 指的指令要存在、要有 `input`、來源含 `ui`，否則 `KernelError`。
- `turn.ts` 的 `playTurn`：在建 `uiCommands` 之前：`s.state.scene` 有值、它的模式有 `input`、`opts.intent !== false`、`input`（玩家打的字）非空、`opts.commands` 沒有同 type 也沒有 `end_scene` → 在 `opts.commands` 最前面插 `{ type: 模式的 input, params: { [指令的 input]: 玩家打的字 }, label: 指令的 label }`。插進去的指令和其他介面指令一樣記進 `turn_started.commands`（`labels` 照算）；重新判定照 `turn_started` 重跑，不再包一次。
- `session.ts` 的 `SceneView` 加 `input?: string`：模式有 `input` 時寫那個指令的 `label`（沒有 label 時 `commandLabel`）。

### 4. 面板角標、App 版面（`kernel/types.ts`、`kernel.ts`、`world/types.ts`、世界包的清理、`panels.ts`）

```typescript
export interface PanelDef {
  // …既有欄位
  /** 角標（ADR 0044 §4；例：未讀數）。唯讀；回傳正整數才顯示，其他（0、負數、小數、null）不顯示 */
  badge?(ctx: ModuleContext, subject?: string): number | null
}
export interface PanelView {
  // …既有欄位
  /** 角標：正整數才有 */
  badge?: number
}

// world/types.ts
export interface TabDef {
  // …既有欄位
  /** 版面（ADR 0044 §4）：apps＝這一頁的遊戲面板畫成 App 圖示格（例：手機）。省略：一般的清單 */
  layout?: 'apps'
}
// TabView（kernel/types.ts）加 layout?: 'apps'
```

- `Kernel.panels`：`badge` 在唯讀階段呼叫（和 `render` 一樣），結果是正整數才寫 `badge`。
- `Kernel.tabs`：`layout` 照合併後的定義抄（模組宣告的、世界包 `tabs.defs` 覆蓋的）；不是 `'apps'` 的值不寫。世界包的清理（`sanitizeWorldPack` 或 tabs 的清理）：`layout` 不是 `'apps'` 時拿掉。
- `panels.ts`：`StatusTab`、`PersonTab` 加 `badge?: number`＝這一頁的面板（`StatusTab` 是遊戲面板，`PersonTab` 是那個人物的面板）角標加總，0 時不寫。

### 5. 最近正文標出場景（`pipeline/context.ts`）

`recentUnits`：找這一輪的紀要（`s.state.records` 裡 `turn` 相同的最後一筆）。紀要的 `sceneMode` 不是 `NARRATIVE_MODE` 時，文字前面加「〔〈場景名稱〉〕」；紀要的人物標籤有 `role: 'remote'` 的人時寫成「〔〈場景名稱〉：〈名字〉、〈名字〉〕」。安靜的一輪照舊（不加）。其餘（玩家的輸入「> …」、正文）不變。常數 `export const SCENE_MARK = (label: string, names: string[]) => …` 或同等的寫法，測試用字串比對即可。

### 6. 文件

- `dev/architecture.md`：
  - §3 系統的歸屬表：11 手機 → `phone`（題材，M6）；05 §6 商店 → `shop`（題材，M6）。
  - §9「還沒有的掛點」：手機 App 那一列改成「已有：面板＋`badge`、分頁 `layout: 'apps'`（M6）」。
  - §24 貢獻點表：`placeFeatures` 的「商品清單（M6）」改成 `shop`。
  - 新增 §29「M6 的掛點」：遠端場景、`CommandHandler.input`、`SceneModeDef.input`、角標與 App 版面、最近正文的場景標記；寫「場景的參與者在場或遠端，看 `presentNpcIds`／`remoteNpcIds`」。
- `dev/invariants.md`：INV-74 完成時移到上表；INV-73 的機制部分完成時寫上實作位置（整條等 `M6-phone` 完成才移）；INV-71 的說明加一句「例外：介面指令帶了玩家的話（`CommandHandler.input`，INV-73）」。

## 驗收（`engine/tests/pending/M6-core.test.ts`）

- 遠端場景：參與者不在 `presentNpcIds`、在 `remoteNpcIds`；遠端場景那一輪的 `remote` 標籤不決定她在哪裡（同一個時段回到她的常駐地點，她在），一般正文的 `remote` 照舊；正文 prompt 有「遠端的人物」與檔案；判定摘要的 `remote` 與「場景」那一行；紀要有 `remote` 的人物標籤（萃取沒標時引擎補）；`memoryQuery` 的 `present` 有她；`sceneOf.remote`；非遠端的場景照舊。
- `CommandHandler.input`：排程的指令帶了話、沒打字 → 做意圖解析，`turn_started.input` 是那句話；不帶話的按鈕照舊不做（INV-71）；`input` 不是參數的鍵、來源沒有 ui → 建立 kernel 丟錯。
- `SceneModeDef.input`：模式中打字 → 介面指令（參數是打的字）排在最前面、意圖解析照做；`intent: false` 的一輪、排了 `end_scene` 的一輪不包裝；進入模式的那一輪不包裝；重新判定一致；`input` 指的指令不合格 → 建立 kernel 丟錯；`sceneOf.input`。
- 角標：`PanelView.badge` 只有正整數；`statusTabs`、`personTabs` 的加總。
- 版面：模組宣告的 `layout: 'apps'` 進 `TabView`；世界包可以改；不合格的值不寫。
- 最近正文：場景模式的那一輪標「〔名稱：名字〕」，一般正文與安靜的一輪不變。

## 修正批（2026-12-22，M6 審查與白箱之後；使用者決定照建議）

依據：`dev/reviews/review-2026-12-21-M6.md` 必修-1、建議-1、建議-2；`dev/reviews/whitebox-2026-12-21-M6.md` M6-WB-02、M6-WB-03。做法與檔案記在 ADR 0044 文末「修正」；設計書已同步（01 §3.6「按鈕帶話」、§7；02 §2.2.1「遠端場景那一輪的人物標籤」「跨時段的一輪記結束時的情況」）。

| 項目 | 改成 |
|---|---|
| 必修-1 遠端場景那一輪身邊的人消失 | `bookkeep`：判定摘要有 `remote` 時，`participants` 裡萃取沒有標的人補 `present`（萃取失敗也補；萃取照正文把主角移到別處時不補；補的不記 `npc_seen`） |
| 建議-2 萃取把遠端的人標成在場 | 遠端參與者的標籤照萃取的名字，role 一律 `remote`（本單 §1「萃取已經標了的照萃取的」作廢） |
| 建議-1 排了帶話的指令又打字 | 這一輪的輸入＝帶的話＋打的字（換行接起來，帶的話在前；模式包好的那一個不重複算）；重新判定照 `turn_started.input` |
| M6-WB-02 按鈕送出的第一則看不到「話裡的約定照記」 | 排程的指令帶了話時，意圖解析「已經排好」的說明多一句框架的通則（`STAGED_WORDS_NOTE`，不寫模組名詞）；手機模組另有自己的通則（`M6-phone` 修正批） |
| M6-WB-03 跨時段的一輪把常駐的人標成被提及 | 萃取「角色」一段的固定說明加一行：跨時段的一輪照最後的情況標；常駐在這裡、到最後仍在、正文沒寫離開的人標 `present`。ADR 0020 的在場規則不動 |

測試：`engine/tests/M6-core-edges.test.ts` 補三組；`M6-core.test.ts`「萃取標了的照萃取」的期望改成 role 一律 `remote`；`ui/tests/e2e/wb-m6-bugs.spec.ts` 的 M6-WB-02 拿掉 `test.fail`。不變式 INV-73、INV-74 的文字跟著改。
