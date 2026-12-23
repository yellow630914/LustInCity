# M9-core-device

> 已決定（使用者 2026-12-23）。**完成 2026-12-23**；實作和這份工單不同的地方見 §6，最後的型別以 `engine/src/kernel/device.ts`、`engine/src/pipeline/device.ts` 為準，掛點的說明在 `dev/architecture.md` §33。

- 交給：lic-architect
- 目標：核心多一支「裝置」：分頁或面板可以變成它的 App，有桌面、角標、通知與通用的 App 畫面資料。
- 設計書出處：11 章 §2；`dev/work/M9-overview.md` §2、§10；ADR 0035、0044、0052
- 層：kernel、pipeline
- 前置：無（不用試寫）
- 可以改的路徑：`engine/src/{kernel,pipeline,world,testing}/**`、`engine/tests/`、`dev/architecture.md`、`dev/invariants.md`
- 不可以做的事：核心不出現手機、訊息、平台這些詞（用「裝置」「App」「對話」）；不改存檔格式；提示詞一字不變；沒有用到新欄位時 `statusTabs`、`personTabs`、`availablePanels` 的結果和現在相同；不 commit。
- 驗收測試：`engine/tests/M9-core-device.test.ts`（51 條）

## 1. 宣告

```typescript
// TabDef 加：
layout?: 'apps' | 'device'
/** 這一整頁（群組、面板、按鈕）改成某個裝置裡的一個 App；那個裝置分頁沒有載入時當成沒寫，留在側欄 */
app?: { on: string; title?: string; icon?: string; accent?: string; order?: number; group?: string }

// PanelDef 加：
group?: string                       // 桌面上的分組標題；'dock'＝底列
online?: true                        // 裝置不在手上時不能打開；省略＝自己的資料，隨時看得到
/** 一個面板在桌面上有好幾個圖示（一個平台一個）；有這個時面板自己不是圖示 */
apps?(ctx: ModuleContext): { key: string; title: string; icon?: string; glyph?: string; accent?: string; order?: number; group?: string; badge?: number }[]
/** 有這個的面板用 App 畫面，沒有的照舊用 render 畫在裝置的框裡 */
app?(ctx: ModuleContext, at: AppAt): AppView | null
/** 人物面板：在裝置裡改成一顆按鈕，點了開到哪裡 */
jump?(ctx: ModuleContext, subject: string): { app: string; to: AppAt } | null

// PanelRow 加：
person?: string                      // 點這一列看那個人（在裝置裡開聯絡人頁，在對話框裡開人物）
```

- `tabs.defs` 可以寫 `app` 與 `layout`，同 id 逐欄覆蓋。`sanitizeTabs` 檢查型別；`app.on` 指到模組目錄裡都沒有的分頁由 `dataProblems` 回報，指到沒載入的略過（ADR 0035 的同一條規則）。
- 裝置分頁自己不能再放進別的裝置；`app.on` 指到的分頁不是 `device` 版面時當成沒寫。
- `layout: 'apps'` 照舊能用。

## 2. `pipeline/device.ts`

```typescript
export interface DeviceApp {
  id: string                         // 面板 id、面板 id + ':' + key、或 'tab:' + 分頁 id
  title: string; icon?: string; glyph?: string; accent?: string
  order: number; group?: string; badge?: number
  off?: string                       // 現在不能打開的理由
  open: { panel: string; key?: string } | { tab: string }
}
export interface DeviceView {
  tab: TabView
  apps: DeviceApp[]
  notices: NoticeView[]
  badge?: number                     // 能打開的 App 的加總
  off?: string                       // 不在手上的理由
}
export function deviceViews(s: Session): DeviceView[]
export function deviceTab(s: Session, tab: string): StatusTab | null         // 一整頁變成的 App：群組、面板、按鈕
export function appView(s: Session, panel: string, at: AppAt): AppView | null
export function contactView(s: Session, id: string): ContactView | null      // 名字、一行簡介、這個人放在裝置裡的面板、jump 的按鈕
export function whereIs(s: Session, id: string): { device: string; app: string } | null   // 某個面板、分頁、群組在哪一個 App
```

- `statusTabs` 不再列：`device` 版面的分頁、放進裝置的分頁。`personTabs` 完全不變（人物對話框的頁籤照舊叫「人際」）。
- 一整頁變成的 App：群組有指到同一頁的面板時不重複畫群組；直接放在裝置分頁的群組不畫在桌面（它的內容就是通知）。
- 裝置分頁直接放的面板各是一個 App，`when` 不成立時沒有圖示。工具列不再放已經在裝置裡的面板。
- `contactView`：`person` 面板裡，分頁放在這支裝置（或就是裝置分頁）的那些；有 `jump` 的變成按鈕。
- 角標：分頁 App 是裡面面板的加總；`apps` 用自己的；`off` 的不加進總數。

## 3. 通知與「不在手上」

```typescript
// 貢獻點 notices(ctx) → Notice[]；deviceOff(ctx, 分頁 id) → string | null（第一個有值的）
export interface Notice { id: string; app: string; title: string; text: string; at: GameTime; to?: AppAt }
```

- 通知是**即時算出來的**：還成立就在，不成立就沒了（訊息看過、帳單付了）。不存檔、不用標記已讀。`id` 要由內容決定（例 `msg:〈人〉:〈時間〉`），同一件事不變。
- 依 `at` 新到舊，最多 20 則。`app` 用 `whereIs` 換成圖示 id；找不到的略過。
- 哪些已經跳過橫幅由介面記；讀檔、切版本、倒回之後只列、不跳。
- `deviceOff` 有值時，`online` 的面板 `off` 是那個理由；其他照常。

## 4. App 的畫面資料

引擎只給資料，介面用通用元件畫；沒有任何一種區塊是為某個模組做的。型別一次定好；標 A、B 的由之後的批次才用到，介面可以先不畫。

```typescript
/** 介面記著自己在哪一頁；引擎不存 */
export interface AppAt { key?: string; page?: string; id?: string }

export interface AppView {
  at: AppAt                                                // 引擎修正過的位置（例：沒有那一頁）
  title: string
  accent?: string                                          // #rrggbb
  tabs?: { id: string; label: string }[]                   // 上方分頁（page 的值）
  nav?: { page: string; label: string; icon: string; badge?: number; main?: true; disabled?: string }[]  // 底列
  back?: AppAt
  blocks: AppBlock[]
  bar?: AppButton[]                                        // 底部固定的按鈕
  notice?: string                                          // 頂端一句話（限流、停用、連不上）
}

export type AppBlock =
  | { kind: 'chat'; with: string; rounds: { turn: number; at: string; me?: string; lines: ChatLine[] }[]; open?: AppButton; send?: AppButton & { param: string; placeholder?: string }; note?: string }
  | { kind: 'rows'; title?: string; note?: string; rows: { id: string; title: string; text?: string; side?: string; badge?: number; face?: string; open?: AppAt; button?: AppButton; muted?: true }[] }   // face：畫誰的頭像（人物 id）
  | { kind: 'text'; text: string; tone?: 'warn' | 'good' }
  | { kind: 'sections'; panel: string }                    // 把一個面板的節畫在這裡
  // A
  | { kind: 'cards'; layout: 'masonry' | 'reel' | 'list' | 'rooms' | 'grid'; cards: AppCard[]; more?: { crowd: string; params: Record<string, unknown>; ahead?: true }; end?: string }
  | { kind: 'post'; card: AppCard; comments: AppComment[]; more?: { crowd: string; params: Record<string, unknown> }; reply?: AppButton }
  | { kind: 'profile'; name: string; text?: string; link?: AppButton; counts: { label: string; value: string }[]; buttons?: AppButton[] }
  | { kind: 'gauge'; steps: number; at?: number; lines: { at: number; label: string; tone: 'warn' | 'danger' }[]; text: string }
  | { kind: 'numbers'; items: { label: string; value: number; from?: number; prefix?: string }[]; text?: string }   // from：從多少跳上來
  | { kind: 'form'; id: string; fields: AppField[]; preview?: { crowd: string; label: string }; submit: AppButton }

export interface AppCard {
  id: string
  who?: { name: string; text?: string }
  at?: string                                              // 「12 分鐘前」，引擎算好
  text?: string; tags?: string[]
  pic?: { scene: string; text: string; badge?: string; photo?: string }   // scene：畫面類型的 id；photo：可以出圖的照片 id
  counts?: { like?: number; comment?: number; share?: number; view?: number }
  liked?: true
  live?: string                                            // 直播中，觀眾數
  locked?: AppButton                                       // 要付費才看得到
  open?: AppAt; buttons?: AppButton[]
}
export interface AppComment { id: string; who: string; text: string; me?: true; reply?: AppButton }
export type AppField =
  | { kind: 'text'; key: string; label?: string; placeholder?: string; long?: true; value?: string }
  | { kind: 'choice'; key: string; label?: string; options: { value: string; label: string; hint?: string; pic?: AppCard['pic'] }[]; value?: string; many?: true }
  | { kind: 'number'; key: string; label?: string; min: number; max: number; value: number; unit: string }

/** turn 立刻跑一輪、stage 排進下一輪、say 把 text 放進輸入框、go 換頁；A 批再加 app 立刻生效、quiet 安靜的一輪 */
export interface AppButton {
  label: string; icon?: string; hint?: string; disabled?: string; tone?: 'primary' | 'danger'
  run: 'turn' | 'stage' | 'say' | 'go' | 'app' | 'quiet'
  command?: string; params?: Record<string, unknown>; text?: string; to?: AppAt
}
```

**對話**：`export type ChatLine = { who: 'them' | 'note'; text: string }`；`chatLines(body: string, names: string[]): ChatLine[]`（純函式，介面在串流時也用它）：

| 一行 | 變成 |
|---|---|
| 「〈names 任一個〉：內容」（全形或半形冒號，名字前後的粗體符號與空白容忍） | `them`，去掉名字 |
| 整行在括號裡，例「（已讀）」 | `note` |
| 其他 | `note`；但整段沒有任何一行符合第一種時，全部當 `them` |
| 空行 | 略過 |

- 立刻跑一輪：介面用現有的 `runStaged(s, '', [...已經排好的, 這一個], cb)`，不需要新的入口。
- `disabled` 由引擎用現有的試算填；`appView`、`deviceViews`、`notices` 唯讀，不能擲骰。

## 5. 要測的

1. 沒有用到新欄位的模組組合（含所有測試模組）：`statusTabs`、`personTabs`、`availablePanels` 和現在一字不差。
2. 分頁放進裝置：側欄沒有那一頁；`deviceTab` 有同樣的群組、面板、按鈕與 `disabled`；裝置分頁沒載入時留在側欄；`personTabs` 不變。
3. 三種提示詞、存檔在放進裝置前後一字不差（INV-104）。
4. `apps`：0 個、2 個圖示；鍵重複；角標；`when` 不成立。
5. 通知：成立、不成立；同一件事重算 id 不變；找不到 App 的略過；超過 20 則；重生成、切換版本、倒回之後跟著狀態。
6. `deviceOff`：`online` 的灰掉、其他照常；總角標不含灰掉的。
7. `chatLines`：全形、半形、粗體、名字的別稱、沒寫名字、只有「（已讀）」、中間夾一行旁白、內容裡有冒號、空字串、串流到一半的最後一行。
8. 測試模組：`engine/src/testing/fixtures.ts` 加一個「信匣」（`mailboxFixture`，`device` 版面、一個 `app` 面板、一個放進去的分頁、一則通知），放進 `ALL_FIXTURE_MODULES`；冒煙多一步。

## 6. 實作和工單的差異

1. `chatLines(body, names, live?)` 多一個參數：串流時（`live`）最後一行還看不出是誰說的先不列。整行在括號裡的一律是說明；「沒有任何一行寫名字時全部當對方」只算不在括號裡的行。
2. `AppButton` 多 `ask`（按下先問一句，和現有面板按鈕相同）；`jump` 回傳的多 `label`（按鈕上的字，省略時用面板名稱）。
3. 沒有 `app` 的面板，`appView` 給一塊 `sections`：介面打開一個面板的 App 只有一條路。
4. 不在手上時，打不開的 App 的通知不列（工單只寫角標不算）；拿回來就出現。
5. `online` 只看直接放在裝置分頁的面板；放進去的分頁一律打得開。
6. `dataProblems` 多三種訊息：要放進的裝置不存在、要放進的不是裝置、裝置放進裝置。
7. 型別放在 `kernel/device.ts`（模組寫 `app`、介面畫都用得到）。`contactView` 的按鈕在 App 打不開時帶 `disabled`。
8. 核心加一個查詢 `core.people.names`（id → 現在的名字、稱呼、世界包寫的名字、玩家改名之前的名字），給 `chatLines` 用。
9. A、B 批才用的區塊（`cards`、`post`、`form`…）只有型別，引擎已經會替它們填 `disabled`。
