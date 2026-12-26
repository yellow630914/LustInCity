# 魔都迷途 — 程式架構：核心框架、題材模組、世界觀模組

> 對應設計書 01 章 §6（模組化架構）。決策紀錄見 `dev/adr/0001-三層切分與模組系統.md`。

## 1. 目標

**換一套世界觀時，核心框架整個沿用，只要另外開發符合那個世界觀的模組與資料。**

做法是把程式分成三層：

| 層 | 放什麼 | 位置 | 換世界觀時 |
|---|---|---|---|
| 核心框架 | 指令匯流排、事件、驗證、玩家確認、亂數、tick、AI 管線、提示詞、世界包（含曆法）、記憶、狀態欄機制，加上任何世界都需要的核心模組（回合、時間、行事曆、空間、人物、事實） | `engine/src/{core,ai,prompts,world,kernel,pipeline}`、`engine/src/modules/core`、`ui/` 的框架部分 | 不動 |
| 題材模組 | 一類題材都用得上的系統（身體、經濟、物品、關係、組織、手機、平台……）。只寫機制，名詞與數值由世界包資料提供 | `engine/src/modules/common/<模組>` | 同題材的世界直接選用；不同題材的世界挑用得上的 |
| 世界觀專屬 | 只有這個世界觀才有的規則（場所風聲與掃黃）＋內建世界包資料 | `engine/src/worlds/<世界>/`（`index.ts`、`modules/`、`data/`） | 重寫 |

世界觀以 `WorldDefinition` 描述（`engine/src/kernel/types.ts`）：

```typescript
interface WorldDefinition {
  id: string                 // 'lustincity'
  name: string               // '魔都迷途'
  packs: unknown[]           // 內建世界包（世界概述、世界書條目、地點、角色、開局）
  modules: GameModule[]      // 選用的題材模組 + 世界觀模組；核心模組一律載入
}
```

## 2. 分層與 import 規則

```
L0 core        型別、遊戲狀態的資料形狀、年齡驗證
L1 infra       ai（AI 路由）、prompts（提示詞組、組裝、context 預算）、world（世界包、世界書觸發、ST 匯入）
L2 kernel      模組系統：GameModule、Kernel
L3 pipeline    一輪的流程、Session
L4 modules     core（核心模組）、common（題材模組）
L5 worlds      世界觀定義、世界觀模組、內建資料
```

| 規則 | 由誰把關 |
|---|---|
| 下層不 import 上層；core / infra / kernel / pipeline / modules 都不知道 `worlds/` 存在 | `engine/tests/layers.test.ts` |
| 模組只 import `kernel/index.ts`（公開入口）與自己資料夾的檔案；**模組之間不直接 import** | 同上 |
| `engine/src/testing/`（測試用模組）只 import kernel 的公開入口；框架與模組都不 import 它，只給測試與介面的測試模式用 | 同上 |
| 世界觀模組另外可以讀自己世界的 `data/` | 同上 |
| 登錄檔（`modules/core/index.ts`、`modules/common/index.ts`、`worlds/<世界>/modules/index.ts`、`worlds/<世界>/index.ts`）負責把模組串起來 | 同上 |
| 框架與題材模組的程式碼（註解以外）不出現特定世界觀的名詞（四季國際、塞壬、夜蝶、滬海……） | 同上 |
| 字串也算依賴：core / infra / kernel / pipeline 的程式碼不寫死模組 id 與「模組 id.查詢名」，core / infra / kernel 也不寫死實體種類（`npc`、`location`……）；kernel 與管線要用模組的東西走 `GameModule.services`（ADR 0017） | 同上（INV-30） |
| 只有 lic-architect 能改核心框架；lic-feature 只能寫模組與世界觀 | `.claude/lic/hooks/guard.mjs` |

模組之間要互動時：

- **讀別的模組的資料** → `ctx.query('模組id.查詢名', …)`（模組沒載入時回傳 `undefined`，要能退化）。
- **回應別的模組的變化** → 事件訂閱（`GameModule.subscribe`，ADR 0012）：聽事件的名字，不 import 對方。
- **叫別的模組做事** → 後續指令（`ctx.dispatch(type, params)`，ADR 0012）：走同一條指令匯流排與驗證；處理的模組從 `cmd.by` 知道是誰送的。
- **回應玩家拒絕確認** → 提出指令的模組寫 `CommandHandler.declined`（ADR 0002）。
- **需要別的模組一定存在** → `dependencies` 寫上它的 id；kernel 載入時檢查。

## 3. 系統歸屬

設計書每一個系統放在哪一層。「題材」欄：**任何**＝任何題材都用得上的玩法，**現代**＝現代都市題材才有意義。

| 章 | 系統 | 層 | 模組 id / 位置 | 題材 |
|---|---|---|---|---|
| 01 §3 | 指令匯流排、三層級、驗證器、玩家確認 | 核心框架 | `kernel` | — |
| 01 §5 | 事件溯源、重播、Swipe 與分支 | 核心框架 | `kernel`、`pipeline` | — |
| 01 §6 | 模組介面（含事件訂閱、後續指令、地點動作） | 核心框架 | `kernel/types.ts`（ADR 0012、0013） | — |
| 01 §7 | 場景模式（登錄表；各模式由模組註冊） | 核心框架 | `kernel`（ADR 0014） | — |
| 01 §8 | 世界模擬（tick） | 核心框架 | `kernel` | — |
| 01 §9–10 | LLM 抽象層、context 預算 | 核心框架 | `ai`、`prompts` | — |
| 02 | 記憶（回合紀要、實體記憶、章節摘要、檢索） | 核心框架 | 檢索：`pipeline/memory.ts`；候選：各模組的記憶掛點（`core.turn`、`core.facts`、`core.people`、`core.calendar`、`core.memory`）（§16）；章節摘要（§17）；人物事實（§18）；整理記憶：`pipeline/maintain.ts` | — |
| 03 | 狀態欄（Schema 驅動，由介面渲染） | 核心框架 | `kernel` 的 status 群組 + `ui` 的 StatusPanel | — |
| 01、06 | 遊戲時間、行事曆 | 核心模組 | `core.time`、`core.calendar`（M1） | — |
| 04 | 地點圖與移動（最短路徑與路程、地點的層級、地點標籤、同行的人、地圖、點地圖移動的安靜的一輪） | 核心模組 | `core.space`、`pipeline/map.ts`（§26，ADR 0038） | — |
| 04 | 垂直地圖、門禁、時段、偶遇 | 題材模組＋世界包資料 | `access`、`hours`、`encounters`＋`worlds/lustincity/data`（ADR 0039，M4 決定 D1） | 任何 |
| 04 | 四季國際中心的層級、樓層、單位、門禁表、時段表、偶遇表 | 世界包資料 | `worlds/lustincity/data` | — |
| 04 §9 | 居住選項（住處、租下、搬家、住處品質） | 題材模組＋世界包資料 | `housing`（M5，M4 決定 D3、M5 決定 D1、D10）；租約是 `contract` 的合約 | 任何 |
| 04 | 城市節點 | 世界包資料 | `worlds/lustincity/data` | — |
| 05 | 物品、容器 | 題材模組 | `inventory` | 任何 |
| 05 §3.3 | 場所設備欄 | 題材模組 | M9（和直播設備一起；M5 決定 D11） | 任何 |
| 05 | 衣櫃、分層穿著、外觀衍生 | 題材模組 | `wardrobe` | 任何 |
| 05 §6 | 商店（實體店、網購、議價） | 題材模組 | `shop`（M6） | 任何（網購：現代） |
| 06 | 帳務、固定支出、帳單 | 題材模組 | `economy` | 任何 |
| 06 | 借貸階梯 | 題材模組 | `loan` | 現代 |
| 06 §6 | 合約（邀約、條款、隱藏條款、簽約：玩家說了就簽並通知、猶豫先問；解約：玩家明說才做、猶豫先問；換約） | 題材模組＋世界包資料（範本、條文） | `contract`（M5） | 任何 |
| 07 | 精力、壓力、狀態標籤、經歷紀錄 | 題材模組 | `body` | 任何 |
| 07 §2.7 | 主角的身體部位（十四段文字）、正文寫到的改變、照依據改寫 | 核心框架 | `core.people`（`people/parts.ts`）、`pipeline/maintain.ts`（§31，ADR 0048） | 任何 |
| 07 §4 | 療程（醫美、整形、調理）：一個療程一張卡，由正文驅動 | 題材模組＋世界包資料（在哪裡談、價錢） | `treatment`（M8，ADR 0048） | 任何 |
| 07 | 塞壬（B3 的前廳與會員區、會籍、療程的地點、培訓班的氛圍） | 世界包資料 | `worlds/lustincity/data`（M8-stage-data）；不寫世界觀模組（ADR 0048 §5） | — |
| 08 §3–7 | 組織框架（職能、生成器、四數值文化 + 氛圍）、主角的雇用與職位清單、組織事件、職場暗流 | 題材模組 | `organization`（M5） | 任何 |
| 08 §2、01 §3 | 職業資料、上班（批次動作、中斷交棒） | 題材模組 | `occupation`（M5） | 任何 |
| 08 | 直播工作室等組織原型、組織、職位、職業、合約範本、組織事件 | 世界包資料 | `worlds/lustincity/data`（M5-stage-data） | — |
| 09 | 課程（選修、進修班、培訓）、學籍一行、選修清單；宿舍是 `housing` 的一個住處 | 題材模組＋世界包資料（課程目錄、學校） | `courses`（M8，ADR 0049） | 任何 |
| 10 | 平台、貼文與演算法、引流 | 題材模組 | `platform` | 現代 |
| 10 | 直播（快速 / 互動、聊天室、打賞） | 題材模組 | `livestream` | 現代 |
| 10 | 夜蝶等具體平台 | 世界包資料 | `worlds/lustincity/data` | — |
| 11 | 手機殼與 App、訊息、通訊錄 | 題材模組 | `phone`（M6；App＝面板＋角標、手機分頁 `layout: 'apps'`、訊息在一輪之外傳、下一輪一次寫進故事，§40） | 現代 |
| 12 | 關係三數值 + attitude | 題材模組 | `relations` | 任何 |
| 12 | 秘密與知情、傳播、謠言、證據、身分與曝光 | 不做成系統（ADR 0047）：誰知道什麼寫在已知事實與人物筆記，玩家可以直接改（§30） | — | — |
| 13 | 場所風聲三檔、掃黃事件表、案底旗標 | 世界觀 | `lustincity.venue_heat` | — |
| 13 | 技能（開放清單） | 題材模組 | `skills` | 任何 |
| 13 | 知識解鎖（黑話是資料） | 題材模組 + 世界包資料 | `knowledge` | 任何 |
| 14、16 | AI 導演（每隔幾輪給正文一句方向、劇本的鉤子）、故事偏好 | 題材模組 | `director`（M10；ADR 0055、0058） | 任何 |
| 14 | 文風 | 核心框架 | 提示詞組（`prompts`） | — |
| 14 | 結局軸線 | 世界觀 | `lustincity.endings`（待定 Q03） | — |
| 15 | 開局（預設開局、自訂建角、勾選項目、引導期） | 核心框架 + 世界包資料 | `pipeline`、`world/start.ts`、世界包的 `start` | — |
| 16 | 年齡約束、內容偏好 | 核心框架 | `core/validate.ts`、ui 設定 | — |
| 17 | 親密場景（三種進行方式、主導天秤、興奮度、收尾） | 題材模組 | `intimacy` | 任何 |
| 18 | 形象圖與插圖 | 核心框架（ui） | `ui/src/services/image` | — |

## 4. 模組怎麼寫

一個模組是一個 `GameModule` 物件（完整欄位見 `engine/src/kernel/types.ts`）。範例（節錄自題材模組 `body`，完整規格見 `dev/work/M3-body.md`；M3-core 時 `body` 還沒寫，以工單為準）：

```typescript
// engine/src/modules/common/body/index.ts
import type { GameModule, World } from '../../../kernel'

export const BODY_ID = 'body'
interface BodyState { stamina: number; stress: number; statuses: StatusTag[]; experiences: Experience[] }

// 世界資料（world.modules.body）：檔位字、睡眠參數、狀態標籤範本……缺的欄位用預設（預設不寫世界觀名詞）。World 載入後不變，可以快取
const cache = new WeakMap<World, BodyData>()
const dataOf = (w: World) => cache.get(w) ?? (cache.set(w, parseBodyData(w.modules?.[BODY_ID])), cache.get(w)!)

export const bodyModule: GameModule<BodyState> = {
  id: BODY_ID,
  name: '身體狀態',
  tier: 'common',
  chapter: '07 章',
  dependencies: ['core.time'],
  // 開局的值在世界包的 start.modules.body；讀進來要夾值（不信任資料）
  initState: (world) => startOf(world.start?.modules?.[BODY_ID]),
  // 世界資料的問題（給人看的句子），Kernel.dataProblems 收集
  checkData: (world) => bodyDataProblems(world.modules?.[BODY_ID]),
  events: {
    // 這個模組擁有的事件；狀態只在 reducer 裡改。只要 reducer 時直接寫函式
    stamina_changed: {
      // payload 存「實際的變化量」（resolve 先夾好值），撤銷時反向才精確
      reduce(state, e) {
        const st = state.modules[BODY_ID] as BodyState
        st.stamina += Number(e.payload.delta)
      },
      summary: (e) => `精力 ${Number(e.payload.delta) > 0 ? '+' : ''}${e.payload.delta}`,  // 「本輪狀態變化」面板的一行
      icon: 'heart',
      undo: (ctx, e) => void ctx.emit('stamina_changed', { delta: -Number(e.payload.delta) }),
    },
  },
  commands: [
    // label：給人看的名稱，拒絕的理由寫成「睡覺：……」（ADR 0007）；judged：花多久由引擎決定，萃取送來時用 recordAs 改成照正文記錄
    { type: 'sleep', tier: 1, label: '睡覺', description: '睡覺', params: { hours: '睡幾小時（可省略）' }, judged: true,
      recordAs: (cmd) => ({ ...cmd, type: 'record_sleep' }), resolve(ctx, cmd, out) { /* ctx.gather('staminaRecovery', 時數)、ctx.emit(...)、out.facts.push(...) */ } },
    // 一次變多少是故事上的判斷，寫在參數說明（提示詞）；程式只擋看不懂的數字、把精力夾在值域 0–上限（ADR 0019、0021）
    { type: 'modify_stamina', tier: 2, label: '精力變化', description: '正文中精力明顯變化',
      params: { delta: '變化量（正數恢復、負數消耗，照正文的程度估計，一般一次在 ±30 以內）' },
      validate: (ctx, cmd) => (Number.isFinite(Number(cmd.params.delta)) ? { ok: true } : { ok: false, severity: 'reject', reason: '數值無效' }),
      resolve(ctx, cmd) { /* 精力夾在 0–上限，事件記實際的變化量 */ } },
  ],
  ticks: [{ id: 'body.expire', interval: 'on_time_advance', run(ctx, span, out) { /* 到期的狀態標籤 */ } }],
  prompt: [{ id: 'body.state', title: '身體', placement: 'state', render: (ctx) => `精力 62/100（尚可）｜壓力 45（緊繃）` }],
  extraction: [{ id: 'body', text: '主角明顯變累或恢復精神時，用 modify_stamina 記下' }],
  // 分頁（ADR 0035）：依類別，不依模組；用到的分頁自己宣告（同 id 以先載入的為準）
  tabs: [{ id: 'condition', title: '角色狀態', icon: 'heart', order: 10 }, { id: 'history', title: '經歷', icon: 'hourglass', order: 40 }],
  // 狀態欄：note 是數值條旁的檔位字；panel 是點群組標題打開的面板；collapsed 預設摺疊；tab 是放在哪一頁
  status: [{ id: 'body', title: '身體', icon: 'heart', tab: 'condition', render: (ctx) => [{ label: '精力', kind: 'meter', value: 62, max: 100, note: '尚可' }] }],
  // 面板（ADR 0030）：人物對話框裡主角的一頁；按鈕只能送開放給介面的指令，灰掉的理由由引擎試算。一個面板只在一頁，要分頁就拆
  panels: [
    { id: 'body.person', title: '身體', scope: 'person', tab: 'condition', when: (ctx, subject) => subject === 'pc', render: (ctx) => [/* 狀態標籤 */] },
    { id: 'body.experiences', title: '經歷', scope: 'person', tab: 'history', when: (ctx, subject) => subject === 'pc', render: (ctx) => [/* 經歷時間軸 */] },
  ],
  // 貢獻點（ADR 0030）：外觀由衣櫃收集；這裡只照形狀 { text } 回傳，不 import 衣櫃
  contributes: { appearance: (ctx) => ({ text: '宿醉：眼睛浮腫' }) },
  queries: { stamina: (ctx) => ({ value: ctx.slice<BodyState>(BODY_ID)?.stamina, max: 100 }) },
}
```

寫模組時要守的：

1. **狀態只經過事件改變**：在 `resolve` / `run` 裡 `ctx.emit(type, payload)`，由自己的 reducer 改 `state.modules[id]`。不直接改 `ctx.state`。一個事件型別只能有一個擁有者。payload 建立後不可變（kernel 會凍結）：reducer 不改 payload，也不把 payload 的物件直接放進狀態（要複製，INV-12）。
2. **指令分三層**（01 §3.3）：L1 行動介面、意圖解析、萃取都能用；L2 通用修改、L3 新實體開放給 AI（意圖解析與萃取），介面不能直接送。`sources` 可以覆寫。指令寫 `label`（給人看的名稱）。
3. **驗證分兩種**（ADR 0007）：
   - **結構檢查**（`validate`、一般的驗證規則）：所有來源都跑。格式、對象存在、數值夾在欄位本身的值域、時間不溢位（`isGameTime`）。回傳 `reject` / `clamp`（附 `fixed`）/ `ask_player`。`reject` 可以附 `data`（例：`{ code, amount }`），併進 `command_rejected` 的 payload：之後要知道「為什麼被拒絕」的程式讀它，不比對給人看的字。
   - **合理性檢查**（`plausibility`、驗證規則標 `plausibility: true`）：只在寫正文之前跑（意圖解析、介面），萃取略過。門禁、時段、到不到得了、精力夠不夠上班這類世界的規則寫在這裡（引擎的判定，不是限制 AI 的輸出）。
   - **判定類的行動**（`judged: true`）：結果在寫正文之前由引擎決定（擲骰、花多久）。萃取不能用；萃取送來時用 `recordAs` 改成照正文記錄的指令（例：`move` → `arrive`、`wait` → `advance_time`），沒有 `recordAs` 就拒絕。
   - **AI 輸出的限制寫在提示詞，不寫成程式**（使用者 2026-12-16，ADR 0019）：意圖解析與萃取都一樣。程式只做結構檢查——格式與型別、對象存在、年齡 ≥ 18、數字溢位（`GAME_TIME_MAX`）、資料的一致（時間不倒退、同一個名字不同時指兩個人、同一件事不重複記）——不設故事上的數量、範圍、長度上限。數值夾在欄位本身的值域內（精力 0–100）是結構；一次變化的幅度（一次最多 ±30）、合理的長短（一次最多等 12 小時）是故事上的判斷。要 AI 少寫、寫短、寫在範圍內，寫進提示詞（預設提示詞組的規則、指令的參數說明、萃取各段的說明）。新加程式上的限制時，ADR 要寫明它屬於哪一種結構檢查。本節開頭範例的 `modify_stamina` 就是這樣寫：一次變多少寫在參數說明，程式只把精力夾在值域。文字欄位的長度上限（`EntityField.text` 的 `max`、`EntityKind.nameMax`）是擋失控輸出的安全網，寫寬一點（預期長度的數倍）；寫短的要求寫在提示詞（ADR 0021）。
   - `reason` 是給人看的句子（會進正文的 prompt 與變化面板），不寫指令 id、來源名稱、英文欄位名。
   - **本來就是那樣、或正文的時刻對不上**，玩家知道了也沒有差別的，用 `moot(理由)`（kernel 公開入口）：不列進本輪變化，只留在檢視；給 AI 的照樣有（§44）。玩家要做的事沒做成、正文寫了而沒記到的不是這一種。
   - 和年齡有關的理由只用正面寫法（「要 18 歲以上」），不寫反面字眼（16 章 §1.2、INV-9）。`checkAge(...).reason` 已經是正面寫法，可以直接當拒絕理由。
   - `resolve` 進行到一半才被拒絕（萃取的指令擲骰、`SceneError`）時，kernel 退回這個指令已經造成的一切，只留下被拒絕的一行（ADR 0016、INV-29）。
4. **主角的重大決定**（01 §3.6、ADR 0008）：越線、職位變更、改造、簽約、大額交易的指令寫 `confirm`，回傳 `{ title, summary, consequences }`（或驗證規則回 `ask_player`）。kernel 依來源處理：介面與玩家自己的話（意圖解析）直接執行；意圖解析標 `ask` 時存成確認請求（只活一輪；`ask` 和 `params` 並排，AI 寫進 `params` 裡時 `parseIntent` 也認並拿掉，所以指令的參數不能叫 `ask`）；正文寫主角做了的（萃取送來的）照樣執行、一定通知，已經做過的不再做一次（ADR 0068、§41）；系統與導演提出的拒絕。`title` 要寫出對象與金額，而且同一個決定不管由哪個指令提出都要一樣——「是不是同一件」就認它；一直算數的事（合約、欠款、工作、療程）另外寫 `standing`。對方已經答應、只差主角點頭的事，草稿標 `card: true`，由萃取的記錄引起的後續指令提出時出確認卡（第 12 點，ADR 0063）。拒絕的後果寫在 `declined`（請求作廢時不呼叫）。有期限的邀約是模組自己的狀態，不是確認請求（ADR 0008）。
   - **給人看的摘要與撤銷**（01 §4.4）：玩家看得到的變化，事件定義寫 `summary`（一句事實，和推進 `out.facts` 的句子寫成同一句）與 `icon`；**記了東西的都要寫怎麼撤銷**（`undo`；ADR 0070、INV-134、§43）：單獨一筆的寫函式，發反向事件；主角的一個決定（簽約、入職、下單）寫 `undo: true`，kernel 連它帶出的一切一起改回去，不用寫反向。這一次不行時寫 `canUndo`：回傳 `false`，或一句給玩家看的理由（例：「已經有同名的固定收入」）；玩家想不到為什麼的才寫理由。用函式的：指令用後續指令叫別人做的、看得到的事由 kernel 一起撤，看不到的整理（沒有摘要的）要自己聽反向事件改回來。同一件事這一輪被 AI 用別的指令另外記下的，寫 `undoWith(ctx, e)` 回傳那幾個事件的 id，會一起撤。流程性的事件不寫摘要（ADR 0003）。引擎照玩家的話直接做、代價又大、要讓玩家一眼看到的事，再寫 `notice(e, ctx, told)`：回傳一句完整的話，不用時回傳 null（例：`e.source` 是 `ui`，玩家自己按的）；介面畫成明顯的通知，附「回到這一輪之前」（ADR 0065、INV-129）。`told` 是正文替主角做的重大決定：一定通知，這裡回傳空值就用摘要，所以摘要寫不出對象與金額的要寫 `notice`（ADR 0068、INV-131）。一般的變化不寫，通知太多就沒有人看。
5. **敘事為核心**（P9）：狀態只放介面與規則用得到的欄位，其餘交給 AI 描述（寫進 prompt 片段或事實）。
   - **亂數**（ADR 0005）：只在判定裡用 `ctx.rng`（指令的 `resolve`、`declined`、tick 的 `run`、訂閱的 `run`、場景模式的 `turn`）（`int`、`chance`、`pick`、`weighted`、`shuffle`），結果寫進事件 payload；reducer 只讀 payload。不用 `Math.random`、`Date.now`（`tests/layers.test.ts` 會擋）。要擲骰的行動標 `judged`；萃取的指令裡擲骰，kernel 拒絕那一個指令（`RollError`），擲骰之前發的事件、寫的事實、送的後續指令一起退回（ADR 0016）。
   - **這一局固定、兩個不同的值**（ADR 0041 §2、INV-67）：組織文化的偏移、工資在範圍內的落點、條款幾天後發作，用 `stableUnit(ctx.state.seed, key)`（kernel 公開入口；`[0, 1)`，不消耗擲骰，查詢、貢獻、prompt、`initState` 也能用）。key 帶種類、東西的 id 與用途（例：`org:<組織 id>:<文化欄位>`）。**不得**用它決定「這一次會不會發生」（那是 `ctx.rng`）。見 §27。
   - **日期與星期**（ADR 0006）：不存進狀態，用 `calendarDate(ctx.world.calendar, t)`、`formatWorldTime(...)`（kernel 公開入口）或 `ctx.query('core.calendar.date')`。要在週初、月初做事寫 `interval: 'week' | 'month'` 的 tick（界線照世界包的曆法）。
   - **給正文的可發揮方向**（不是已經發生的結果）推進 `out.hooks`：`{ ai, player }` 兩句都要寫（§44、INV-135）。`ai` 進判定摘要的「可用的劇情鉤子」；`player` 是給玩家看的短短一句，寫發生了什麼。
   - **要讓正文與記憶知道的判定結果**（tick、訂閱、指令的結果）自己推進 `out.facts`，寫成一句事實，**只寫發生了什麼**：紀要原樣給玩家看，要正文把什麼寫清楚寫在 `out.hooks` 的 `ai`；只寫事件摘要的只進變化面板。萃取之後才判定的（萃取推進時間之後的 tick 與訂閱）由管線帶到下一輪的判定摘要（ADR 0018）。
6. **給 AI 的內容走 prompt 片段**：`placement: 'state'` 是本輪狀態（保護類，不被裁剪），`tasks` 決定送給哪些任務。**會一直累積、要讓 AI 想起的東西**（過去的經過、約定、舊的事實、不在場的人）用 `memory` 掛點（第 16 點、§16），不用 prompt 片段：片段是保護類，越積越多會擠掉別的內容；記憶段由核心統一打分、依預算裝填、去重。
7. **狀態欄走 status 群組**：介面只負責畫 `text` / `meter` / `tags`，不在元件裡寫規則。
8. **題材模組不寫世界觀名詞**：具體的地名、店名、平台名、數值表放世界包資料。
9. 寫在 `modules/common/<id>/`，在 `modules/common/index.ts` 的 `COMMON_MODULES` 登錄；要用它的世界觀在自己的 `modules/index.ts` 加進清單。
10. 測試：`testSession(replies, [模組])`（`engine/tests/helpers.ts`）＋假的 AI 服務；用到每一個掛點的範例模組在 `engine/src/testing/fixtures.ts`，kernel 的用法見 `engine/tests/kernel.test.ts`。
11. **新的一種 L3 實體**（店家、組織、職業……；ADR 0009）：在 `GameModule.entities` 登記 `EntityKind`（名稱、名字長度、欄位 schema、`sameName`、萃取名單放哪一段、`list`），新建的指令（tier 3）在 `validate` 裡呼叫 `ctx.entities.check(kind, params)` 做結構檢查，`same` 不是空的就照 `sameName` 合併或拒絕；辨識一律用 `ctx.entities.find`，不要自己比字串。範例：`engine/src/testing/fixtures.ts` 的 `shopFixture`。
12. **聽別的模組、叫別的模組做事**（ADR 0012）：`subscribe: [{ id, events: ['別的模組的事件'], run(ctx, e, out) }]`；要改別的模組的狀態就 `ctx.dispatch('它的指令', params)`，不直接改。訂閱與後續指令在判定的每一步之後執行，記在 system 帳上（撤銷起點那一行時一起撤：起點是萃取的記在 `GameEvent.origin`，是玩家的決定的記在 `startedBy`，§43），連鎖超過 4 代就停；重播不執行。後續指令做主角的重大決定時，連鎖的起點是玩家才會問玩家；起點是萃取時，草稿標了 `card` 才問；其他拒絕。範例：`scheduleFixture`；`card` 的範例在 `tests/rules-jobs-core.test.ts`。
13. **地點動作的按鈕**（ADR 0013）：`actions: [{ id, label, command, params?, hint?, icon?, order?, at?, when?, blocked?, quiet?, prepare? }]`，只能送開放給介面的 L1 指令。規則寫在指令裡（`validate`、`plausibility`），按鈕灰掉的理由由引擎試算；地點專屬的按鈕用 `at: 'listed'`，由世界包在 `LocationDef.actions` 列出。重複的機械動作（上班）寫 `quiet: true`：按下去是安靜的一輪，要交棒給正文時（中斷）在 `out.hooks` 寫鉤子（ADR 0041 §1、§27）。這一輪開始前要先請便宜的 AI 看一眼的寫 `prepare`（一種 `CrowdDef` 的 id）：結果由它的 save 存進狀態給 `resolve` 讀，失敗照樣開始（例：商店看店面的風格，05 §6.6）。範例：`energyFixture` 的 `test.work`。
14. **場景模式**（ADR 0014）：`scenes: [{ id, label, enter?, commands?, prompt?, length?, turn? }]`；進入用 `ctx.scene.enter(mode, { participants })`（先進入再發自己的事件；不允許時 kernel 把整個指令退回，ADR 0016）、結束用 `ctx.scene.exit(reason)`；只在模式中能用的指令標 `scenes`。要玩家開口的模式（`enter: 'player'`，預設）只有介面與意圖解析的指令能進入；訂閱、tick 裡先用 `ctx.scene.blocked(mode)` 問。範例：`sceneFixture`。
15. **kernel 要用的能力**（ADR 0017）：kernel 與管線自己要用的東西（目前有地點的定義 `locationDef`、人物的名稱 `personLabel`、地圖的節點 `mapNodes`）由模組在 `services` 提供，kernel 不寫死模組名稱。一項能力最多一個提供者；目前由核心模組 `core.space`、`core.people` 提供。題材與世界觀模組通常用不到；模組之間仍用查詢、訂閱、後續指令。
16. **記憶掛點與重要度**（ADR 0010、0022）：`memory: [{ id, tasks?, query?, collect?, filter? }]`。`collect` 回傳 `MemoryItem`（id 穩定、文字寫入後不變、大小在寫入時控制好；`importance` 1–5、`time`、`entities`、`location`、`covers` / `coveredBy`、模組自己的 `reasons`）；`query` 補充回想線索（例：行事曆把快到的行程標題加進 `focus`）；`filter` 在載入前過濾或改寫任何模組的候選，不分任務（現在沒有模組用；知情不靠過濾，ADR 0047）。三個都只讀（不能擲骰、送後續指令）。打分、排序、裝填由核心做，模組不自己排。涉及合約、改造、首次經歷、身分曝光的事件在 `EventDef` 寫 `importance: 4`（紀要重要度的下限，02 §2.2.1）。範例：`energyFixture` 的 `memory` 與 `test_contract_signed`。
17. **世界包的模組資料**（ADR 0030）：題材模組的資料表（物品目錄、衣櫃部位、生活檔次、狀態標籤範本……）放在世界包的 `modules.<模組 id>`，開局的值（開局的錢、衣服、關係）放在 `start.modules.<模組 id>`；模組從 `ctx.world.modules?.[id]`、`initState(world)` 的 `world.start?.modules?.[id]` 讀，格式自己定、自己解析（框架只確認值是 JSON 物件）。資料缺的欄位用模組的預設，**預設不寫世界觀名詞**（第 8 點）；讀進來的值做結構檢查與夾值（不信任資料）。`checkData(world)` 回傳資料的問題（給人看的句子），`Kernel.dataProblems(world, catalog?)` 收集（冒煙測試要求每一套世界觀都是空的；`catalog` 見「分頁（ADR 0035）」一節）。世界包是共用的、模組可以選載：沒載入的模組的 `modules.<id>` 沒人讀、不檢查，`tabs.assign` 同樣略過沒載入的模組的條目。`World` 載入後不變，可以用 `WeakMap<World, 解析好的資料>` 快取。模組的測試自己帶資料（`testSession(..., { world: (w) => ({ ...w, modules: {...}, start: { ...w.start, modules: {...} } }) })`），不依賴魔都迷途的資料。合併規則見 §24。
18. **貢獻點**（ADR 0030）：一件事由好幾個不認識彼此的模組一起決定時（外觀、精力恢復、籌碼、人物檔案的一行、物品的附註），**收集者**定義點的名稱、參數與值的形狀（寫在自己的檔頭與 §24 的表），用 `ctx.gather(點, ...參數)` 收集（依模組順序、丟掉 null / undefined）；**貢獻者**寫 `contributes: { 點: (ctx, ...參數) => 值 }`，照形狀回傳，不 import 收集者的型別。貢獻是唯讀的（不能擲骰、送後續指令、進出場景）。收集者對形狀不對的值要容忍（略過，不丟錯）。依賴因此反過來：之後的模組（住處、秘密、妝容、塞壬）只要寫 `contributes`，不用回頭改收集者。模組之間要「現在算一個值」用貢獻點；要「別的模組的狀態」用 `ctx.query`；要「發生了什麼之後做什麼」用訂閱。
19. **面板**（ADR 0030）：模組自己的畫面（帳務、衣櫃、關係頁、經歷時間軸；之後的手機 App）寫 `panels: [{ id, title, icon?, order?, scope?, toolbar?, when?, render }]`，`render` 回傳分節、列（文字、數值條、標籤、淡色、強調）與按鈕；介面用一個通用元件畫，不為模組寫元件。`scope: 'person'` 是人物對話框裡的一頁（`subject` 是 `'pc'` 或人物 id）。按鈕只能送開放給介面的指令（否則 `Kernel.panels` 丟 `KernelError`）；規則寫在指令（`validate`、`plausibility`），灰掉的理由由引擎試算（和地點動作同一個，INV-26、INV-44）；要先問玩家一個值的按鈕寫 `ask`；要填好幾格的寫 `fields`（一張表，欄位和 App 的表單一樣；只給立刻生效的指令用）。兩種都不試算。**按鈕不立刻跑一輪，排進下一輪**（`runStaged`；介面的小標籤，可以取消）。小標籤由 `stagedLabel` 組成「按鈕的字：列的 `name`（玩家填的值）」，沒打字時它就是玩家那一行、意圖解析也照著讀，所以排進下一輪、帶參數的按鈕所在的列一定要寫 `name`（那樣東西的名稱，不是欄位名；守門測試 `tests/staged-label.test.ts`，AI-98）。狀態欄的群組可以寫 `panel`（點標題打開，要是 game 的面板）、`collapsed`（預設摺疊），數值條可以寫 `note`（檔位字）。範例：`engine/src/testing/fixtures.ts` 的 `panelFixture`。
20. **分頁**（ADR 0035）：狀態欄群組與面板（game、person）寫 `tab: '分頁 id'`，放在哪一頁由「類別」決定（錢、身體、衣著、經歷……），不是由模組決定；用到的分頁在 `tabs: [{ id, title, icon?, order? }]` 自己宣告一份（別的模組也宣告同一個 id 時以先載入的為準；沒有模組宣告的分頁，建立 kernel 時 `KernelError`）。分頁 id 用類別的英文小寫，不用模組 id。沒寫 `tab` 的放預設分頁（`DEFAULT_TAB_ID`，「其他」）。一個面板只在一頁，內容要分在兩頁就拆成兩個面板（例：`body.person` 與 `body.experiences`）。世界包的 `tabs` 可以改名、改順序、加分頁、改放（§24）。介面用 `statusTabs`、`personTabs`（`pipeline/panels.ts`）畫，不寫死分頁或模組 id。
21. **地點的功能**（ADR 0038 §4，04 §6.5）：會建立資料、AI 掌控不了的功能（商品清單、住處、診所的療程……）是 L1 指令 `sources: ['ui']`，由地點動作或面板的按鈕開（規則寫在指令，灰掉的理由由引擎試算）；開了之後模組貢獻 `placeFeatures`（`(ctx, 地點 id) => string[]`，功能 id），由世界包的 `modules['core.space'].featureTags` 對照成地點標籤（只影響描述與顯示）。功能不檢查地點的上下層、不檢查標籤（要提示寫在按鈕的 `hint`，不擋）。AI 只能用 `tag_location` 加描述用的標籤，不能開功能。地圖上的一行附註（門禁、營業）貢獻 `placeNote`（§24、§26）。
22. **App 裡的小動作與旁人寫的字**（ADR 0052，§34）：主角在 App 裡按讚、發一則這種**不花一輪**的事寫成 `app: true` 的指令（玩家改資料仍用 `instant`）；最多只能花錢、把一句話記進事實（後續指令要標 `afterApp`），不推進時間、不寫判定摘要，要正文知道的自己留著、下一輪寫進提示詞片段。別人寫的東西、別人的反應用 `crowd: [CrowdDef]` 請便宜的 AI 寫：數字、誰在場、發生了什麼由 `build` 決定，AI 只寫字；名字盡量由引擎填；寫好用自己的 `unlisted` 指令存回，之後不再寫。**素材照送，不因為模型可能拒寫就少給或多加限制**；沒寫出來就留空，介面照原樣顯示 `reason`，給「再試一次」。
23. **有側欄、有自己畫面的場景**（ADR 0051，§37）：`SceneModeDef.side` 指到一種 `crowd`（不寫 `save`），`SceneModeDef.view` 回傳整個場景的畫面。發生了什麼、多少錢、誰送的由 `turn`／指令在判定時算好寫進事件，`build` 把它們放進 `fixed`；正文只寫看得到的過程，側欄只寫旁邊的人說的話。場景裡的 App 動作（`app` 指令）自己記下是哪一輪之後做的：`view.lines` 顯示這一輪的，下一輪的 `build` 只放上一輪之後的——這樣重生成不會變成兩份。`app` 指令不能寫 `scenes`，要不要在場景裡由 `validate` 看自己的狀態。範例：`boardFixture` 的 `test_tale`。
24. **玩家可以編輯的清單**（ADR 0072，§45）：模組的世界資料裡有一份「一筆一筆」的清單，玩家會想在世界書畫面看、加、改、刪時，寫 `lists: [{ id, title, unit, path, key, fields }]`。範圍用解析資料時同一組常數；解析照樣不信任資料（匯入的檔沒有經過畫面）。系統靠 `id` 找的定義（物品目錄、合約範本）不要宣告。

## 5. 換一套世界觀

1. 在 `engine/src/worlds/` 開一個資料夾（例：`worlds/neon_harbor/`）。
2. `data/`：一個 base 世界包（世界概述、地點、角色、開局、曆法 `calendar`），需要的話再加世界書。曆法可以是公曆、自訂（月份與星期自己定），或省略（只用「第 N 天」）；見 ADR 0006。可以從 ui 的世界書畫面匯入 SillyTavern 世界書再匯出。
3. `modules/index.ts`：從 `modules/common` 挑用得上的題材模組，加上自己的世界觀模組（`modules/<id>/`）。
4. `index.ts`：匯出 `WorldDefinition`，在 `worlds/index.ts` 的 `WORLDS` 登錄。
5. 提示詞組的預設是世界觀中立的（以 `{{world}}`、`{{city}}` 等巨集帶入名稱；預設文風「都市寫實」可在提示詞畫面換掉）；世界觀專屬的文風寫在世界書的 directive 條目。
6. 冒煙測試（`engine/tests/smoke/`）會自動對 `WORLDS` 裡的每一套世界觀跑主幹流程。

## 6. 一輪的事件、分支與玩家操作（M1 第一批）

一輪的每一步都寫成事件（核心模組 `core.turn`，01 §5.3）：

```
turn_started { turn, input, commands }      ← 重新判定、回到這一輪之前（倒回）從這之前分出
intent_parsed { commands, summary }
（判定的事件：指令、環境時間、tick、確認請求、被拒絕的嘗試）
turn_resolved { brief }                     ← 重生成正文從這之後分出
narration_written { entry }                 ← 再記一次從這之後分出（§36）
extraction_parsed { … }
（萃取的事件）
record_written { record }
（整理記憶：一章到期時 chapter_summarized { chapter }，ADR 0023）
```

| 給介面的入口 | 檔案 | 說明 | ADR |
|---|---|---|---|
| `runTurn(s, input, { commands })` | `pipeline/turn.ts` | `commands`：介面直接送的指令（回答確認請求；之後的地點按鈕），先於意圖解析的指令判定。`input` 是空白時不做意圖解析（ADR 0043）。判定完之後，之前輪次沒有回答的確認請求作廢 | 0002、0008、0043 |
| `answerCommand(id, 'confirm' \| 'decline')` | `pipeline/changes.ts` | 回答 `state.pending` 裡的確認請求（只有這一輪的；玩家也可以直接打字回答） | 0002、0008 |
| `TurnResult.unlisted`、`unlistedChanges(s, turn)` | `pipeline/changes.ts` | 沒有列進 `changes` 的拒絕（`moot`，對玩家沒有差別）：給「檢視提示詞」看的文字，有才有（§44） | 0071 |
| `TurnResult.changes`、`turnChanges(s, turn)` | `pipeline/changes.ts` | 本輪狀態變化：`ChangeLine { kind: change / rejected / pending / decision, text, icon, source, undoable, undoWhy, rewindOnly, undoes, undone, maybeSame, notice, again }`；`text` 是完整的句子，介面照樣顯示；`undoWhy` 是本來撤得了、這一次不行的理由（`canUndo` 寫的、跟著哪一行一起撤、後面的事已經用到它）；`rewindOnly` 是只能整輪退回，介面看它決定要不要在理由旁邊放「回到這一輪之前」，不比對理由的字；時間、擲骰這類沒有，介面不放按鈕；`undoes` 是撤銷時會一起退的幾行；`maybeSame` 是「可能重複」的付款和哪一筆像（§41）；`notice` 有值時另外畫成明顯的通知，附「回到這一輪之前」（現算、不存進事件；撤銷掉的沒有）；`again` 是看起來記過、沒有再記的那一行，給「補記」（`recordAgain`） | 0003、0007、0008、0065、0068、0070 |
| `undoChange(s, eventId)` | `pipeline/changes.ts` | 撤銷最新一輪的一行，不管是誰引起的；連同它帶出的後續（§43） | 0003、0050、0070 |
| `runInstant(s, { type, params })` → `{ ok, reason? }` | `pipeline/changes.ts` | 玩家直接改資料：立刻生效、不花一輪、不退回（§30） | 0046 |
| `TurnCallbacks.onChoice(draft)` | `pipeline/choice.ts` | 有的指令執行前要請玩家挑怎麼做：回傳挑的，或 null（先不要）（§38） | 0056 |
| `regenerateTurn(s)`、`rejudgeTurn(s)`、`swipeState(s)` | `pipeline/turn.ts` | 重生成正文（判定不變）、重新判定（重跑整輪） | 0004 |
| `reextractTurn(s)`、`reextractState(s)` | `pipeline/turn.ts` | 再記一次：正文不變，只重跑萃取、記帳、整理記憶（§36） | 0060 |
| `turnVersions(s, turn)`、`switchVersion(s, versionId)` | `pipeline/turn.ts` | Swipe 的版本與切換；再記過的那一版用最新那一份記錄 | 0004、0060 |
| `rewindTurn(s)` → `Branch`、`canRewind(s)` → `string \| null` | `pipeline/turn.ts` | 回到這一輪之前：在最新一輪開始前分出 `reason: 'rewind'` 的新分支、不重跑（不呼叫 AI）；原本那一輪在 `branch.parentId`，`switchBranch` 切回去；倒回後重玩的同一輪在 `turnVersions` 裡是 `rewind` 版本。`canRewind` 是灰掉的理由（INV-60） | 0040 |
| `typedInput(s, turn?)` → `string` | `pipeline/turn.ts` | 那一輪（預設最新）玩家自己打的字；按鈕上的字、指令帶的話不算，沒打字是空字串。回到這一輪之前之後放回輸入框用，要在倒回**之前**讀 | 0065 |
| `saveGame(s)` → `SavedGame { state, timeline, characters }`，整份交給 `createSession` | `pipeline/timeline.ts` | 存讀檔要帶分支樹與這一局的角色名單（§30） | 0004、0073 |
| `maintainMemory(s, signal?)`、`TurnStage` 的 `memory`、`TurnResult.memoryPrompts` | `pipeline/maintain.ts`、`pipeline/turn.ts` | 整理記憶：一輪記帳完（`record_written` 之後）有到期的工作（章節、已知事實、主角的部位、人物筆記）時才跑（`onStage('memory')`）；失敗只有警告，下一輪再試；一輪之外也能單獨呼叫（沒有到期時什麼都不做） | 0010、0023 |

`TurnResult.prompts.extraction` 是第一個萃取請求的 prompt；萃取拆成多個請求時（`AiConfig.extractionSplit`），全部在 `TurnResult.extractionPrompts`（ADR 0007）。

介面用 `markRaw` 保存 session、以物件參照判斷要不要重畫，所以引擎的 reducer 修改已經存在的正文或紀要時要換成新物件（例：`record_revised`），不要就地修改。指令被拒絕時的還原點（ADR 0016）也靠這一條：事件、紀要、正文放進日誌之後不再就地修改，還原時只記它們的元素參照。

## 7. 亂數與曆法（M1 第二批）

| 東西 | 檔案 | 說明 | ADR |
|---|---|---|---|
| `GameState.seed`、`ModuleContext.rng` | `core/rng.ts`、`kernel/kernel.ts` | 亂數由「存檔種子 + 下一個事件的序號 + 同序號下第幾次」決定；只在判定裡用；重新判定不換種子（新的序號就是重擲），重生成正文沿用判定事件，失敗重試同一個序號 | 0005 |
| `newGameFromWorld(world, { seed })` | `pipeline/session.ts` | 指定存檔種子（測試、e2e 劇本、重現問題）；省略時隨機 | 0005 |
| `WorldPack.calendar`（`CalendarDef`） | `world/types.ts`、`world/pack.ts` | 世界包的曆法：公曆、自訂（固定天數的月份、任意長度的星期）或沒有 | 0006 |
| `calendarDate`、`formatWorldTime`、`formatDay`、`findDay`、`periodIndex` | `world/calendar.ts`（kernel 公開入口也有） | 日期、星期、「第 12 天（週五）21:40」、AI 寫的日期換成第幾天、週與月的界線 | 0006 |
| 核心模組 `core.calendar` | `modules/core/calendar.ts` | 行事曆項目（`add_calendar_entry`、`cancel_calendar_entry`，L2）、到時提醒（tick，進變化面板與劇情鉤子）、prompt 的日期對照、狀態欄「行事曆」一組、查詢 `date` / `entries` / `upcoming` / `conflicts` | 0006 |
| `Resolution.hooks`、tick 的 `week` / `month` | `kernel/types.ts` | 判定階段的 hooks 進 `NarrativeBrief.hooks`；週與月的 tick 照曆法 | 0006 |

介面的工單：`dev/work/M1-calendar-ui.md`（時間帶星期、e2e 劇本的固定種子）；資料：`dev/work/M1-calendar-data.md`（魔都迷途的曆法，開局日期待使用者確認）。

## 8. 萃取放寬與確認簡化（M1 第三批）

正文寫出來就是結果（ADR 0007）；玩家的話就是確認（ADR 0008）。

| 東西 | 檔案 | 說明 | ADR |
|---|---|---|---|
| 判定的順序 | `kernel/kernel.ts` | 來源檢查 → `validate` → `plausibility`（萃取略過）→ 驗證規則（萃取略過 `plausibility: true` 的）→ 重大決定 → `resolve`。萃取的 `resolve` 裡擲骰（`RollError`）→ 拒絕那一個指令，退回它已經造成的變化（ADR 0016） | 0007、0016 |
| `CommandHandler.label` / `judged` / `recordAs` / `plausibility` / `unlisted`、`ValidationRule.plausibility` | `kernel/types.ts` | 給人看的名稱、寫正文之前判定的行動、萃取送來時的記錄方式、合理性檢查、不列給 AI | 0007 |
| `arrive`（`core.space`）、`advance_time`（`core.time`） | `modules/core/space/index.ts`、`time.ts` | 萃取專用的時空同步：照正文到達（找不到就新建地點）、推進到正文結束的時刻（不設上限、不倒退） | 0007 |
| 敘事生成的地點 | `state.modules['core.space'].places`；查詢 `core.space.find`、`core.space.places` | L3 schema、別名與合併見 §10 | 0007、0009 |
| `locationName(s, id)`、`locationOf(s, id)` | `pipeline/session.ts` | 地點的名稱與定義（世界包的與敘事生成的）。介面與管線一律用它，不直接查 `world.locations`；撤銷「來到……」時紀要的地點跟著改（`record_revised` 的 `location`） | 0007 |
| 萃取的三段 `ExtractionSegment`（`sceneSegment`、`peopleSegment`、`eventsSegment`） | `pipeline/extract.ts` | 各有提示片段與解析；`extract(s, { brief, body, input }, signal, mode)`，`mode` 預設照 `AiConfig.extractionSplit`（combined / split / groups；分組見 §42）；`ExtractionHint.segment` 指定模組的萃取提示放哪一段 | 0007 |
| `Command.ask` | `core/types.ts` | 意圖解析判斷玩家的話有歧義：重大決定先問 | 0008 |
| `decision_unrecorded` | `kernel/kernel.ts` | 只留給舊存檔：ADR 0068 之前，正文替主角做的重大決定不記錄，標在變化面板（`kind: 'decision'`）。現在照記，見 §41 | 0008、0068 |
| `ConfirmationDraft.card` | `kernel/types.ts`、`kernel.ts` | 正文寫到對方已經答應、只差主角點頭：萃取送的指令只記下談到哪裡，在 `resolve` 裡 `dispatch` 要問的那個指令，它的草稿標 `card` 就出確認卡。正文寫主角已經答應的不走這裡：萃取的指令自己帶 `confirm`，照記並通知（§41）；tick、導演引起的照舊拒絕；做過標題相同的決定時不再問 | 0063、0068 |
| `ConfirmationWords`（`confirmLabel`、`declineLabel`、`unanswered`） | `core/types.ts`、`kernel/{types,kernel}.ts` | 確認卡上可以換的字：兩個按鈕、一句「不回答會怎樣」。都可省略，介面有預設的說法。草稿寫了，kernel 照抄進請求；只換字，不改規則。改了按鈕的字，`consequences` 就不要再寫「按確認」 | 0063 |
| `Kernel.expirePending`、`confirmation_expired` | `kernel/kernel.ts`、`pipeline/turn.ts` | 確認請求只活一輪；作廢不是拒絕（不呼叫 `declined`、沒有摘要） | 0008 |
| `answer` 的來源 `['ui', 'intent']` | `kernel/kernel.ts`、`pipeline/intent.ts` | 意圖解析看得到這一輪的請求，玩家打字回答等於按卡片 | 0008 |

介面的工單：`dev/work/M1-confirm-simplify-ui.md`（拿掉「稍後」、確認卡只活一輪、變化面板的新文字與 `decision`）。

## 9. 還沒有的掛點

| 掛點 | 用途 | 設計書 |
|---|---|---|
| 手機 App（11 章） | 已有：面板＋`badge`、分頁 `layout: 'apps'`（M6，§29）；裝置 `layout: 'device'`、整頁放進裝置、App 的畫面、通知（M9p，§33） | 11 |

已經做好的：L3 實體的建立與辨識（§10，M1-entities）；事件訂閱與後續指令、地點動作、場景模式（§11，M1-subscribe / actions / scene）；記憶掛點（§16，M2-retrieval）；世界包的模組資料、貢獻點、面板（§24，M3-core；01 §6 的 uiPanels）；最短路徑、地點的層級與標籤、同行的人、安靜的一輪、地圖（§26，M4-core）；安靜的地點動作、穩定雜湊（§27，M5-core）；遠端場景、玩家的話在參數裡、場景的輸入、面板角標與 App 版面、最近正文的場景標記（§29，M6-core）；玩家直接改資料、移除人物、停用內建人物（§30，M7-core）。店家、組織、職業由各自的模組登記實體種類。

## 10. L3 實體的建立與辨識（M1-entities）

人物與地點是 L3 實體（01 §3.3）：有 id、名字、別名；萃取對名單上的實體回報 id，新的才回報名字（ADR 0009）。玩家要去世界裡沒有的地方，由意圖解析在寫正文之前判斷合不合理，合理的照玩家的描述建立（ADR 0011）。

| 東西 | 檔案 | 說明 | ADR |
|---|---|---|---|
| `EntityKind`、`EntityField`、`EntityRef`、`EntityDraft`、`GameModule.entities` | `kernel/types.ts` | 一種實體的結構：名字長度、欄位 schema（`text` / `number` / `enum` / `ref` / `list` / `age`）、`sameName`（`merge`：同名就是同一個；`allow`：以 id 區分）、萃取名單放哪一段（`segment`）、`list(ctx)`。一種實體只能有一個擁有者 | 0009 |
| `ModuleContext.entities`（`EntityRegistry`） | `kernel/entities.ts` | `find(kind, ref)`：id 優先，再比名字與別名（正規化後；同名的全部回傳，`rank` 大的在前）；`check(kind, raw)`：新建前的結構檢查（名字、別名、欄位；年齡交給 `checkAge`，缺少或未滿 18 一律拒絕）；`newAliases(kind, id, aliases)`；`mentionedIn(kind, text)`：名字或別名出現在文字裡的實體 | 0009 |
| `nameKey`、`sameName`、`foldText`、`cleanName`、`spellingIn`、`mentions` | `world/names.ts`（kernel 公開入口也有） | 名字的正規化：全形、大小寫、空白與間隔號、簡繁往簡體摺（opencc-js 的 `t2cn`，engine 自己的相依套件）。比對鍵只用來比對；顯示的名字照正文的寫法（`spellingIn`） | 0009 |
| 人物（`npcKind`，`core.people`） | `modules/core/people/index.ts` | `create_npc`（L3，萃取記帳時送出，`unlisted`）；`npc_alias_added`、`pc_alias_added`（可撤銷）；`NpcState.aliases`、`Protagonist.aliases`；查詢 `core.people.find` / `label` / `isProtagonist`。敘事生成的人物 id 由名字決定（`npc_<名字的雜湊>`，同名加 `_2`；§30） | 0009、0046 |
| 地點（`locationKind`，`core.space`） | `modules/core/space/index.ts` | `create_location`（L3，只列給意圖解析；萃取照正文記錄地點用 `arrive`）；`location_alias_added`（可撤銷；別名存在 `SpaceState.aliases`）；新地點的 `aliases`、`parentId`、`links`（`minutes` 與建立時所在的地點相連，兩個方向都算） | 0009、0011 |
| 萃取的已知名單 | `pipeline/extract.ts` 的 `knownList`、`KNOWN_MAX` | 每一段列出登記在那一段的實體（`- id：名字（分辨用的描述），又叫……`），正文提到的優先、最多 40 個；人物名單第一行是主角（`pc`）。角色一段的新寫法：`{"id"}`、`{"new": true, "name", "age", "description"}`、`aliases`；舊的 `newNpcs` 照樣讀 | 0009 |
| 人物的記帳 | `pipeline/bookkeep.ts` 的 `recordPeople` | 名單上的 id → 主角（名字或稱呼）→ 新的人 → 名字或別名（同名的有好幾位時取最近出現的並警告）→ 都對不上的照正文建檔（`create_npc`，不合格的在變化面板標「沒有記錄」）。正文用了名單上沒有的稱呼就記成別名。`Bookkeeping.warnings` | 0009 |
| `personName(s, id)`、`personAliases(s, id)`、`locationOf(s, id).aliases` | `pipeline/session.ts` | 給介面：人物的名稱（同名的加上描述分辨）、其他稱呼；地點的別名（世界包的加上正文用過的） | 0009 |

介面的工單：`dev/work/M1-entities-ui.md`（人物對話框的別名與同名分辨、地點的別名、變化面板的「又叫」）。

## 11. 事件訂閱、地點動作、場景模式（M1-subscribe、M1-actions、M1-scene）

模組之間的協作：查詢（讀）、訂閱（聽）、後續指令（叫）。介面的按鈕由模組登記、引擎算好能不能按。一段時間內換一套玩法（約會、親密、直播）是場景模式，由模組登記，kernel 管進出與限制。

| 東西 | 檔案 | 說明 | ADR |
|---|---|---|---|
| `EventSubscription`、`GameModule.subscribe` | `kernel/types.ts` | `{ id, events, run(ctx, e, out) }`：聽別的模組的事件 | 0012 |
| `ModuleContext.dispatch(type, params)` | `kernel/kernel.ts` | 後續指令：排進佇列，這一步判定完之後走同一條匯流排；來源 `system`、`parentCommandId`、`by`（送出的模組） | 0012 |
| `Kernel.judge(ctx, out, fn)`、`SUBSCRIPTION_DEPTH_MAX`、`subscription_halted` | `kernel/kernel.ts` | 判定的一步；最外層結束時依序執行訂閱與後續指令（廣度優先，一代一代），超過 4 代停下並記隱藏事件。重播（`apply`）不執行 | 0012 |
| 階段（judge / record / read） | `kernel/kernel.ts` | 擲骰只在判定；萃取記錄擲骰丟 RollError；只讀的地方（查詢、狀態欄、prompt、按鈕清單）擲骰、送後續指令、進出模式丟 KernelError | 0005、0012 |
| `CalendarEntry.owner`、`ref` | `modules/core/calendar.ts` | 後續指令排入的項目記下排入的模組與它自己的鍵；`calendar_reminded`、`calendar_entry_ended` 帶著它們 | 0006、0012 |
| `ActionDef`、`ActionView`、`GameModule.actions`、`LocationDef.actions` | `kernel/types.ts`、`world/types.ts` | 按鈕：要送的 L1 指令、顯示條件（`at`、`when`）、灰掉的理由（`blocked` 或引擎試算指令的驗證） | 0013 |
| `Kernel.actions(ctx)`、`availableActions(s)`、`runAction(s, id)` | `kernel/kernel.ts`、`pipeline/actions.ts` | 清單（依 order，過濾地點、條件、場景模式）；按下去是一整輪但不做意圖解析（`TurnOptions.intent: false`），按鈕上的字是玩家的行動。灰掉的理由由和真的送出相同的驗證（`Kernel.check`）試算；按下灰掉的按鈕時的錯誤是 `Kernel.rejectionText`，和真的送出時被拒絕的那一行相同 | 0013 |
| `SceneModeDef`、`GameModule.scenes`、`CommandHandler.scenes` | `kernel/types.ts` | 模式：標籤、誰能開始（`enter`）、允許的指令、prompt 片段、篇幅、每一輪的 `turn`；只在模式中能用的指令 | 0014 |
| `ModuleContext.scene`（`SceneControl`）、`SceneError` | `kernel/kernel.ts` | `current`、`def`、`blocked`、`enter`、`exit`；依來源把關（萃取一律不行；要玩家開口的只有 ui / intent） | 0014 |
| `GameState.scene`（`ActiveScene`）、`scene_started`、`scene_ended`、`end_scene`、狀態欄 `scene` | `core/state.ts`、`kernel/kernel.ts` 內建模組 | 目前的模式只經由事件改變；`end_scene` 指令與「結束〈模式〉」按鈕常駐 | 0014 |
| `brief.sceneMode`、`sceneLabel`、`sceneOf`、正文的「篇幅」一段 | `pipeline/turn.ts`、`pipeline/session.ts`、`pipeline/context.ts`、`pipeline/resolve.ts` | 判定摘要寫模式的名稱（意圖解析在狀態段落）；模式的參與者算在場；模式中的每一輪在指令之後跑模式的 `turn`；模式的篇幅寫在正文 user 的「篇幅」一段，正文的 system 不變（ADR 0018） | 0014、0018 |
| `scheduleFixture`、`sceneFixture`、`ALL_FIXTURE_MODULES` | `testing/fixtures.ts` | 範例模組：合約 → 排班 → 行事曆 → 有沒有到；約會（要玩家開口）與偶遇（引擎開始）。`FIXTURE_MODULES` 不變（介面 e2e 的行數） | — |

介面的工單：`dev/work/M1-actions-ui.md`（地點動作的按鈕列）、`dev/work/M1-scene-ui.md`（場景模式的標示、結束按鈕、狀態欄）。

## 12. M1 審查修正批（ADR 0016、0017）

| 東西 | 檔案 | 說明 | ADR |
|---|---|---|---|
| `savepoint(state)`、`Kernel.savepoint` | `kernel/savepoint.ts`、`kernel/kernel.ts` | 每個指令 `resolve` 之前的還原點：記下狀態裡每個容器的淺複本（事件、紀要、正文只記元素參照），出錯時把內容放回原本的容器（物件參照不變）；連同 `out` 的長度、佇列、擲骰與後續指令的計數。`SceneError`（任何階段）與萃取的 `RollError` 時還原，再記 `command_rejected` | 0016 |
| `Kernel.check` | `kernel/kernel.ts` | 指令的驗證（結構 → 合理性 → 驗證規則；夾值、重大決定、拒絕）。真的送出與按鈕試算共用 | 0007、0013 |
| `Kernel.rejectionText(type, reason)` | `kernel/kernel.ts` | 被拒絕的一行「指令的名稱：理由」；`runAction` 對灰掉的按鈕丟出的錯誤也是它 | 0013 |
| `KernelServices`、`GameModule.services` | `kernel/types.ts` | kernel 與管線要用、由模組提供的能力：`locationDef`（`core.space`）、`personLabel`（`core.people`）。一項最多一個提供者 | 0017 |
| `Kernel.locationOf(ctx, id)`、`Kernel.personLabel(ctx, id)` | `kernel/kernel.ts` | 地點動作的 `at: listed`、場景模式的參與者、管線的 `locationOf` / `personName` 都經過它們；沒有提供者時用世界包的資料與 id；主角由 kernel 自己處理 | 0017 |
| 字串依賴的分層檢查 | `tests/layers.test.ts` | 從所有已知模組收集 id 與實體種類，掃框架程式碼的字串常值（INV-30） | 0017 |
| INV-9 的掃描範圍 | `tests/age-words.test.ts` | 管線實際送給 AI 的每一個請求（確認請求、場景模式、被拒絕的指令、萃取合成與拆開）都不出現反面年齡字眼；`checkAge` 的理由改成正面寫法 | — |

## 13. M1 收尾修正批（ADR 0018）

| 東西 | 檔案 | 說明 | ADR |
|---|---|---|---|
| `GAME_TIME_MAX` | `core/types.ts` | 遊戲時間的結構上限（2^50 分鐘）：`advance_time` 與行事曆的開始時間超過就拒絕。不是故事上的上限 | 0018 |
| `echo`、`clipText`、`ECHO_MAX`、`REASON_MAX` | `core/text.ts`（kernel 公開入口也有） | 拒絕理由回顯 AI 原文時用 `echo` 截短（20 字）；kernel 把整行截到 160 字 | 0018 |
| `CommandHandler.sync` | `kernel/types.ts` | 萃取照正文同步時空的指令（`arrive`、`advance_time`）：場景模式的指令清單不限制它 | 0014、0018 |
| `freezePayload` | `kernel/kernel.ts` | 讀檔時凍結讀進來的事件；`checkpoint` 共用事件物件，還原後照樣凍結 | 0018 |
| `looksLikeId` | `world/names.ts`（kernel 公開入口也有） | 寫法像 id（ASCII、有底線）：名單上沒有時不當成地點的名稱（時空一段只警告；`arrive` 指令拒絕） | 0018 |
| `parseClock`、`findDay` | `world/calendar.ts` | 時刻依序找「HH:MM」、「N點」、只有一個數字；非閏年的 2/29 取最近的閏年（最多 8 年） | 0006、0018 |
| `NarrativeBrief.start`、`carried` | `core/types.ts`、`pipeline/context.ts` | 判定摘要寫「這一輪從 A 到 B」；上一輪萃取之後的判定寫在「上一段正文之後，遊戲判定」 | 0018 |
| `Bookkeeping.carry`、`record_written.carry` | `pipeline/bookkeep.ts`、`pipeline/turn.ts` | 記帳把萃取之後 tick 與訂閱寫的事實、記帳時產生的鉤子存進紀要事件，下一輪讀出來（只帶一輪；重生成、重新判定、存讀檔一致，INV-31） | 0012、0018 |
| `EXTRACTION_JUMP_WARN` | `pipeline/bookkeep.ts` | 萃取一次推進一整天以上：這一輪多一條警告（可以重生成）；不設上限 | 0007、0018 |
| `renderBrief(s, brief, { decisionNote })` | `pipeline/context.ts` | 萃取的判定摘要不帶 `MAJOR_DECISION_NOTE` | 0018 |
| 萃取欄位的型別警告 | `pipeline/extract.ts` | 欄位不是清單、不是文字、清單裡有格式不對的項目時各一條警告；沒寫或 null 不警告 | 0018 |
| 寫在 `commands` 外面的指令（`liftStray`） | `pipeline/extract.ts` | 最外層的欄位名是萃取能用的指令（`record_x`），或「照正文記下」類的指令去掉 `record_`／`note_`、寫成複數（`xs`）時，併進 `commands`；沒有參數的指令寫成 `"x": true` 或 `{}` 也算，`false` 是沒有；其他不認得的欄位一條警告，空的不警告。拆成三個請求時只有「事件與狀態」收指令 | 0018；M8-WB-10、AI-71 |
| 口語數字（`markSpokenNumbers`、`unmarkSpokenNumbers`） | `core/spoken-numbers.ts`，模組從 kernel 拿 | 省略尾位的數字旁邊標出阿拉伯數字（「一千四百五（1450）」；AI-93）。只標確定的寫法：有「零」、寫完整的、約數、第幾個、後面接量詞的都不標。只改送給 AI 的那份：萃取的「本輪正文」（`extractionPrompt`）、意圖解析的「玩家輸入」與最近正文（`intentPrompt`；`BuildOptions.recentText`），還有手機往來（片段 `phone.told.intent`）。存檔、畫面、正文、掃描文字都用原文；萃取的「玩家這一輪的輸入」也是原文，因為有的指令要把玩家的原話抄回來比對。意圖解析的回應先拿掉照抄的標註再解析，所以訊息內容、名稱、回想線索不會多出括號；玩家自己打的括號留著 | — |
| 記過的帳（片段 `economy.booked`） | `modules/common/economy/index.ts` 的 `bookedLines` | 只送萃取，排在「經濟」後面：前 `BOOKED_TURNS`（3）輪、最多 `BOOKED_MAX`（20）筆仍在帳本裡的收支。照事件的 `turn` 挑，不含這一輪，所以再記一次看到的和第一次相同。用一般的 prompt 片段，沒有新的掛點 | — |
| 「同一件事只記一處」（`ONE_PLACE`）、`ExtractionSegment.spec(s, together)` | `pipeline/extract.ts` | 三段合成一個請求時（`together`）加在 facts 的說明後面；拆成三個請求時不加，因為那一句提到兩段的欄位 | 0007 |
| 卡上回答過的行動 | `pipeline/intent.ts` | 這一輪在確認卡上回答過的請求，意圖解析又送同一種指令時略過 | 0008、0018 |

介面的工單：`dev/work/M1-fixes-ui.md`（兩個 e2e 測試的期望文字）。

## 14. M1 裁決批（ADR 0019、0020）

原則：AI 輸出（意圖解析、萃取）的故事性限制寫在提示詞，程式只做結構檢查（§4 第 3 點、ADR 0019）。

| 東西 | 檔案 | 說明 | ADR |
|---|---|---|---|
| `narrationLength` 1500–2000、`PROMPTSET_VERSION` 2 | `prompts/defaults.ts`、`prompts/types.ts`、`prompts/promptset.ts` | 預設正文篇幅回到設計書（P-4）；讀到第 1 版、篇幅還是舊預設 600–1500 的換成新預設，玩家改過的不動。場景模式的篇幅不變 | 0019 |
| 主角的稱呼 | `pipeline/bookkeep.ts` 的 `recordPeople`、`pipeline/extract.ts` 的角色一段 | 名單上任何人（含世界包還沒登場的角色）的名字或稱呼不記成主角的稱呼，警告（BND-9）；角色一段補一句正面說明。隨口叫的、別人名牌上的名字、叫錯的不記，只寫在提示詞，程式不擋（AI-77） | 0019 |
| 事實的提示 | `pipeline/extract.ts` 的事件與狀態一段 | 只記之後的劇情或判定用得到的事，瑣碎的感官細節留在正文；不限條數 | 0019 |
| `DayPartDef`、`WorldPack.dayParts`、`World.dayParts` | `world/types.ts`、`world/pack.ts` | 一天裡的時段；base 包可以自己定，寫錯時列出問題、用預設 | 0020 |
| `DEFAULT_DAY_PARTS`、`dayPartIndex`、`dayPartOf`、`dayPartProblems` | `world/calendar.ts`（kernel 公開入口也有前三個） | 預設是 04 章 §5 的五個時段；編號只比大小，相同就是同一個時段（跨午夜的時段前後兩天算同一個） | 0020 |
| `presentNpcIds` | `pipeline/context.ts` | 場景參與者 ∪ 上一筆紀要在這裡的 present ∪ 這個時段平常在這裡的人（作息或常駐地點，`world/schedule.ts` 的 `usualPlace`；世界包的、正文建檔的、玩家改過的都用 `routineOf` 讀；ADR 0077、0078。同一個時段以萃取最後一次記錄她的紀要為準，下一個時段回到常駐地點）。判定摘要、正文與意圖解析的在場人物、記憶檢索、介面狀態欄共用（WB-3） | 0020 |

不設限制（使用者裁決）：新人物的年齡上限、一輪的等待合計、萃取的條數、8 位數的 day（ADR 0019 第 5 點、INV-33）。

介面的工單：`dev/work/M1-rulings-ui.md`（白箱 WB-3 拿掉 `test.fail`、白箱腳本的期望在場改成新規則）。

## 15. 故事性限制移到提示詞（ADR 0021）

使用者裁決（2026-12-16）：程式裡的故事性限制全部移到提示詞；文字截斷保留當安全網、放寬；每輪 5 分鐘的環境時間保留。

| 東西 | 檔案 | 說明 | ADR |
|---|---|---|---|
| `isGameTime(t)` | `core/types.ts`（kernel 公開入口也有） | 遊戲能記錄的時間：安全整數、絕對值不超過 `GAME_TIME_MAX`。推進時間、移動、行程的開始與結束都用它擋溢位 | 0018、0021 |
| `WAIT_MINUTES_HINT` | `modules/core/time.ts` | `wait` 的參數說明（玩家說了多久就照記，沒說時估計，一般 12 小時以內；和 `until` 擇一，§25）。`WAIT_MAX` 與 `wait` 的 `plausibility` 拿掉；`validate` 只擋看不懂、不是正的、推進後溢位 | 0021 |
| `PLACE_MINUTES_HINT` | `modules/core/space/index.ts` | `create_location` 的路程說明（一般 1–240）。欄位只夾值域（至少 1、不超過 `GAME_TIME_MAX`）；`move` 推進後溢位就拒絕。`PLACE_MINUTES_MAX` 拿掉 | 0021 |
| `ENTRY_MINUTES_HINT`、`REMIND_MINUTES_HINT` | `modules/core/calendar.ts` | 行程長度（一般 5 分鐘到 7 天）與提前提醒（一般不超過一天）的說明。程式：長度至少 1 分鐘、提醒不是負的、結束溢位就拒絕。`MIN_ENTRY_MINUTES`、`MAX_ENTRY_MINUTES`、`MAX_REMIND_MINUTES` 拿掉 | 0006、0021 |
| `modify_energy`（`energyFixture`） | `testing/fixtures.ts` | 新模組的範本：只夾值域 0–100，一次變多少寫在參數說明 | 0021 |
| `ALIAS_MIN`（保留）、`ALIAS_MAX`（拿掉） | `kernel/entities.ts` | 單字的別名不記是辨識的正確性（結構）；別名的個數不設上限 | 0009、0021 |
| `EntityField.list.max` | `kernel/types.ts` | 改成選填（項數是故事上的判斷，通常不寫） | 0021 |
| `EXTRACT_TEXT_MAX`（200） | `pipeline/extract.ts` | 事實、人物筆記、一句話摘要、重大決定的安全網（原本 40／40／60／60）；E3 與各段的格式說明要求簡短 | 0021 |
| `NPC_NAME_MAX` 40、`NPC_DESC_MAX` 600、`PLACE_NAME_MAX` 60、`PLACE_DESC_MAX` 400、`TITLE_MAX` 100 | `modules/core/people/data.ts`、`space.ts`、`calendar.ts` | 名字與描述、行程標題的安全網（原本 20、120、30、80、40）；截斷以字元計 | 0021 |
| `AMBIENT_MINUTES`（保留） | `pipeline/resolve.ts` | 這一輪的行動沒有推進時間時補 5 分鐘（規則引擎的時間規則） | 0021 |
| 意圖解析的規則 I7「對照已知的事」 | `prompts/defaults.ts` | 01 §3.4 的「金錢變動超出合理範圍」「意圖與已確定的事實矛盾」改由提示詞判斷，程式不擋（不鎖定）。I6 是回想線索（§16） | 0021 |

不動的（給人看、給 AI 看的篇幅）：`RECORD_MAX`、`ECHO_MAX`、`REASON_MAX`、`KNOWN_MAX`、`HINT_MAX`、`STATE_FACTS`（M2 搬到 `modules/core/facts.ts`）、狀態欄與 prompt 片段的筆數。

## 16. 記憶與檢索（M2-retrieval，ADR 0010、0022）

一輪的正文 prompt（user，ADR 0025 決定 8）：最近正文＋**記憶**（檢索出來的段，依預算裝填）＋狀態區（保護類）＋這一輪的輸入。記憶的流程：

```
memoryQuery（掃描文字＝玩家輸入＋最近 scanDepth 輪正文＋目前地點＋判定結果；在場、被提到的人物，目前地點，
             回想線索 focus；模組的 query 補線索，補完再找一次被提到的人）
  → collectMemory（模組的 collect → 被關鍵字觸發的世界知識 → 沒有線索指到的 onlyWhenCued 拿掉
                   → 所有模組的 filter → 同一個 id 只留第一個）
  → rankMemory（打分、排序；純函式）→ 分數下限（aboveFloor：釘選的一律過，其餘 ≥ RECALL_MIN_SCORE）
  → packContext（最新一段正文 → 釘選的記憶（只受硬上限）→ 其餘 recent → memory → recent 回流；covers / coveredBy 去重。
    正文從 ADR 0034 起改用窗：只帶最後一章的最後 3 輪（重疊）起的輪次、不回流，見 §23）
  → RecallTrace（每個候選的分數、理由、結果，給介面的「檢視」）
```

| 東西 | 檔案 | 說明 |
|---|---|---|
| `MemoryItem`、`RecallQuery`、`MemoryHook`、`GameModule.memory`、`EventDef.importance` | `kernel/types.ts` | 記憶段、這一輪的查詢、模組的記憶掛點（§4 第 16 點）。`RecallQuery.names`：id → 名稱，入選理由與檢索紀錄寫名稱 |
| `Kernel.memoryHooks(task?)`、`eventImportance(type)`、`readOnly(fn)` | `kernel/kernel.ts` | 掛點依載入順序；`query` / `collect` 照 `tasks`（省略時只有 narration），`filter` 不分任務；掛點在只讀的範圍裡呼叫 |
| `RECALL_WEIGHTS`（0.35 / 0.25 / 0.2 / 0.2）、`RECENCY_HALF_LIFE`（7 個遊戲日）、`ENTITY_SCORES`（在場 1、被提到 0.6、同一個地點 0.4）、`DEFAULT_IMPORTANCE`（2）、`RECALL_MIN_SCORE`（0.35）、`CUE_HIT`（0.5）、`KNOWLEDGE_KEY_HIT`（0.5） | `pipeline/memory.ts` | 暫定值，集中在這裡，白箱後調整（§20） |
| `tokenize`、`rankMemory`、`memoryQuery`、`collectMemory`、`recallMemory`、`memoryUnit`、`recallTrace` | `pipeline/memory.ts` | 相關度：關鍵詞以 IDF 加權（候選集合內算），取「這一段有多少在講現在的場景」與「回想線索有多少在這一段找得到」（逐個線索算、取最大，§21）的大者；`minRelevance` 是下限；`RankOptions.relevance` 可以換掉（之後的向量）。釘選的排最前面（理由「一律帶入」，為什麼釘選由掛點寫在 reasons）。只讀狀態、不擲骰、不讀系統時間，一輪之外也能單獨呼叫（之後的工具呼叫） |
| 核心模組的記憶掛點 | `modules/core/turn.ts`（`records`，`recordMemory`：在場與遠端進 `entities`、只被提到的進 `mentions`；被章節涵蓋的標 `onlyWhenCued`）、`facts.ts`（`facts`，`STATE_FACTS`）、`people/index.ts`（`people`，`personProfile`；人物事實見 §18）、`calendar.ts`（`schedule`，只有 query） | 紀要（`coveredBy: turn:n`、蓋掉它文字裡寫到的事實）；狀態區以外的舊事實（`coveredBy: fact:文字`）；被提到、不在場的人物檔案（含還沒登場的世界角色；和狀態區「在場人物」同一個寫法）；24 小時內或進行中的行程標題加進回想線索 |
| `PackUnit.covers` / `coveredBy` / `kind` / `score`、`PackResult.covered` | `prompts/packer.ts` | 一段載入後把 `covers` 加進「已蓋掉的鍵」；`coveredBy` 任一個已蓋掉 → 跳過、不佔預算、記進 `covered`（id 或文字重複而跳過的也記）。最近正文蓋掉 `turn:n`（`recentUnits`） |
| `ScoreParts`、`RecallTrace`、`ComposedPrompt.recall` | `prompts/compose.ts` | 檢索紀錄：依排序列出全部候選（被過濾的排最後），狀態 included / covered / low（分數不到下限）/ budget / filtered；不進事件與存檔。介面讀 `TurnResult.prompts.narration.recall`（`dev/work/M2-recall-ui.md`） |
| `TurnRecord.importance`、萃取的 `importance` | `core/types.ts`、`pipeline/extract.ts`、`pipeline/bookkeep.ts` | 萃取初判（整數、夾在 1–5，不是數字時省略並警告），沒有給時 2；再取這一輪事件的 `EventDef.importance` 的最大值 |
| 回想線索：規則 I6、`recall`、`parseRecall`、`RECALL_TEXT_MAX`（100） | `prompts/defaults.ts`、`pipeline/intent.ts`、`pipeline/turn.ts` | 意圖解析順便列出這一輪需要回想的事（I6 寫「一件事一條、最多 5 個，只寫關鍵詞，通常 2–8 字、最長 20 字，不必加人名」，§22；程式只留長度安全網、不限個數，ADR 0019、0021、0033）。寫進 `intent_parsed` 與 `NarrativeBrief.recall`（不寫進判定摘要的文字）；正文的檢索用它當 `focus`，重生成沿用。`PROMPTSET_VERSION` 3：輸出格式還是舊預設的換成有 recall 的新預設 |
| `INTENT_RECENT`（2）、`BuildOptions.recentMax` / `focus` | `pipeline/intent.ts`、`pipeline/context.ts` | 意圖解析只帶最近 2 輪正文（P-9）；意圖解析的 prompt 仍不帶記憶 |

- 去重（INV-35）：最近正文已經載入的輪次，紀要不載入；紀要載入後，它文字裡寫到的舊事實不再載入；同一個 id 或同一段文字只載入一次；被章節涵蓋的紀要只在回想線索明確指到時才是候選（§20）。已知的小例外：recent 回流（最後一次裝填）載入的較早正文，它的紀要可能已經在記憶裡。接受。
- 判定的事實不重複（P-10 d）：進入場景模式時，同一個指令（含它引起的訂閱與後續指令）寫的事實已經有提到這個模式的一句（例：模組寫的「和某人開始約會」），`scene_started` 的摘要就不再寫進事實（本輪變化照樣有）；別的指令剛好寫到模式名稱不算（S-6）；結束的那一句帶理由，照樣寫（`pipeline/resolve.ts`）。
- 確定性（INV-34）：同一個狀態、同樣的查詢，載入同樣的記憶段與順序；不呼叫任何外部服務。
- 之後的擴充不擋：向量（`RankOptions.relevance`）、工具呼叫（`recallMemory(s, 'narration', { text: '', focus: [query] })`）、過濾（`filter`，現在沒有模組用，ADR 0047）、章節摘要與實體記憶（`M2-chapter`、`M2-entity` 用同一組掛點）。

## 17. 章節摘要與世界知識的片段（M2-chapter、M2-knowledge，ADR 0010、0023）

### 章節摘要

紀要累積到一定量時，由 AI（`summarization` 任務）壓縮成一章，存在核心模組 `core.memory`（02 §2.3）。

```
一輪：… → record_written → memoryDue？（chapterDue：最新一輪以外、沒壓縮的紀要 ≥ 15 輪，或 ≥ 3 輪且跨過 7 天）
  → chapterPrompt（上一章的摘要 + 要壓縮的回合紀要 + 要寫的）→ AI → parseChapter（結構檢查 + 安全網）
  → chapter_summarized { chapter }（AI 的輸出在 payload；重播不呼叫 AI）
```

| 東西 | 檔案 | 說明 |
|---|---|---|
| `ChapterSummary`（`id`、`fromTurn` / `toTurn`、`fromTime` / `toTime`、`text`、`keyFacts`、`characters`） | `core/types.ts`（`kernel/index.ts` 匯出） | `characters`：這幾輪人物標籤裡的人（present / remote / mentioned），檢索時當 `entities` |
| `memoryModule`（`core.memory`）、`chaptersOf`、`chapterDue`、`chapterText` | `modules/core/memory.ts` | 狀態 `{ chapters }`；事件 `chapter_summarized`；查詢 `chapters`、`chapterOf(turn)`；記憶掛點 `chapters`（`ch:<id>`，kind `chapter`，`covers: chapter:<id>`，最近 `PINNED_CHAPTERS`（3）章釘選）。`chapterDue` 不壓縮最新一輪（`state.turn`，還能撤銷；M-2）。`chapterText`：`〈第 a–b 輪的摘要（日子）〉` + 摘要 + 重要事實 |
| `CHAPTER_TURNS`（15）、`CHAPTER_MIN_TURNS`（3）、`CHAPTER_SPAN`（7 天）、`CHAPTER_MAX_RECORDS`（45） | `modules/core/memory.ts` | 什麼時候壓縮；一章最多壓縮幾筆紀要（送給 AI 看的篇幅，累積太多時較早的先壓縮） |
| `CHAPTER_TEXT_MAX`（3000）、`KEY_FACT_TEXT_MAX`（200） | `modules/core/memory.ts` | 安全網（ADR 0021 的寫法）。篇幅與條數的要求（300–500 字、最多 8 條、每條 40 字內）寫在提示詞的「要寫的」（`CHAPTER_SPEC`），程式不限條數 |
| 被章節涵蓋的紀要 | `modules/core/turn.ts` | 紀要的記憶段：被章節涵蓋（`core.memory.chapterOf` 查得到）的標 `onlyWhenCued`，不分重要度（INV-35；`CHAPTER_KEEPS_IMPORTANCE` 已拿掉，§20） |
| `summarization` 任務（規則 S1–S3）、`ROUTE_FALLBACK` | `prompts/defaults.ts`、`prompts/types.ts`、`ai/router.ts` | 預設路由 4000 token、思考 low；舊的 AI 設定沒有 `summarization` 的路由時沿用 `extraction` 的（`ROUTE_FALLBACK`）。舊的提示詞組沒有這個任務時由 `loadPromptSet` 補上預設 |
| `chapterPrompt`、`parseChapter`、`CHAPTER_SPEC`、`CHAPTER_PREV_NOTE` | `pipeline/maintain.ts` | prompt 不帶狀態區、記憶與最近正文（`BuildOptions.withState: false`）；每筆紀要一行：`第 N 輪〔時間｜地點｜人物〕一句話摘要；事實` |

- 存檔：`createSession` 對開局狀態（`timeline.root.state`）也跑 `ensureState`，舊存檔沒有 `core.memory` 時重播照樣能用。
- 分支：章節是事件，隨分支走；重生成、重新判定的新分支在到期的那一輪重新壓縮（INV-36）。
- 人物筆記的整理（`M2-entity`）與已知事實的整理（M2 收尾批 B）用同一個 `summarization` 任務與 `maintainMemory`（§18、§19）：各一個請求、並行送出，事件依固定順序寫入，各自失敗只有警告並依退避再送（ADR 0026）。之後的其他整理工作也加在這裡。

### 世界知識的片段

世界書會被觸發的條目（enabled、不是常駐）在第一次用到時切成片段（`world/knowledge.ts`，衍生資料，不進存檔）。條目被關鍵字觸發時，只把相關的片段送進記憶（02 §2.5、附錄 B §4）。

| 東西 | 檔案 | 說明 |
|---|---|---|
| `KnowledgeChunk`（`body`：不含〈名稱〉與補上的標題）、`chunkLore`、`knowledgeChunks`、`entryChunks`、`CHUNK_MAX`（800）、`CHUNK_MIN`（200） | `world/knowledge.ts` | 切法只看格式：標題行（去掉開頭空白後以 `#` 開頭）分小節，相鄰的標題行是同一組；超過上限的小節依區塊切成長短接近的幾段（清單項目連同縮排更深的行是一個區塊；沒有清單時一行一個；區塊或單一行超過的再切），接續段只補第一行標題；太短的往後合併（P-11）。`directive` 不切。片段以 `World` 物件快取（`WeakMap`），`lore` 陣列換了就重算 |
| `LoreEntry.audience`（`narrator` / `all`） | `world/types.ts`、`world/pack.ts` | narrator＝敘事模型知道、主角不知道；消毒只接受這兩個值；narrator 的片段只送給 `narration` |
| `knowledgeItems`、`KNOWLEDGE_PER_ENTRY`（3）、`keywordScores`、`NARRATOR_ONLY_NOTE`（在 `world/lore.ts`） | `pipeline/memory.ts` | 觸發照舊用 `selectLore`（掃描文字另外併進回想線索）；每一段依自己的內容算相關度（§20），第 0 段一定在，其餘取相關度最高的 2 段、相關度 0 的不取。記憶段 `kn:<條目>#<段>`、kind `knowledge`、`matchText`＝`body`、理由「被關鍵字觸發：命中的關鍵字」；narrator 的段文字前面加 `NARRATOR_ONLY_NOTE`（INV-37） |
| `MemoryItem.audience`、`loreHits` | `kernel/types.ts`、`world/lore.ts` | 模組的記憶過濾掛點可以把 narrator 改成 all（例：13 章的知識解鎖），或回 null 擋掉 |

- 常駐條目（constant）照舊整條放在系統區，不切；`audience: narrator` 的常駐條目只放進正文的系統區、前面加 `NARRATOR_ONLY_NOTE`（M-1，`world/lore.ts` 的 `appliesTo`）。
- 片段的大小是送給 AI 看的篇幅，不是限制 AI 的輸出（ADR 0019 的原則不適用）。

### 探針 P-10 f、g、i（ADR 0023 §10）

| 東西 | 檔案 | 說明 |
|---|---|---|
| `RuleEntry.segments`、`ComposeInput.segments`、`BuildOptions.segments` | `prompts/types.ts`、`prompts/compose.ts`、`pipeline/context.ts`、`pipeline/extract.ts` | 萃取拆成三個請求時，每個請求只帶和它的段有關的規則（E1 時空＋事件、E2 / E6 角色、E3 角色＋事件、E4 事件、E5 全部）；合成一個請求、玩家自己加的規則一律帶 |
| `SceneControl.commandBlocked(type, source?)` | `kernel/types.ts`、`kernel/kernel.ts` | 這個指令在目前的場景模式下能不能用（和指令判定同一套規則）。`core.space` 的「可前往」「所有地點」在模式不開放移動時不注入 |
| `wait` 的事實 | `modules/core/time.ts` | 「過了 1 天 1 小時（做什麼）」，和萃取推進時間同樣用 `formatDuration` |

## 18. 人物事實（M2-entity，ADR 0010、0024）

萃取的人物筆記變成「人物事實」：有重要度、可以被新的事實取代、太多時請 AI 整理（02 §2.4）。在場人物的檔案（狀態區，保護類）帶重要度最高的 8 條；被提到、不在場的人物的檔案是記憶段。

```
萃取「角色」一段：npcNotes [{ id, note, importance?, replaces? }]（在場人物的檔案帶事實 id：[f12]）
  → 記帳（recordPeople）：同樣文字的有效事實不記；replaces 對不上就不取代、警告
  → npc_noted（f<序號>；replaces 那一條標 supersededBy）
一輪的最後（maintainMemory）：mergeDue（有效事實 > 12 且不全是上一次整理產生的；一輪最多 2 人）
  → mergePrompt（要整理的人物筆記 + NPC_MERGE_SPEC）→ AI → parseMerge（結構檢查 + 安全網）
  → npc_facts_merged（f<序號>_n，mergedFrom；被整理的標 supersededBy）
```

| 東西 | 檔案 | 說明 |
|---|---|---|
| `NpcFact`（`id`、`text`、`turn`、`time?`、`importance`、`supersededBy?`、`mergedFrom?`）、`NpcState.facts`、`lastSeenTime` | `core/state.ts`（`kernel/index.ts` 匯出型別） | `notes` 拿掉。有效的事實＝沒有 `supersededBy` 的 |
| `migrateNpc`、`migrateNpcNotes`、`OLD_NOTE_IMPORTANCE`（3） | `core/state.ts` | 舊格式（`notes`）就地轉成 `fo1`、`fo2`…；`createSession` 與 `npc_created` 的 reducer 用 |
| `npc_noted`、`npc_note_removed`、`npc_seen`、`npc_facts_merged` | `modules/core/people/index.ts` | 筆記（摘要「名字：筆記（取代：舊的）」，可以撤銷；已經被取代或整理掉的不能撤銷）、移除（被它取代的恢復）、最後一次在場的輪次與時間、整理（沒有摘要、不能撤銷）。M2 之前的事件照樣重播 |
| `personProfile(ctx, id, { ids })`、`personHeadline`、`profileFacts`、`overflowFacts`、`activeFacts`、`factImportance` | `modules/core/people/index.ts` | 檔案：「名字（年齡 歲）：描述」＋重要度最高的 `PROFILE_FACTS` 條（依記下的輪次排，同一輪依產生的順序）「- 文字（第 N 天）」；`ids` 時行首 `[f12] `。查詢 `core.people.profile`、`core.people.facts`。沒排進檔案的有效事實（`overflowFacts`）是記憶的候選（§19） |
| `PROFILE_FACTS`（8）、`NPC_FACT_TEXT_MAX`（200）、`DEFAULT_FACT_IMPORTANCE`（3） | `modules/core/people/index.ts` | 打包預算；每條事實的安全網（「40 字內」寫在 E3 與 `NPC_MERGE_SPEC`）；沒寫重要度時 |
| 在場人物 | `pipeline/context.ts` 的 `stateSections` | 用 `personProfile`；萃取（`task === 'extraction'`）帶 id，其他任務不帶 |
| 人物的記憶掛點 `people` | `modules/core/people/index.ts` | 檔案同上；重要度＝有效事實的最高值（沒有時 3）；時間＝`lastSeenTime`（沒有在場過時用最後一次被標進人物標籤的紀要） |
| `NpcNote.importance` / `replaces`、`NPC_NOTES_SPEC` | `pipeline/extract.ts` | 角色一段的寫法與說明（重要度 1–5 的意思、取代哪一條）；解析：重要度夾在 1–5、看不懂時省略並警告；`replaces` 要是文字 |
| `MERGE_AT`（12）、`MERGE_PER_TURN`（2）、`mergeDue`、`mergePrompt`、`parseMerge`、`NPC_MERGE_SPEC` | `pipeline/maintain.ts` | 送整理請求的時機（程式）；整理成幾條（最多 6）、每條多長（40 字內）寫在 `NPC_MERGE_SPEC`（提示詞），程式不截條數，0 條算失敗；重要度看不懂時取被整理的最高值 |
| `maintainMemory` | `pipeline/maintain.ts` | 章節、已知事實與人物各一個請求（一輪最多 `UPKEEP_PER_TURN` 個，§19），`Promise.allSettled` 並行；事件依固定順序寫入（章節、已知事實、主角的部位（§31），再依人物 id）；`MaintainResult.prompts` 依送出順序（也是 `TurnResult.memoryPrompts`） |
| 舊存檔 | `pipeline/session.ts` 的 `createSession` | 沒有時間線：直接轉目前的狀態；有時間線：轉根，目前的狀態從根重播重建（`stateAt`），讀檔後和「從根重播」一樣（INV-3） |

- 數字分三種（ADR 0024 §1）：對 AI 輸出的要求寫在提示詞（40 字內、最多 6 條）；我們決定的時機與打包預算留在程式（12、2、8）；值域與資料的一致是結構（重要度 1–5、同樣的文字不重複、`replaces` 要對得上）。
- 去重（INV-35）：被取代、被整理掉的事實不進檔案（狀態區與記憶段），也就不進檢索。
- 介面的工單：`dev/work/M2-entity-ui.md`（人物對話框改顯示事實、形象圖的性格描述）。

## 19. M2 收尾修正批 B：已知事實的整理、整理記憶的排程與退避（ADR 0026、0027）

通用事實（`GameState.facts`，狀態區的「已知事實」）只增不減時，過期的約定、被推翻的狀態會一直留在 prompt 裡。比照人物筆記，一輪的最後請 AI 整理（裁決 1），萃取不加重。同時把整理記憶的三個工作（章節、已知事實、人物）的排程統一：每輪上限、只整理上一輪以前的內容、失敗退避。

```
一輪：… → record_written → memoryDue？
  章節 chapterDue（core.memory）／已知事實 factsTidyDue／人物 mergeDue，各自不在退避中（upkeepBlocked）
  → 依 章節 → 已知事實 → 人物 取最多 UPKEEP_PER_TURN（3）個，並行送出（summarization）
  → 依 key 排序後寫入，每個工作包在 Kernel.atomic 裡（S-1）：
      成功：chapter_summarized／facts_tidied { expired, merged }／npc_facts_merged
      失敗：警告「〈工作〉失敗：簡短原因（N 輪後再試）」＋ upkeep_failed { job, reason, fails, detail? }（system、hidden；§21）
```

| 東西 | 檔案 | 說明 |
|---|---|---|
| `FactRecord`（`id`、`text`、`turn`、`time?`、`supersededBy?`、`expired?`、`mergedFrom?`）、`FactsState`（`items`、`lastTidy?`） | `modules/core/facts.ts`（`modules/core/index.ts` 匯出） | `core.facts` 的模組狀態。`GameState.facts`（文字）＝有效的那幾條，兩邊只由 reducer 的 `sync` 一起改；`context.ts` 與介面照舊讀 `GameState.facts` |
| `fact_added`（id `g<序號>`）、`fact_removed { text, factId? }`、`facts_tidied { expired, merged: [{ from, text }] }` | `modules/core/facts.ts` | 過期的標 `supersededBy`＝整理事件的 id ＋ `expired`；被合併的標 `supersededBy`＝新事實 id（`g<序號>_n`，排在被合併的最後一條後面，輪次與時間取它們最晚的，P-5）；和另一條有效事實同文字時併進那一條。`facts_tidied` 摘要「整理已知事實：N 條已經不成立、K 條合併成 M 條」（沒改到時沒有），不能撤銷 |
| `factsStateOf`、`deriveFactsState`、`activeFactRecords`、查詢 `core.facts.records` | `modules/core/facts.ts` | 舊存檔沒有模組狀態時，`initState` 從事件日誌用同樣的 reducer 推回（同樣的 id），對不上的以 `GameState.facts` 為準，推不出來的 `go<n>` |
| 記憶掛點 `facts` | `modules/core/facts.ts` | 有效、而且不在狀態區（最後 `STATE_FACTS` 條以外）的事實；id `fact:<事實 id>`（S-7，不再是清單位置） |
| 記憶掛點 `people` 的 `nf:<人物>:<事實>` | `modules/core/people/index.ts` | 在場與被提到的人，沒排進檔案的有效事實（`overflowFacts`）各一段，kind `fact`；不帶 `entities`（人物分數不算），`matchText`＝事實本身，`cueOmit`＝名字與別名（線索裡那個人的名字不算，§22），理由「人物檔案以外：名字」（P-8；ADR 0032 取代原本的 `entities: [人物]`，§21；ADR 0033） |
| `FACT_TIDY_AT`（20）、`FACT_TIDY_TURNS`（10）、`FACT_TIDY_GAP`（3）、`FACT_TIDY_RECORDS`（20）、`factsTidyDue`、`tidyPrompt`、`parseTidy`、`FACT_TIDY_SPEC`、`FACT_TEXT_MAX`（200） | `pipeline/maintain.ts`、`modules/core/facts.ts` | 時機（暫定）：上一輪以前的有效事實多於 20 條（有新的、距上次整理至少 3 輪），或距上次整理滿 10 輪。prompt：現在、要整理的已知事實（`[id] 文字（第 N 天）`）、最近的回合紀要（上次整理以來，最多 20 筆）、要寫的。條數與長度寫在 `FACT_TIDY_SPEC`（盡量整理到 15 條以下＝`FACT_TIDY_TARGET`，正確優先：只合併同一件事、要看到結果才算過期；user 段另有 `factTidyCount`「現在有 N 條，要達到目標得少幾條」；§21、§22），程式只對 id、截安全網 |
| `UPKEEP_PER_TURN`（3）、`UPKEEP_BACKOFF`（2、4、8）、`upkeepWait`、`lastUpkeepFailure`、`upkeepBlocked` | `pipeline/maintain.ts` | 退避只從事件日誌推算（往回看最長的間隔 8 輪）；成功的事件（`chapter_summarized`、`facts_tidied`、該人物的 `npc_facts_merged`）之後歸零；玩家按停止不記失敗 |
| `upkeep_failed`、`Kernel.atomic(scope, fn)` | `kernel/kernel.ts` | builtin 事件（hidden、不改狀態）：pipeline 不能擁有事件。`atomic`：fn 丟出例外時退回它寫的一切（ADR 0016 的還原點），再往外丟 |
| `parseMerge` 的 `from`、`npc_facts_merged` 的 `facts[].from` | `pipeline/maintain.ts`、`modules/core/people/index.ts` | 整理產生的人物事實記下整理自哪幾條；輪次與時間取它們最晚的（P-5）。舊事件沒有 `from`：照舊用整理的那一輪 |
| 萃取替世界包還沒登場的角色寫筆記 | `pipeline/bookkeep.ts` | 先 `npc_created`（origin world）再 `npc_noted`（裁決 6、BND-11）；名單外的 id 警告「萃取寫的人物「…」不在名單上，沒有記錄」 |

- 只整理上一輪以前的內容（章節由批 A 的 ADR 0025 改，事實與人物由這一批改）：這一輪的變化還能撤銷，撤銷不會碰到整理的結果；ADR 0024 §5「被整理掉的筆記不能撤銷」的情況不再發生。
- 介面的工單：`dev/work/M2-fixes-ui.md` 的「批 B」一節（已經不成立的事實、本輪變化的整理一行）。

## 20. M2 收尾修正批 A：知識觸發、相關度下限、章節涵蓋、釘選（ADR 0025）

使用者裁決（2026-12-17）第 2–5 點，以及審查 M-1、M-2、S-6，探針 P-2、P-3、P-4、P-7、P-9、P-10、P-11，邊界 BND-10、13、14。

| 東西 | 檔案 | 說明 |
|---|---|---|
| `DEFAULT_SCAN_DEPTH`（1）、`SCAN_DEPTH_MAX`（10）、`clampScanDepth`、`appliesTo`（匯出）、`NARRATOR_ONLY_NOTE` | `world/lore.ts` | 掃描深度的預設與夾值；`appliesTo`：narrator 的條目（常駐與觸發一樣）只送給 narration |
| `WorldPack.scanDepth` / `World.scanDepth` | `world/types.ts`、`world/pack.ts` | 只是預設值：省略時 1，消毒時夾在 0–10 並列出問題。魔都迷途的 `base.json` 是 1 |
| `SessionOptions { scanDepth? }`、`Session.options`、`scanDepthOf(s)` | `pipeline/session.ts` | 玩家設定，不進存檔、不影響重播；`createSession` 可以給，介面可以隨時改。`scanDepthOf`＝玩家設定 ?? 世界包 ?? 1 |
| `scanTextFor` | `pipeline/context.ts` | 玩家輸入＋最近 `scanDepth` 輪正文（0 時不帶）＋目前地點；記憶檢索再併判定結果與回想線索 |
| `MemoryItem.mentions` / `matchText` / `cueOmit` / `onlyWhenCued` | `kernel/types.ts` | 只被提到的人（打分打折）；算關鍵詞相關度的文字；算這一段的線索相關度時線索裡不算的詞（比對文字刻意不含的，§22）；只在回想線索明確指到時才是候選 |
| `cueHits`、`CUE_HIT`（0.5） | `pipeline/memory.ts` | 「明確指到」：某一個回想線索的關鍵詞至少一半在這段文字裡（只看線索，不看掃描文字） |
| `RECALL_MIN_SCORE`（0.35）、`aboveFloor` | `pipeline/memory.ts` | 非釘選的段分數不到下限不交給裝填；檢索紀錄記 `low` |
| `knowledgeItems` 的逐段相關度、`KNOWLEDGE_KEY_HIT`（0.5）、`KNOWLEDGE_IMPORTANCE`（3） | `pipeline/memory.ts` | 取最大：自己的關鍵字命中（第 0 段一定算）0.5；回想線索「分到多少」（最高 1；線索沒有明確指到這個條目時 × 0.5，§21）；掃描文字與地點「分到多少」× 0.5；`relText`。「分到多少」：條目有、但不是每一段都有的關鍵詞，出現在幾段就平分 |
| `PackUnit.pinned`、`PackFraming`、`PackPolicy.framing` | `prompts/packer.ts` | 裝填順序：最新一段正文 → 釘選（不看門檻、只受硬上限）→ 其餘最近正文 → 記憶 → 回流；每類的標題與分隔算進 token |
| user 的順序、`framing` | `prompts/compose.ts` | 開頭區塊 → 最近的正文 → 相關記憶與知識 → 狀態 → 輸入 → 結尾（P-7；ADR 0034 改成釘選的章節在最近正文前面，見 §23）；保護類照實際的寫法算 |
| `chapterDue` | `modules/core/memory.ts` | 不壓縮最新一輪（M-2）：第 16 輪的最後壓縮第 1–15 輪 |
| 一個指令一步 | `pipeline/resolve.ts` | `resolveCommands` 逐一呼叫 `kernel.resolve`，記下每一步的事實與事件序號範圍；進入模式的那一句只和同一步的事實比（S-6） |

- 分數的決定性（INV-34）：重要度、時間、相關度不是有限的數字時當作沒有寫；沒有時間的排在有時間的後面（BND-10）。
- 提示快取：自動快取前綴的服務多命中最近正文的開頭；Anthropic 在 user 加第二個斷點見 §21（ADR 0032）。
- 介面的工單：`dev/work/M2-fixes-ui.md` 的「批 A」一節（掃描深度的設定、檢索紀錄的 `low`、「只給敘事」鎖定、章節 e2e 改成 16 輪）。

## 21. M2 白箱修正批（ADR 0032）

| 東西 | 檔案 | 說明 |
|---|---|---|
| `keywordScores` 的 `relFocus` | `pipeline/memory.ts` | 每個回想線索各自算（IDF 加權的覆蓋率），取最大；沒有二字詞的線索不算（WB-01）。和 `cueHits` 一樣以「某一個線索」計 |
| `knowledgeItems` 的線索「分到多少」 | `pipeline/memory.ts` | 線索明確指到這個條目（條目的關鍵詞與全部片段的內文，覆蓋率 ≥ `CUE_HIT`）時 ×1，否則 ×`KNOWLEDGE_KEY_HIT`（0.5，和掃描文字、地點同權重；WB-04） |
| 規則 I6、意圖解析輸出格式的 recall、`OLD_RULE_TEXTS`、`OLD_OUTPUT_SPECS` | `prompts/defaults.ts`、`prompts/promptset.ts` | 線索寫要想起的那件事，不要只寫人名（WB-02）。存檔裡還是舊預設文字（沒改過）的規則與輸出格式，載入時換成新預設；改過的照留 |
| 規則 E7、S4（用語）；萃取事件段的 facts 說明、`NPC_NOTES_SPEC` | `prompts/defaults.ts`、`pipeline/extract.ts` | 記下的文字用 `{{language}}`，專有名詞照原文；瑣碎、一次性的小事不寫進 facts，一輪通常 0–2 條；筆記不記一時的狀態與當天的行程（WB-06） |
| `FACT_TIDY_TARGET`（15）、`factTidyCount`、`FACT_TIDY_SPEC` | `pipeline/maintain.ts` | 只用在提示詞：整理後 15 條以下，依序列出過期、瑣碎、合併、還超過時繼續合併（WB-05）。程式不砍條數 |
| `AiHttpError`、`errorBrief`、`errorDetail`、`ErrorNote` | `ai/errors.ts`（`index.ts` 匯出） | 給玩家看的簡短中文原因：停止、HTTP 狀態碼（額度不足另外判斷）、以中日文開頭的訊息照原文第一行（最多 60 字）、逾時、連不上，其餘「發生了預期之外的錯誤」；服務回傳的拒答例外，照原文（§35）。`errorDetail` 是原始錯誤（WB-08）。`openai.ts` 的 HTTP 錯誤改丟 `AiHttpError` |
| `TurnResult.errors`、`MaintainResult.errors`、`Extraction.errors`、`upkeep_failed.detail` | `pipeline/turn.ts`、`pipeline/maintain.ts`、`pipeline/extract.ts` | 除錯紀錄 `{ where, detail }`：萃取與整理記憶的原始錯誤；`detail` 最多 500 字（`DETAIL_MAX`），解析失敗沒有。警告只放 `errorBrief` |
| `UserBlock`、`ChatRequest.userBlocks`、`ComposedPrompt.userBlocks`、`ComposeInput.recentTotal` | `ai/types.ts`、`ai/router.ts`、`prompts/compose.ts`、`pipeline/context.ts` | user 切成「開頭區塊＋第一輪正文」「第二輪正文」…「其餘」，最後一個穩定塊標 `cache`；只在最近的正文全部載入時給（`recentTotal`＝正文的輪數；意圖解析只帶 2 輪，超過後不給）。接起來一定等於 `user`（INV-41） |
| `anthropicUserContent` | `ai/anthropic.ts` | `userBlocks` 接起來等於 `user`、每塊都有非空白的字時送 text 區塊，標 cache 的最後一塊加 `cache_control`（system 一個、user 一個）；否則送字串 |

- 介面的 AI 服務（`ui/src/services/ai/engineBridge.ts`、`providers.ts`）是另外一套：要轉送 `userBlocks`，Anthropic 那條路改用 `anthropicUserContent`，P-7 在遊戲裡才生效（交介面）。`TurnResult.errors` 可以放進檢視畫面。
- 窗滑動之後（最近正文超過預算）user 沒有斷點——ADR 0034 改成以章節為界的窗、斷點兩層（§23）。

## 22. M2 白箱重跑修正批（ADR 0033）

使用者原則：限制寫在提示詞，程式只做結構檢查。程式只改了打分（`cueOmit`）與萃取的結構檢查（沒有 note 的筆記略過）。

| 東西 | 檔案 | 說明 |
|---|---|---|
| 規則 N10「照玩家說的做」、改寫 N5 | `prompts/defaults.ts`、`prompts/promptset.ts` | 玩家這一輪說要做的事寫成做了；判定摘要寫成沒有發生、失敗、等玩家回答的照判定摘要；上一段停在半途的照原意帶過（WB-09）；說去買東西就寫到付完錢、拿到手（AI-01）。N5 先寫完玩家要做的事再收尾；舊文字在 `OLD_RULE_TEXTS.narration` |
| `FACT_TIDY_SPEC`、`factTidyCount`、`CHAPTER_SPEC`、規則 S5「故事裡的說法」 | `pipeline/maintain.ts`、`prompts/defaults.ts` | 15 條是盡量的目標、正確優先：只合併同一件事（同一個人的不同事分開），要看到結果才算過期；還成立的事（過敏、密碼、沒到期的約定……）不算瑣事、合併不丟數字與日期（AI-06，試過的字句，改動前先重送比過）；條數那一行改成「要達到目標得少 N 條」。章節的重要事實一條一件事。摘要任務不寫「紀要」「第幾輪」「回合」「已知事實」「玩家」（WB-10） |
| 規則 I6、意圖解析輸出格式的 recall | `prompts/defaults.ts`、`prompts/promptset.ts` | 一件事一條、只寫關鍵詞（通常 2–8 字）、不必加人名（WB-12）。ADR 0032 版本列進 `OLD_RULE_TEXTS`、`OLD_OUTPUT_SPECS` |
| `MemoryItem.cueOmit`、`cueWithout`、`keywordScores(texts, q, omit?)` | `kernel/types.ts`、`pipeline/memory.ts` | 算這一段的回想線索相關度（與入選理由、`onlyWhenCued` 的 `cueHits`）時，線索先拿掉這些詞：正規化後比對、拿掉的地方換空白、長的先拿、一個字的不拿。只影響那一段 |
| `nf:` 的 `cueOmit` | `modules/core/people/index.ts` | 名字與別名。比對文字仍不含名字（名字放回去，只寫名字的線索會讓那個人的每一條都是 1） |
| `NPC_NOTES_SPEC`、角色一段的新人物格式、`notesOf` | `pipeline/extract.ts` | 每一筆都要寫 note；新的人只把 id 換成 name，外貌身分年齡寫在 characters（WB-13）。沒有寫 note 的一筆（省略、null、空白）略過不警告；寫了 note 卻丟掉的照舊警告 |
| 時空一段的別名說明 | `pipeline/extract.ts` | 地點的 aliases 只放同一個地點的其他叫法；地點裡的建築、設施、房間、店面不是別名 |
| 補註：規則 I6 的例子、`OLD_RULE_TEXTS.intent.I6` | `prompts/defaults.ts`、`prompts/promptset.ts` | 例子換成和劇本無關的「備用鑰匙」「答應的生日禮物」「搬家那天」，寫明例子只示範寫法、不要照抄，線索的詞用玩家的說法或那件事原本的關鍵詞（WB-14）。ADR 0033 版本列進 `OLD_RULE_TEXTS` |
| 補註：萃取規則 E8「錢與東西的往來」 | `prompts/defaults.ts` | 誰給誰、是哪一種（借出、借入、還款、贈與、付款），照正文的事實與前因（WB-15）。角色與事件兩段、不鎖定；舊存檔照合併規則補進來 |

- WB-11（最近正文的窗滑動與快取）由 ADR 0034 處理（§23）。

## 23. 提示快取：以章節為界的最近正文、依穩定度重排（ADR 0034，WB-11）

使用者決定（2026-12-17）：最近正文以章節為界、依穩定度重排並分層設斷點、token 估算校正、OpenAI 相容路徑的分段內容。不做 1 小時 TTL。之後再決定：章節產生後最近正文保留 3 輪重疊（ADR 0034 §5）。

```
正文的 user（compose.ts）
  user_start 區塊 → 固定的任務說明（lead）→【前情摘要】（釘選的章節，舊到新）→〔斷點 1〕
  →【最近的正文】（recentFloor 以後的輪次，一輪一塊，只往後加）→〔斷點 2〕
  →【相關記憶與知識】→ 狀態 → 本輪輸入 → user_end 與輸出格式
system 另有一個斷點（服務端轉接）：一共最多 3 個，不超過 Anthropic 的 4 個
```

| 東西 | 檔案 | 說明 |
|---|---|---|
| `recentFloor`、`RECENT_CHAPTER_OVERLAP`（3）、`recentUnits(s, after)`、`BuildOptions.lead` | `pipeline/context.ts` | 起點＝最後一章的 `toTurn` − 3（不小於 0；例：第 1 章壓縮 1–15 輪，之後從第 13 輪帶起）；沒有給 `recentMax` 的任務（正文）用窗，只帶起點以後的輪次。只看狀態，重生成、Swipe、讀檔一樣 |
| `PackPolicy.window`（`PackWindow`：step、share、stable）、`PackResult.window`、`RECENT_SLIDE_TURNS`（5）、`RECENT_WINDOW_SHARE`（0.75） | `prompts/packer.ts` | 窗的段數只在 m、m − 5……之間選（起點從最舊的一段起算），上限＝(預算 − 穩定部分 − 全部釘選的段) × 0.75；硬上限放不下時這一輪多讓。用窗時記憶不回流給最近正文 |
| `PackPolicy.framing.pinned`、釘選的段獨立一類（`pin`） | `prompts/packer.ts` | 釘選的段不論在 memory 的哪裡都先裝；有給 pinned 的框時自己一個部分（前情摘要），沒給時和其餘記憶同一個部分（舊行為） |
| `estimateTokens`、`CJK_TOKENS`（1.25）、`OTHER_CHARS_PER_TOKEN`（4） | `prompts/packer.ts` | 依白箱 Anthropic 實際用量校正（原本少約 21%）；仍是次可加 |
| `ComposeInput.lead`、`ComposeInput.recentWindow`、`PINNED_TITLE`、`UserText` | `prompts/compose.ts` | 順序如上；`UserText` 記下每個切點（單調、相同位置合併），只有空白的塊併進前一塊；最多兩個斷點 |
| `CACHE_BREAKPOINTS_MAX`、`USER_CACHE_MARKS_MAX`、`cacheBlocks` | `ai/cache.ts`（`index.ts` 匯出） | 可以拆開送時回傳每一塊與要不要標；標太多時留最後的 |
| `anthropicUserContent` | `ai/anthropic.ts` | 每個標 cache 的塊都加 `cache_control`（user 最多 3 個） |
| `openAIUserContent`、`OpenAITextPart` | `ai/openai.ts` | OpenAI 相容路徑：`mark`（介面 `cacheMarkFor` 的結果）非 null 時送 text 區塊陣列；引擎自己的 provider 不用（交介面接線） |
| 意圖解析的 lead | `pipeline/intent.ts` | 可用指令（`kernel.describe('intent', { scene })`）從輸入移到 lead |
| `ExtractionSegment.spec` / `known` / `render`、`KNOWN_TITLE` | `pipeline/extract.ts` | 每段「要記錄：…」的說明是 lead；已知名單移到輸入的「【已知名單】」 |

- 一章之內（預算與提示詞組不變），相鄰兩輪的正文 user 到最後一個斷點的前段是下一輪的前綴（INV-42）。章節產生後的下一輪兩層都換；窗讓出的那一輪只有第一層命中。
- 重疊（ADR 0034 §5）：章節產生後的下一輪，正文模型看得到章節最後 3 輪的原文加上一輪（最新一輪不壓縮），一章之內最多 18 輪。重疊的輪次同時被章節摘要涵蓋：它們的紀要被那幾輪的正文蓋掉（`turn:n`，裝填時最近正文先於其餘記憶），回想線索指到也是 covered、不重複送；窗讓出時重疊的輪次也可以讓掉，讓掉之後那幾輪的紀要回到「被章節涵蓋、線索指到才是候選」。
- 介面的 OpenAI 相容路徑要改用 `openAIUserContent` 才有 user 的斷點（工單 `dev/work/M2-cache-ui.md`）；Anthropic 路徑已經用 `anthropicUserContent`，不必改。

## 24. M3 新掛點：世界包的模組資料、貢獻點、面板（ADR 0030，M3-core）

使用者決定（2026-12-17）：`dev/work/M3-overview.md` §8 的 D1–D17 全部照建議。

### 世界包的模組資料

| 東西 | 檔案 | 說明 |
|---|---|---|
| `ModuleData`、`WorldPack.modules`、`StartDef.modules`、`World.modules` | `world/types.ts` | 模組 id → JSON 物件。`World.modules` 載入後一定有（沒有時 `{}`），型別保留可選 |
| `sanitizeWorldPack` | `world/pack.ts` | 每個值要是 JSON 物件才保留（JSON 深拷貝）；不是的丟掉並記問題（`where`：`modules.<id>`、`start.modules.<id>`；整個 `modules` 不是物件時 `modules`）。內容不檢查（格式是模組的事） |
| `mergeModuleData(a, b)` | `world/pack.ts` | 回傳新物件、不改輸入。b 的每個模組：a 沒有 → b 的；都有 → 逐鍵：兩邊都是「元素都有字串 `id` 的陣列」（空陣列也算）→ 依 `id` 合併（a 的順序，同 id 由 b 的整筆取代，新的接在後面）；兩邊都是物件 → 淺合併；其他 → b 的 |
| `mergePacks` | `world/pack.ts` | `modules`＝**所有包**依序合併（從 `{}` 開始），每個包併完再套它的單筆修改（`edits`，§45）；`start`（含 `start.modules`）照舊取最後一個 base 包的 |
| `GameModule.checkData`、`Kernel.dataProblems(world, catalog?)` | `kernel/types.ts`、`kernel/kernel.ts` | `{ module, problem }[]`，依模組順序；空白的略過。內建模組（`kernel`）的那一份是世界包的 `tabs.assign`（見 §分頁）。`catalog`：所有可能載入的模組（選載的全集），給了才抓得到 `tabs.assign` 打錯的分頁。冒煙測試給全部模組（題材模組＋各世界觀的），要求每一套世界觀都是空的 |

### 貢獻點

`ctx.gather<T>(點, ...參數) → { module, value }[]`：依模組順序、丟掉 null / undefined、在唯讀範圍執行（判定中呼叫也一樣，結束後回到判定）。點的名稱只出現在收集它的模組；kernel 不認得任何一個點。

| 點 | 收集者 | 參數 | 值的形狀 | 貢獻者（M3） | 之後 |
|---|---|---|---|---|---|
| `personProfile` | `core.people`（`PERSON_PROFILE_POINT`、`profileLines`） | `npcId` | `string`：人物檔案的一行，接在第一行（名字、年齡、描述）之後、人物事實之前 | `relations` | — |
| `appearance` | `wardrobe`；`core.people` 整理部位時當成「暫時的狀態」（`LOOKS_POINT`、`temporaryLooks`，M8） | — | `{ text: string; hidden?: boolean }` | `body`（可見標籤的樣子；妝容也是標籤，M8-support） | — |
| `staminaRecovery` | `body` | `hours` | `{ factor?: number; delta?: number; why: string }` | `economy`（飲食檔次） | `housing`（住處品質，M5） |
| `leverage` | `relations` | `npcId` | `string`：一句話的理由（「你欠周以寧 ¥500」） | `economy`（欠這個人的錢） | 原本是數字加理由，M7 拿掉數字（ADR 0047 §3） |
| `itemStatus` | `inventory` | `itemId` | `{ text: string; hideInCarried?: boolean }` | `wardrobe`（穿著中） | 設備欄 |
| `placeNote` | `core.space`（`NOTE_POINT`、`notesOf`） | `locId` | `{ text: string; icon?: string }` 或它的陣列：地圖上這個地點的一行附註（M4-core） | 無（M4-core） | `access`（門禁）、`hours`（到達時營業中、到達時沒開）；`organization`（工作地點）、`housing`（住處）（M5） |
| `placeFeatures` | `core.space`（`FEATURE_POINT`、`featureTags`） | `locId` | `string[]`：這個地點開了的功能 id，由世界包的 `modules['core.space'].featureTags` 對照成標籤（M4-core） | 無（M4-core） | `shop`（M6：「在這裡購物」看地點的功能標籤）、`housing`（`residence`，M5） |

| `jobs` | `occupation`（M5） | — | `JobView[]`：主角的工作（`key`、職位名稱、職業、工作地點、組織、職位、合約、薪資覆寫；完整形狀見 `dev/work/M5-occupation.md`） | `organization`（M5） | 個體戶（獨立主播，M9） |
| `shiftRisks` | `occupation`（M5） | `job: JobView` | `{ id, chance, text, hook? }[]`：這一班每小時可能發生的中斷 | `organization`（M5：組織事件、職場暗流） | — |
| `shiftTerms` | `occupation`（M5） | `job: JobView` | `{ share?, factor?, why? }`：分成與收入倍率 | `contract`（分成）、`organization`（拒絕後的冷處理）（M5） | — |
| `hoursPass` | `hours`（M5-support） | `locId` | `{ why }`：主角在這裡不受營業時段限制（INV-68） | `organization`（員工，M5） | — |
| `contractInsight` | `contract`（M5） | `party` | `{ why }`：主角見過這一方的隱藏條款（INV-63） | `organization`（後台職位，M5） | — |
| `bodyChanges` | `core.people`（`BODY_CHANGES_POINT`、`bodyChanges`；M8-core） | — | `BodyChange` 或它的清單：`{ key, parts, text, step, line, turn }`，主角身上正在進行的改變（形狀見 §31） | `treatment`（M8） | 訓練、藥物 |
| `upkeepJobs` | 管線（`pipeline/maintain.ts` 的 `UPKEEP_JOBS_POINT`；M8-start） | — | `UpkeepJob` 或它的清單：`{ key, label, input, spec, command, params?, role?, once? }`，請便宜的 AI 在一輪最後開一份清單（形狀見 §32） | `courses`（M8，選修清單） | 客人、貼文、排行榜 |
| `heldMoney` | `economy`（ADR 0068） | `cards: { command, refused, event }[]`（還在等回答的確認卡、這一輪按了不要的卡） | `{ amounts, total?, to?, what?, parts?, event?, anyAmount?, refused }[]`：主角還沒答應或剛說不要的事會扣多少、付給誰；正文寫的花費看得出是這件事就不扣，只有金額相同的照扣、留 `maybeSame` 記號 | `contract`、`treatment`、`shop`、`tattoos`、`courses` | 之後有價錢的確認卡 |
| `standing` | 管線（`pipeline/context.ts` 的 `renderBrief`；ADR 0068） | — | `Standing` 的清單：`{ id?, what, who?, amount?, account?, note? }`，之前就有、還算數的一件事，見 §41 | `contract`、`economy`、`occupation`、`organization`、`treatment`、`courses` | 門派、婚約、立下的誓 |
| `routine` | 管線（`pipeline/dayplan.ts` 的 `ROUTINE_POINT`；M10-routine） | `from: { time, place }` | `RoutineStep` 或它的清單：`{ start, end, label, commands, place?, last?, kind?, shorten? }`，主角從那時起一天照常會做的事（形狀見 §39） | `occupation`（班）、`courses`（課）、`body`（夜裡的睡眠）（M10） | 固定的練習、打工以外的例行事 |
| `routineBlocks` | 管線（`ROUTINE_BLOCKS_POINT`） | — | `{ commands, until }` 或它的清單：現在有哪些指令做不了、到什麼時候（null＝不知道），見 §39 | `body`（狀態標籤的 `blocks`）（M10） | 停駛、封城 |
| `routineDates` | 管線（`ROUTINE_DATES_POINT`；ADR 0066） | — | `{ start, end, at, label, place? }` 或它的清單：約好的事，照常過時最晚停在 `at`，見 §39 | `core.calendar`（不是例行、不是一下子就過去的行程） | 祭典、審判的日子 |

`personProfile` 已經在 `core.people` 收集（M3-core）；其他四個點由收集者的工單實作。M5 的五個點（`jobs`、`shiftRisks`、`shiftTerms`、`hoursPass`、`contractInsight`）由收集者的工單定義與實作（`dev/work/M5-overview.md` §2），形狀以收集者的工單與檔頭為準。`placeNote`、`placeFeatures` 在 `core.space` 收集（M4-core，§26）。收集者對形狀不對的值略過、不丟錯。

### 面板與排進下一輪

```
模組的 panels ──Kernel.panels(ctx, scope, subject)──→ PanelView[]（每個按鈕：指令存在且開放給介面，否則 KernelError；
                                                       場景模式不開放 → 灰掉；沒有 ask → Kernel.preview 試算；有 ask → 不試算）
介面 availablePanels(s, scope?, subject?) → 畫面；按按鈕 → 小標籤（StagedCommand { label, command }，可以取消）
指令標了 instant 的按鈕（改資料）→ 不排程，按下去 runInstant 立刻執行；介面打開「編輯」才顯示（§30）
送出 runStaged(s, input, staged)：
  沒有排程              → runTurn(s, input)
  有排程、沒有輸入      → runTurn(s, 標籤用「；」接起來, { commands（帶 label）, intent: false })   ← 不做意圖解析
  有排程、也有輸入      → runTurn(s, input, { commands（帶 label） })                          ← 意圖解析看得到「玩家這一輪已經用介面做的事」
  介面指令依排程的順序先判定，再判定意圖解析的指令；兩個都空丟錯
```

| 東西 | 檔案 | 說明 |
|---|---|---|
| `PanelDef`、`PanelSection`、`PanelRow`、`PanelButtonDef`；`PanelView`、`PanelSectionView`、`PanelRowView`、`PanelButtonView` | `kernel/types.ts` | 面板 id 全遊戲唯一（建立 kernel 時檢查）；`scope: 'person'` 的 `toolbar` 一律 false；`order` 預設 100，同 order 照登記順序；`render` 回傳空的不列；節與列是複本 |
| `Kernel.panels`、`Kernel.commandLabel` | `kernel/kernel.ts` | 灰掉的理由和送出時被拒絕的理由相同：`rejectionText(type, disabled)` 就是送出時被拒絕的那一行（INV-44） |
| `availablePanels`、`runStaged`、`StagedCommand`、`STAGED_JOINER` | `pipeline/panels.ts`（`index.ts` 匯出） | 給介面的入口 |
| `CommandInput.label`、`turn_started.labels` | `pipeline/turn.ts` | 有任何介面指令帶 label 時記 `labels`（和 `commands` 同順序；沒有 label 的用指令的名稱）；重新判定照樣帶回 |
| `stagedSection`、`STAGED_TITLE`、`STAGED_NOTE`、`STAGED_WORDS_NOTE`、`intentPrompt(…, staged, spoken)`、`parseIntent(…, staged, spoken)` | `pipeline/intent.ts` | 意圖解析的狀態區多一段「玩家這一輪已經用介面做的事」：每件一行「- 〈標籤〉」＋「這些已經排好、會先執行；不要再為這些事產生指令。」回答確認卡的（`answer`）不列。`spoken`（排程的指令帶了玩家的話，ADR 0044 §2）時接一句 `STAGED_WORDS_NOTE`（M6-WB-02）。放在狀態區（快取斷點之後，ADR 0034 的前段不變） |
| `StatusItem.note`、`StatusGroup.panel`、`StatusGroup.collapsed`、`StatusGroupView` | `kernel/types.ts` | `Kernel.status` 有值才寫；`panel` 要是已載入的 game 面板（建立 kernel 時檢查） |
| `panelFixture`（`ALL_FIXTURE_MODULES`） | `testing/fixtures.ts` | 測試用：硬幣、筆記；遊戲面板（工具列、數值條、灰掉的按鈕、`ask`、收起的節）、人物頁、狀態欄（`panel`、`collapsed`、`note`） |

### 分頁（ADR 0035，使用者 2026-12-17）

狀態欄與面板依「類別」分頁（使用者：「經濟面板類的放一區、角色狀態類的放一區、衣著類的放一區、性經歷/服務經歷的放一區……用頁籤分開」）。分頁的名稱、順序、誰放哪一頁都由引擎給：模組宣告、世界包覆蓋；介面照著畫，不寫死分頁或模組 id。

```
模組的 tabs（宣告：id、title、icon?、order?；同 id 以先載入的為準；kernel 內建模組宣告預設分頁 other「其他」order 1000）
   ＋ 世界包的 tabs.defs（同 id 逐欄覆蓋、新的接在後面）              ──Kernel.tabs(world)──→ TabView[]（依 order，同 order 照宣告順序）
StatusGroup.tab / PanelDef.tab（要有模組宣告，建立 kernel 時檢查；省略 → other）
   ＋ 世界包的 tabs.assign[群組或面板 id]（指到認得的分頁才算；指到沒載入的模組的略過）──Kernel.status / Kernel.panels──→ 每一項的 tab（一定有）
pipeline：statusTabs(s) → [{ tab, groups, panels（game）, person（主角的人物頁面板）}]；personTabs(s, subject) → [{ tab, panels }]；沒有內容的分頁不列
```

| 東西 | 檔案 | 說明 |
|---|---|---|
| `TabDef`、`TabLayout`、`WorldPack.tabs`、`World.tabs` | `world/types.ts`（`kernel/index.ts` 轉出型別） | `TabLayout { defs?: TabDef[]; assign?: Record<群組或面板 id, 分頁 id> }`；`World.tabs` 載入後一定有（`{ defs: [], assign: {} }`），型別保留可選 |
| `sanitizeWorldPack` 的 `tabs`、`mergeTabLayouts` | `world/pack.ts` | 清理：定義要有非空白的 id 與 title（icon 是字串、order 是有限數字才留；同一包裡同 id 逐欄合併）、指定的值要是非空白字串，不合格的丟掉並記問題（`where`：`tabs`、`tabs.defs`、`tabs.defs[i]`、`tabs.assign`、`tabs.assign.<鍵>`）。合併：所有包依序，defs 依 id 逐欄覆蓋（位置照第一次出現）、assign 逐鍵取代；不改輸入 |
| `GameModule.tabs`、`StatusGroup.tab`、`PanelDef.tab`；`StatusGroupView.tab`、`PanelView.tab`、`TabView` | `kernel/types.ts` | 群組與面板指到沒有模組宣告的分頁、分頁沒有 id 或名稱 → `KernelError`（寫錯程式）。view 的 `tab` 已經套用世界包的改放 |
| `DEFAULT_TAB_ID`（`'other'`）、`Kernel.tabs(world)` | `kernel/kernel.ts`（`kernel/index.ts`、`index.ts` 匯出） | 預設分頁由內建模組宣告（「其他」、`icon: 'more'`、order 1000），世界包可以改名、改順序。`Kernel.tabs` 回傳複本，不論有沒有內容都列 |
| 內建模組的資料檢查（`tabProblems`，`Kernel.dataProblems` 直接呼叫） | `kernel/kernel.ts` | 世界包的 `tabs.assign`（module `kernel`）。**選載的模組**（ADR 0035「選載的模組」）：牽涉到沒載入的模組的條目略過、不算問題，版面照模組的。群組或面板（鍵）：已載入的才看分頁；沒載入的——目錄裡沒載入的模組的 → 略過；命名空間（`模組 id` 或 `模組 id.名稱`）是已載入的模組 → 問題（打錯字）；其他：給了目錄是問題，沒給略過。分頁（值）：認得的沒問題；目錄裡沒載入的模組宣告的 → 略過；其他：給了目錄是「不存在」，沒給略過（分頁 id 是類別，只看已載入的模組分不出打錯字）。值不是字串一律是問題 |
| 命名慣例：群組與面板的 id | 題材與世界觀模組 | 狀態欄群組、面板的 id 是 `模組 id` 或 `模組 id.名稱`（例：`shop.online`、`phone.unread`）；`tabs.assign` 靠它認出沒載入的模組。`tests/M3-tabs.test.ts` 檢查題材模組與各世界觀的模組 |
| `statusTabs`、`personTabs`、`StatusTab`、`PersonTab` | `pipeline/panels.ts`（`index.ts` 匯出） | 給介面的入口；只讀。主角的人物頁面板（`availablePanels(s, 'person', 'pc')`）也列在狀態欄的分頁（`person`），經歷時間軸因此在「經歷」頁 |
| `panelFixture` 的分頁 | `testing/fixtures.ts` | 「測試」（`test`，order 900）：遊戲面板與狀態欄群組；人物頁面板沒有指定（預設分頁） |

M3 的分類：

| 分頁 id | 名稱 | 宣告者（order、icon） | 狀態欄群組 | 遊戲面板 | 人物頁面板 |
|---|---|---|---|---|---|
| `condition` | 角色狀態 | body（10、heart） | `body` | — | `body.person`（主角的狀態標籤） |
| `money` | 經濟 | economy（20、wallet） | `economy` | `economy.finance` | — |
| `clothing` | 衣著 | wardrobe（30、shirt） | `wardrobe` | `wardrobe.closet` | — |
| `items` | 物品 | inventory（35、backpack） | — | `inventory.items` | — |
| `history` | 經歷 | body（40、hourglass） | — | — | `body.experiences`（主角的經歷時間軸；之後的性經歷、服務紀錄也放這頁） |
| `social` | 人際 | relations（50、users） | `relations` | — | `relations.person`（人物的關係） |
| `other` | 其他 | kernel（1000、more） | `scene`、`calendar`、沒有指定的 | 沒有指定的 | 沒有指定的 |

- 物品自己一頁（決定與理由見 ADR 0035 §4）；世界要和衣櫃放一起時，世界包寫 `"tabs": { "assign": { "inventory.items": "clothing" } }`。
- `body.person` 拆成兩個面板：`body.person`（「身體」：狀態一節）與 `body.experiences`（「經歷」：經歷一節）。03 §6「經歷不顯示在主狀態欄，於角色頁面以時間軸呈現」：時間軸仍是人物頁的面板，分頁之後放在自己的「經歷」頁，不和精力、壓力擠在一起。
- 不變式：INV-52。測試：`tests/M3-tabs.test.ts`。

### 萃取記錄引起的後續指令

佇列裡的後續指令判定時，連鎖的起點（`Queued.root`，原本用來決定後續的重大決定要不要問玩家）是 `extraction` → 略過合理性（指令的 `plausibility` 與 `plausibility: true` 的驗證規則），和萃取自己的指令一樣只做結構檢查。萃取的事件引起的訂閱送的後續指令也算。來源檢查、`validate`、其他驗證規則、擲骰的規則（後續指令照舊可以擲骰）、重大決定（起點不是玩家就拒絕；草稿標了 `card` 的先問玩家，ADR 0063）都不變。介面、意圖解析、tick（含萃取推進時間之後的 tick：起點是系統）、導演引起的照舊檢查合理性。

- 新的不變式：INV-43（貢獻點與面板唯讀）、INV-44（面板按鈕灰掉的理由）、INV-45（題材模組的資料在世界包）；各模組的不變式（M3-INV-1～5、9）預留 INV-46～51，由各模組的工單寫測試。
- 測試：`tests/M3-core.test.ts`（驗收）、`tests/M3-core-hooks.test.ts`（邊界）、冒煙（`dataProblems`、場景模式中灰掉的面板按鈕、`runStaged`）。

## 25. M3 白箱的核心修正（ADR 0037）

| 東西 | 檔案 | 說明 |
|---|---|---|
| 時空段的說明（`sceneSegment.spec`） | `pipeline/extract.ts` | 只有正文寫主角離開判定摘要的地點、去了另一個地點才寫 location；地點裡的大樓、大堂、樓層、房間不是另一個已知地點；名稱只有一部分相同（通稱）不算同一個地點。限制只寫在提示詞（ADR 0007），只用通稱、不寫世界觀名詞 |
| `LANGUAGE_RULE(what, names)`；規則 I8（新）、E7、S4 | `prompts/defaults.ts` | 「一律用{{language}}寫，字形也照{{language}}」，專有名詞照原文。三條都 `locked`（`mergeRules` 一律還原預設文字並開啟，舊提示詞組自動升級）；E7 不再分段（`segments` 拿掉，三段都帶）。語言從提示詞組的 `language`（介面「輸出語言」）來 |
| `LIGHT_TASK_EFFORT`（`{ intent: 'low', extraction: 'low' }`） | `ai/router.ts`（`defaultAiConfig` 用它） | 只回 JSON 的便宜任務的思考強度；正文（`medium`）與整理記憶（`low`）不在這裡 |
| `createUiRouter` 的路由 effort、`taskReasoning(provider, config, effort)` | `ui/src/services/ai/engineBridge.ts`、`providerInfo.ts` | 意圖解析與萃取的路由帶 `LIGHT_TASK_EFFORT`；只在 Anthropic 直連、Claude 5 系列、來源的思考強度是「預設」時換成 `output_config.effort`；其他照來源設定 |
| `anthropicThinking` 的「關」 | `ui/src/services/ai/providerInfo.ts` | Opus 5.5／Fable／Mythos 不能關 → adaptive＋effort low；Sonnet 5.5 → `between_tools`（`disabled` 會 400）；其他自適應模型 → `disabled` |

| `wait` 的 `until`、`WAIT_UNTIL_HINT`、`waitSpan` | `modules/core/time.ts` | 玩家說「等到某天某時」：意圖解析照玩家的話寫「日期 HH:MM」，引擎換算分鐘（補充 2）。和 `minutes` 二選一、都寫時照 `until`（until 看不懂就拒絕，不改用 minutes）。`validate` 把 `until` 換算成 `minutes`（clamp），之後的步驟與事件只看分鐘數。結構檢查：看得懂（理由說是時刻還是日子）、晚於現在（早於 → 「時間不能倒退」，等於 → 「不用等」）、不超出 `GAME_TIME_MAX`；不設上限。萃取送來時 `recordAs` 記成 `advance_time` 的 `time`＋`day` |
| `parseDateTime(def, v, now)`、`splitDateTime(v)`、`DateTimeRef` | `world/calendar.ts`（kernel 公開入口轉出） | 「日期＋時刻」→ 遊戲時間。時刻照 `parseClock`（一定要有）；拿掉時刻與時段的字之後剩下的是日子，照 `parseDayRef`（和行事曆的 day 同一套：沒寫年份的日期取今天或之後最近的那一天、星期取下一個）；只寫時刻 → 下一次到這個時刻（和 sleep 的 until 一樣）。只換算，不檢查倒退與溢位。`parseClock` 改成共用內部的 `matchClock`（行為不變） |
| `spokenToday(now)`、`DAWN_MINUTE`（05:00） | `world/calendar.ts` | 說「明天」時從第幾天算起：天亮前是前一天，所以凌晨兩點說的「明天下午」是同一個日期的下午（AI-21）。`parseDayRef`（等待、行事曆、萃取的時間都經過它）與給 AI 的日期對照用同一個函式；今天、星期、第幾天、月/日不受影響 |
| 規則 I4（改寫）、E9「看完整段，記結果」（新） | `prompts/defaults.ts`、`prompts/promptset.ts` | I4：玩家說了等到哪一天幾點就照玩家的話寫 `until`（舊的 I4 文字沒改過的，載入時換成新的：`OLD_RULE_TEXTS`）。E9（`EXTRACT_END_RESULT`，補充 3）：正文很長、時間跨很久時看完整段，記這一輪結束時的結果，來回抵銷的不記、會累積的照實記；三段都帶、不鎖定 |

- 第二個快取斷點：評估後不加（ADR 0037 決定 4；ADR 0034 補充）。意圖解析、萃取仍是 system 一個、user 的固定說明一個。
- 不變式：INV-33（I8、E7、S4 鎖定；萃取的地點限制）、INV-4、INV-51（`until` 的等待）。測試：`tests/M3-whitebox-core.test.ts`、`tests/M3-wait-until.test.ts`；介面 `ui/tests/e2e/anthropic-cache.spec.ts`。

## 26. M4 的掛點：路徑、地點的層級與標籤、同行的人、安靜的一輪、地圖（ADR 0038，M4-core）

M4 的題材模組（`access`、`hours`、`encounters`）與地圖介面要用、換一套世界觀也用得上的掛點。四季國際中心的樓層、門禁、時段、偶遇都是題材模組＋世界包資料（§3），框架只認「地點、上層、等級、連結、標籤」。

### 路徑與路程（`modules/core/space/route.ts`）

| 東西 | 說明 |
|---|---|
| `LocationLink.via?`（`world/types.ts`） | 交通方式的字（電梯、地鐵……），1–`LINK_VIA_MAX`（20）字；不合的丟掉並回報（`sanitizeWorldPack`）。連結的分鐘數是正整數（取整、至少 1，改過時回報） |
| `routesFrom(ctx, from)`、`route(ctx, from, to)`、查詢 `core.space.route` | 連結雙向；Dijkstra 最短路徑，同分照「分鐘 → 段數 → 地點順序（`allPlaces`）」決定（結果固定）。回傳 `{ minutes, legs: RouteLeg[] }`（`RouteLeg = { from, to, minutes, via? }`）；同一地點或不認得的地點 → `null`；連不到 → 一段預設路程（`DEFAULT_TRAVEL_MINUTES`，15 分鐘） |
| `move` | 判定類（`judged`）。花的時間＝最短路徑各段相加；`moved` 的 payload `{ from, to, minutes, legs, with? }`。**只有判定的 move 有 `legs`**；萃取的 `arrive`、撤銷、介面的其他移動沒有（INV-53）。題材模組的偶遇、護送訂閱「有 `legs` 的 `moved`」 |
| 「可前往」片段 | 一行一個：`- id（名稱，電梯，約 N 分鐘）`（交通方式是路上經過的 `via`，照順序去重） |
| 事實 | `主角和X、Y從A來到B（經電梯、地鐵，約 N 分鐘）` |

### 地點的層級（`places.ts`）

| 東西 | 說明 |
|---|---|
| `LocationDef.parentId`、`LocationDef.level?` | `parentId`：在哪裡面（大樓 → 區 → 樓層 → 單位）。`level`：樓層數（整數），**只來自世界包**；`create_location` 與萃取的 `arrive`（時空段的 `parentId`，M4-WB-01）收 `parentId`、不收 `level`（敘事不能建立樓層，INV-55）；不認得的上層去掉、地點照建；`create_location` 沒有寫就是獨立的地點，萃取的 `arrive` 沒有寫（或寫的不認得）時掛在萃取當時所在的地點底下（那個地點沒有上層、在城市層級時是獨立的地點）；照正文新建、有上層的地點和上層相連 1 分鐘（`NESTED_TRAVEL_MINUTES`），獨立的和當時所在的地點相連 15 分鐘（ADR 0038「實作」第 11 點）。`sanitizeWorldPack`：`level` 不是整數丟掉；`parentId` 指到這個包沒有的地點回報（不丟，可能在別的包）；形成環時回報並丟掉環上第一個被檢查到的地點的 `parentId` |
| 查詢 `core.space.ancestors(id)` | 由近到遠的上層 id；不認得 → `[]`；有環也會停 |
| 查詢 `core.space.within(id, area)` | `id` 是 `area` 或在 `area` 裡面；不認得的 id → `false`。題材模組沿層級繼承（門禁的區域）用它 |
| 查詢 `core.space.children(id)` | 直接在裡面的地點 id（世界包的順序，再接敘事建立的） |
| 查詢 `core.space.all()` | 所有地點（世界包的順序，再接敘事建立的順序），帶別名與合併後的標籤 |
| 狀態行（`pipeline/context.ts` 的 `locationLine`） | `地點：名稱（上層名稱）〔標籤〕——描述`；只寫最近的一層上層 |

### 地點標籤（`tags.ts`）

只是描述：進 prompt 與地圖，**規則不讀標籤**（INV-56）。合併的順序是「世界包的 → 遊戲中加的 → 功能衍生的」，照 `nameKey` 去重（全形半形、簡繁算同一個）。

| 東西 | 說明 |
|---|---|
| `SpaceState.tags?: Record<id, string[]>` | 遊戲中加的（舊存檔沒有也能讀）。撤銷 `location_created`、`location_removed` 時一起拿掉 |
| `tag_location`（L2，介面不能送） | `{ location?, tags }`（字串可以用頓號、逗號分開）。一個標籤最多 `TAG_MAX_CHARS`（12）字、一個地點合計最多 `TAGS_MAX`（20）個（安全網，ADR 0021）；全都已經有 → 拒絕「已經有這些標籤」，滿了 → 「這個地點的標籤已經夠多了」。事件 `location_tagged { id, tags }`（只記新加的；可以撤銷） |
| `create_location`、`arrive` 的 `tags`；萃取的時空段的 `tags` | 新地點或到達時順手寫；萃取的說明只寫在提示詞（`pipeline/extract.ts`）。時空段的 `parentId`（新地點在哪個地點裡面）也一樣，記帳時轉成 `arrive` 的 `parentId` |
| `placeFeatures`（貢獻點）＋世界包的 `modules['core.space'].featureTags` | 模組貢獻地點開了的功能 id（`string[]`），對照表把功能 id 換成標籤；對照表沒有的不顯示；對照表格式不對由 `checkData` 回報（INV-57）。功能怎麼開見 §4 第 21 點 |
| 查詢 `core.space.tags(id)`、`services.locationDef` 的 `tags` | 合併後的標籤；不認得的地點 → `[]` |

### 同行的人

`move` 的 `with`（人物 id 的清單，或用頓號分開的字串）：`validate` 去掉不認得的人、主角、重複的（clamp，理由「不認得的同行者不算」）。寫進 `moved.with` 與事實。題材模組的護送（`access`）讀 `with`；kernel 不知道這個欄位。

### 安靜的一輪（`pipeline/turn.ts`）

```
runTurn(s, input, { commands, intent: false, quiet: true })
  turn_started 記 quiet（只在 intent: false 時；重新判定沿用）
  判定 → 安靜 = 沒有場景模式 && 沒有被拒絕的 && 沒有等玩家確認的 && 沒有劇情鉤子（含上一輪帶過來的 carry.hooks）
                && 判定摘要（含上一輪帶過來的）至少一句事實
    是 → 正文 = quietBody(brief)（每句補句號、一句一行；不呼叫 AI；onText 一次送完）
         narration_written { entry.quiet: true, model: '', stopReason: 'quiet' }；prompts.narration 是空的 ComposedPrompt
         沒有萃取；回合紀要的人物標籤是 brief.participants（在場）
    否 → 照一般的流程寫正文、萃取
```

| 東西 | 說明 |
|---|---|
| `TurnOptions.quiet`、`NarrativeBrief.quiet`、`NarrativeEntry.quiet`、`TurnResult.quiet` | 都是可選的；介面看 `NarrativeEntry.quiet` 畫系統紀錄的樣式 |
| 鉤子（`brief.hooks`） | 鉤子只給正文（可發揮的方向，不是已經發生的事），系統紀錄寫不進去：有鉤子就寫正文，否則行事曆提醒（只發一次）、累垮、帳單逾期的施壓會被吞掉（04 §6.1；M4 審查必修-2） |
| `QUIET_MARK`（`（系統紀錄）`，`pipeline/context.ts`） | 「最近的正文」（正文、萃取、意圖解析）把安靜的一輪寫成「（系統紀錄）〈正文〉」（不寫玩家的輸入）；正文的規則 N11 說明照它接續（提示詞，INV-59） |
| `regenerateTurn` | 一律寫真正的正文並跑萃取（新版本不是安靜的） |

### 地圖

| 東西 | 檔案 | 說明 |
|---|---|---|
| `MapNote { text, icon? }`、`MapNode { id, name, parentId?, level?, tags, notes, route, go }`、`KernelServices.mapNodes` | `kernel/types.ts` | `route`：從目前地點過去 `{ minutes, via }`（和 `move` 花的時間相同：連不到時是預設路程；目前地點、目前地點不認得時 `null`）；`go`：前往要送的指令（`{ type: 'move', params: { to } }`；目前地點 `null`） |
| `Kernel.mapNodes(ctx)` | `kernel/kernel.ts` | 有提供者就用它；沒有時退回世界包的地點與標籤（沒有註記、路程、指令） |
| `placeNote`（貢獻點） | `modules/core/space/map.ts` | `(ctx, locId) => { text, icon? } \| { text, icon? }[]`：地圖上這個地點的附註（門禁、到達時營業中）；形狀不對的略過 |
| `Kernel.preview(ctx, cmd, source = 'ui')` | `kernel/kernel.ts` | 公開的試算（原本私有的 `dryRun`）：在唯讀範圍跑一次指令（萃取來源時照 `recordAs` 轉換），回傳拒絕的理由或 `null`，不改狀態。地點動作、面板按鈕、地圖都用它（INV-26、INV-44、INV-54） |
| `mapView(s)`、`MapNodeView { here, disabled }` | `pipeline/map.ts` | 介面的地圖：`disabled` 是 `preview(go, 'ui')` 的理由（和送出時被拒絕的理由相同，INV-54） |
| `runTravel(s, to, { describe?, ...callbacks })`、`travelLabel(name)` | `pipeline/map.ts` | 點地圖前往：送 `go`（介面來源、不經意圖解析），預設安靜的一輪；`describe: true` 寫一般的正文（設定「移動時寫抵達描寫」）。不認得、已經在這裡、不能前往、灰掉的丟錯（不開始這一輪） |

- 不變式：INV-53（`legs` 只在判定的 move）、INV-54（地圖灰掉的理由＝送出時的理由；門禁與營業時段只擋玩家的行動）、INV-55（等級只來自世界包；上層不成環；新地點承接上層的門禁）、INV-56（標籤只是描述）、INV-57（功能標籤的對照在世界包）、INV-58（偶遇一次移動最多一則）、INV-59（安靜的一輪不呼叫 AI、紀錄可見、有鉤子就寫正文）。
- 測試：`tests/M4-core.test.ts`（驗收）、`tests/M4-core-hooks.test.ts`（邊界：世界包的清理、`preview`、`mapNodes` 的退路、標籤的安全網、同行的人、安靜的一輪的細節與鉤子、萃取新建地點的上層、舊存檔）。

## 27. M5 的掛點：安靜的地點動作、穩定雜湊、後果的付款、替身模組（ADR 0041，M5-core）

使用者決定（2026-12-18）：`dev/work/M5-overview.md` §8 的 D1–D16 全部照建議。M5 的題材模組（`occupation`、`contract`、`organization`、`housing`，§3）與介面要用、換一套世界觀也用得上的掛點（打工、練功、採集也是安靜的按鈕；任何「這一局固定」的性質都用穩定雜湊）。**不加**的：kernel 的同意繼承、`work_shift` 場景模式、不經回合的即時上班（ADR 0041 §4）。

### 安靜的地點動作（`kernel/types.ts`、`kernel/kernel.ts`、`pipeline/actions.ts`）

```
模組的 actions: [{ …, quiet: true }] ──Kernel.actions──→ ActionView.quiet = true（false 或省略時沒有這個欄位）
介面按下按鈕 runAction(s, id, { describe?, ...callbacks })
  → runTurn(s, 按鈕上的字, { commands: [按鈕的指令], intent: false, quiet: view.quiet === true && !describe })
  → 安靜的一輪的規則照 §26（INV-59）：判定之後有場景模式、被拒絕的行動、等玩家確認的事、劇情鉤子（含上一輪帶過來的），
    或判定摘要沒有任何事實時，改寫一般的正文並萃取
```

| 東西 | 說明 |
|---|---|
| `ActionDef.quiet?: boolean` | 按下去是安靜的一輪。用在重複的機械動作（上班：02 §5「機械化批次沒有 narrativeLine」）。規則仍然寫在指令裡；按鈕只多一個旗標 |
| `ActionView.quiet?: true` | `Kernel.actions` 只在 `quiet === true` 時抄過去；介面用它決定要不要傳 `describe`（設定「上班時寫正文」，預設關，M5-work-ui） |
| `runAction(s, actionId, opts: TurnCallbacks & { describe?: boolean })` | 和 `runTravel` 的 `describe` 同一套：`describe: true` 時安靜的按鈕也寫正文；對一般的按鈕沒有作用。其餘參數照舊傳給 `runTurn`；呼叫端不用改 |
| 中斷交棒（01 §3） | 指令在 `resolve` 寫 `out.hooks`（例：上班被頂班打斷）→ 這一輪自動改寫正文。要玩家回答的（確認請求）、被拒絕的也一樣 |
| 打字說去上班 | 走意圖解析（`intent` 不是 `false`），不是安靜的一輪，照常寫正文 |
| 重新判定、重生成正文 | 照 §26：`turn_started.quiet` 記下，重新判定沿用（照新的判定再決定一次）；重生成正文一律寫真正的正文 |

### 穩定雜湊（`core/rng.ts`，kernel 公開入口匯出）

`stableUnit(seed: number, key: string): number` —— 同一個存檔裡固定、和 `key` 有關的 `[0, 1)` 值（INV-67）。

| | `ctx.rng`（擲骰，ADR 0005） | `stableUnit`（穩定雜湊，ADR 0041 §2） |
|---|---|---|
| 決定什麼 | 這一次會不會發生、這一次擲出多少（中斷、暗流的嚴重度、碰運氣） | 這一局固定的性質（組織文化的 ±偏移、工資在範圍內的落點、條款幾天後發作） |
| 值由什麼決定 | 種子＋錨定的事件序號＋第幾次（`rngUnit`） | 種子＋`key`（純函數，不看事件序號） |
| 在哪裡能用 | 只在判定（`resolve`、`declined`、tick、訂閱、場景模式的 `turn`）；結果寫進事件 payload | 任何地方：查詢、貢獻點、prompt、面板、`initState`、判定；不用寫進事件（重播、讀檔算出同一個值） |
| 消耗擲骰 | 是 | 否 |
| 重新判定 | 重擲（新的序號） | 不變 |

- 實作：種子先 `fmix32`（加鹽，和 `rngUnit`、`seedFromText` 錯開）當 FNV-1a 的起點，照 UTF-16 code unit 雜湊 `key`，最後 `fmix32` 收尾，除以 2³²。FNV-1a 的每一步與 `fmix32` 都是一對一，所以同一個 `key`、不同的種子一定不同；同一個種子、不同的 `key` 只有雜湊碰撞時相同。不讀環境（INV-17）。
- 種子用 `ctx.state.seed`（存檔種子；舊存檔沒有時由內容推導，`seedFromText`）。所以不同存檔不同、同一個存檔永遠一樣。
- `key` 的慣例：`<種類>:<東西的 id>:<用途>`，照各工單寫的（`org:<組織 id>:<文化欄位>`、`occupation:<工作的 key>:<薪資欄位>`、`contract:<合約 id>:<條款編號>`）。換用途就換 `key`，不要拿同一個值算兩件事。
- 審查看的：用 `stableUnit` 的地方不能是「這一次會不會發生」——那樣玩家讀檔重來永遠得到同一個結果，而且重新判定不會重擲。

### 後果的付款不是重大決定（ADR 0042 §2）

主角的重大決定（01 §3.6；ADR 0008）在 M5 只有入口指令：`sign_contract`、`terminate_contract`、`change_position`、`leave_job`、`org_ask`（INV-61）。這些決定引起的後果（押金、預付租金、違約金、墊付扣款、月租、發卡與收卡、搬家的容器）**不再問一次**：

- 後果用**只限系統**的 L2 指令（`sources: ['system']`，沒有 `confirm`）：`economy` 的 `charge`、`end_expense`、`add_expense` 的 `locked`／`ref`／`start`；`inventory` 的 `grant_item`、`revoke_item`、`add_container`、`remove_container`（M5-support，INV-70）。AI（意圖解析、萃取、導演）與介面送不了，所以沒有決定就付錢只可能是模組自己的程式。
- 送它們的模組只能在「玩家已經下令的事」的後果裡送（訂閱 `contract_signed`、`contract_ended`，或合約的條款在 tick 裡執行簽過的約定）。**審查時看這一點**。
- 正文回頭提到、又送一次的付款，模組自己比出來時在 `charge` 帶 `seen: true`：不扣，變化清單多一行可以補記的（§41；工單 `dev/work/story-decides.md`）。
- 模組要知道 `charge` 真的付掉了沒有，先問 `economy.chargeable(amount, debtId?)`（M8）：現在送帶 `once` 的 `charge` 付不付得出，這一輪已經用 `spend`、`repay` 付過同一個金額的也算；否的時候會記成逾期帳單（指定了欠款的照舊欠著）。`economy.canPay` 是玩家自己花錢時的檢查（回傳理由），不看這一輪付過的。
- 付不出時的 `bill_overdue` 跟著撤銷（§3 的 `undo`；ADR 0050）：發 `bill_removed { bill }`，把那張帳單拿掉；已經付掉的不能撤。固定支出的逾期一樣可以撤（ADR 0070）。
- 不用既有的 `spend` 付後果（大額的 `spend` 是重大決定，會在玩家簽約之後再問一次；從 tick 送會被拒絕）。
- 玩家的決定引起的重大後續照舊各問各的，不繼承。正文替主角做的決定，它在 `resolve` 裡送的後續算同一個決定（§41）：不然一件事會停在一半（記下工作、沒有入職）。訂閱、tick 引起的不算，照舊拒絕。

### 模組的測試用同名的替身模組

模組之間不直接 import（§2），M5 的四個新模組又是分開做、分開提交的。測試要另一個還沒做好（或不想載）的模組時：

- 測試自己寫一個**同 id、同指令名、同事件名**的最小模組（替身），只做這張測試要的那一點。例：`organization` 的測試用替身 `contract`——收 `offer_contract`、發 `contract_signed { contract: { id, party, kind, subject, position } }`；`housing` 的測試用真的 `contract`（前置已提交）。
- 替身的事件 payload 照**發事件那一張工單**的「事件」表抄（模組之間的約定只寫在一個地方）；不要讓替身多出真模組沒有的欄位。
- 替身寫在測試檔裡（或 `engine/tests/` 的 helper），不放進 `engine/src/testing/fixtures.ts`（那裡是 e2e 測試模式也會載的模組，名稱不能和正式模組重複；ADR 0041 §3）。
- 已經提交的模組用真的（例：`organization` 的測試用真的 `occupation`）。整合測試（M5-wiring、`M5-stage.test.ts`）全部用真的模組與世界包。

### 測試模組改名（ADR 0041 §3）

`energyFixture` 的 `sign_contract` → `test_sign_contract`、`contract_signed` → `test_contract_signed`、`contract_declined` → `test_contract_declined`；`scheduleFixture` 訂閱 `test_contract_signed`。行為、標籤、說明不變。原因：e2e 的測試模式同時載世界模組與測試模組，指令與事件的名稱全域唯一，合約模組（06 §6.4 的名稱）登錄後會撞名。之後測試模組撞到正式模組要用的名稱時一樣加 `test_`。

- 不變式：INV-59（安靜的一輪；地點動作也適用）、INV-67（穩定雜湊；M5-core 做了 `stableUnit` 本身，組織文化與工資的落點由 `organization`、`occupation` 實作）。
- 測試：`tests/M5-core.test.ts`（驗收：`stableUnit` 的範圍、固定、分布、匯出；安靜的地點動作的四種情況與重播；測試模組的名稱）。

## 28. M5 白箱的核心修正：確認卡不做意圖解析、等待跨夜的睡眠（ADR 0043）

| 東西 | 檔案 | 說明 |
|---|---|---|
| 沒打字、只有介面指令的一輪不做意圖解析 | `pipeline/turn.ts`（`playTurn`） | `skip = opts.intent === false \|\| (!input && uiCommands.length > 0)`：輸入去頭尾空白後是空的、又有介面指令（確認卡的 `answer`、任何 `runTurn(s, '', { commands })`）時，和地點按鈕一樣跳過，`turn_started` 記 `intent: false`、`intent_parsed` 記 `skipped: true`，重新判定照樣不做。有打字照常解析；沒有介面指令的空輸入（開局、直接按送出）照常解析，由 I3 管（INV-71） |
| 意圖解析 I3 的最後一句 | `prompts/defaults.ts`、`prompts/promptset.ts` | 「玩家這一輪沒有輸入時，不推測玩家想做什麼，commands 給空陣列」；舊的 I3 進 `OLD_RULE_TEXTS` |
| `time_advanced` 的 `wait` | `modules/core/time.ts` | `wait` 推進的時間標 `{ minutes, wait: true }`：這段時間主角照常過日子。睡覺、移動、上班、穿衣、萃取的 `advance_time`、環境補的 5 分鐘都不標。要依「照常過日子的時間」結算作息的模組訂閱 `time_advanced`、只看標了 `wait` 的（INV-72） |
| 等待跨夜的睡眠 | `modules/common/body`（訂閱 `body.night_sleep`、`nightsWithin`、`sleepDelta(…, nights)`；資料 `sleep.nightHours`，預設 8） | 等待完整包含的夜晚（起床時刻之前 `nightHours` 小時到起床時刻）每晚照常睡一覺：一個 `slept { minutes, delta, nights, perNight }`、事實「夜裡照常睡了一覺（8 小時），精力 +X」或「每晚照常睡覺：睡了 N 晚（每晚 8 小時），精力 +X」；恢復量照睡覺的公式（貢獻點照當下收集），加減每晚都算；拿掉精疲力盡；引擎判定，不能撤銷（07 §2.2） |
| 意圖解析 I4 的後半 | `prompts/defaults.ts`、`prompts/promptset.ts` | 跨夜的睡眠由遊戲算（不另送睡覺）；等待不包含上班，玩家說照常上班時只等到下一次上班開始；上一版 I4 進 `OLD_RULE_TEXTS` |
| body 的萃取說明 | `modules/common/body/index.ts`（`EXTRACTION_TEXT`） | 判定摘要已經有「睡了 N 小時」「睡了一覺」「睡了 N 晚」時不再送 `record_sleep`、不補記恢復的精力 |
| 世界觀名詞的分層檢查 | `tests/layers.test.ts` | 固定清單加「星橋」「棉花糖」「方若瑜」「邵芷安」；另外從 `WORLDS` 的內建世界包收人物與主角的名字（兩字以上，不收別名） |

- 測試：`tests/M5-wb-core.test.ts`（M5-WB-02 的六種情況、I3／I4 的升級、跨夜睡眠的邊界：剛好包含、只包含一部分、`nightHours`、加減每晚都算、睡覺與萃取的時間不算、魔都迷途的 46 天）；介面 `ui/tests/e2e/wb-m5-bugs.spec.ts` 的 M5-WB-02 已是回歸測試。

## 29. M6 的掛點：玩家的話在參數裡、角標與 App 版面、最近正文的場景標記（ADR 0044，M6-core）

使用者決定（2026-12-21）：`dev/work/M6-overview.md` §8 的 D1–D15 全部照建議（D15：隔空往來那一輪的 `remote` 標籤不算不在場）。新欄位都是可選的；介面不改也能編譯。

遠端的場景（`SceneModeDef.remote`）與場景的輸入（`SceneModeDef.input`）在 2026-12-23 拿掉（ADR 0062）：現在是貢獻點 `remotePeople` 與 `turnFirst`，見 §40。

### 玩家的話在參數裡（`CommandHandler.input`；INV-73 的機制、INV-71 的例外）

- 建立 kernel 時：`input` 要是 `params` 的鍵、指令的來源要含 `ui`，否則 `KernelError`。
- `commandWords(s, commands)`（`pipeline/turn.ts`）：依順序，帶了 `input` 的指令、那個參數去頭尾空白後是非空字串的，用 `\n` 接起來。
- `playTurn`：`input = [commandWords(介面指令), 打的字]` 去掉空的、用 `\n` 接起來（在算 `skip`、發 `turn_started` 之前；M6 審查建議-1）。有話就不跳過意圖解析；`intent: false` 照舊跳過，輸入照舊是「打的字，沒有就帶的話」。`turn_started.input` 就是接好的那一句，重新判定原樣用（不再接）。
- 意圖解析的「已經排好」說明：排程的指令帶了話時多一句 `STAGED_WORDS_NOTE`（`pipeline/intent.ts`：話裡提到的約定、轉帳等照常產生指令；M6-WB-02）。重新判定照 `turn_started.commands` 算，結果相同。
- `runStaged`（`pipeline/panels.ts`）：沒有打字、排程裡有帶話的指令 → `runTurn(s, '', { commands })`（不傳 `intent: false`）；沒有帶話的照舊（標籤用「；」接起來、`intent: false`）。

### 面板角標與 App 版面（`PanelDef.badge`、`TabDef.layout`）

| 東西 | 檔案 | 說明 |
|---|---|---|
| `PanelDef.badge` → `PanelView.badge` | `kernel/types.ts`、`kernel/kernel.ts`（`Kernel.panels`） | 和 `render` 同一個唯讀範圍、面板有顯示才呼叫；正整數才寫 |
| `StatusTab.badge`、`PersonTab.badge` | `pipeline/panels.ts` | 這一頁遊戲面板（`StatusTab`）／那個人物的面板（`PersonTab`）的角標加總；0 時不寫 |
| `TabDef.layout`、`TabView.layout` | `world/types.ts`、`kernel/types.ts`、`kernel/kernel.ts`（`tabLayout`）、`world/pack.ts`（清理） | 只認 `'apps'`（M9p 起再加 `'device'`，§33）：模組宣告的照抄，世界包的 `tabs.defs` 可以加上；其他值清理時拿掉、合併時當成沒寫（不蓋掉模組宣告的） |

### 最近正文的場景標記

`recentUnits`（`pipeline/context.ts`）：這一輪的紀要（同一輪的最後一筆）的 `sceneMode` 不是一般正文時，第一行是 `SCENE_MARK(名稱, 名字)`：「〔名稱〕」；紀要有 `role: 'remote'`、沒有 `apart` 的人物標籤時「〔名稱：名字、名字〕」（舊存檔的隔空對話）。安靜的一輪照舊（「（系統紀錄）」）；其餘（「> 玩家的輸入」、正文）不變。意圖解析、正文、萃取的最近正文都是這個函式。

- 正文規則 N1（`prompts/defaults.ts`；M6 白箱重跑，2026-12-22）：判定摘要的「沒有發生的行動」（`renderBrief` 的標題，改標題要一起改 N1）寫成沒做成，原因照那一行給的理由，不另外編。N1 鎖定，`mergeRules` 一律還原成現在的預設，舊提示詞組自動升級，所以不列進 `OLD_RULE_TEXTS`。只用提示詞，沒有程式檢查。測試：`tests/prompts.test.ts`。
- 不加的（ADR 0044 §6）：回覆排程器、通知中心、場景模式的結構化輸出、紀要的 open → final。
- 不變式：INV-73 的機制部分；INV-71 加了例外。
- 測試：`tests/M6-core.test.ts`（`CommandHandler.input`、角標、版面、最近正文）、`tests/M6-core-edges.test.ts`（帶的話與打的字、萃取的人物標籤說明）。

## 30. M7 的掛點：玩家直接改資料、移除人物、更正提示、停用人物與資料警告（ADR 0046，M7-core）

使用者決定（2026-12-22）：玩家可以直接改資料，立刻生效、不花一輪、重生成也不退回；不做 `social`（ADR 0047）。`dev/work/M7-overview.md`。

### 立刻生效的指令（`CommandHandler.instant`、`runInstant`；INV-79）

```
介面 ──runInstant(s, { type, params })──→ Kernel.preview（來源 ui）──不行──→ { ok: false, reason }（狀態與日誌不變）
                                              └─可以──→ Kernel.atomic { resolve } ──→ 事件標 manual，記在目前這一輪
  做了改資料以外的事（輪次、時間、地點、場景、紀要、正文、確認請求變了；寫了事實、鉤子；送了後續指令）→ 全部退回並丟錯
```

- 建立 kernel 時：`instant` 的指令來源要含 `ui`；不能同時有 `judged`、`confirm`、`input`、`scenes`，否則 `KernelError`。
- 場景模式的指令清單（`SceneModeDef.commands`）不限制介面送的 `instant` 指令。
- 面板：指令是 `instant` 時 `PanelButtonView.instant` 是 `true`；`PanelButtonDef.ask.value` 是輸入框先填好的字。
- 變化面板：事件照樣寫 `summary`；`ChangeLine.manual` 標「你改的」，不能撤銷。玩家改寫過的那一條，AI 原本記下它的事件不能再撤銷（`fact_added`、`npc_noted`、`npc_created` 的 `canUndo`）。
- 紀要的事實與重要度不算 `manual` 的事件（`pipeline/bookkeep.ts`）。

### 手動修改屬於每個分支（`GameEvent.manual`；INV-79）

`lineageOf`（某個分支有哪些事件）＝這個分支自己的＋上層分支到分出點為止的＋**全部 `manual` 的事件**，依 `seq` 排。所以重生成、重新判定、切換版本、倒回之後都在，之後的事件照序號接著改。訂閱手動修改而產生的事件也標 `manual`。

- reducer 會在別的分支上執行，那裡的狀態可能不一樣。寫法的要求在 `CommandHandler.instant` 的說明：寫改完的值、對象不在時用 payload 的整條補上、刪除時不在就不做、id 用事件序號（各版本會各自建檔的由內容決定）、輪次與時間取 `earlier(事件的, 狀態現在的)`、不丟錯。
- 正文建檔的人物 id 由名字決定（`narrativeId`：`stableUnit(state.seed, 'npc:' + nameKey(名字))`；已經有人用時加 `_2`、`_3`）。兩個版本各自把同一個人建檔時 id 相同，人物、關係與之後任何模組的手動修改都對得上，reducer 不用另外找人。舊存檔的 id 照舊。
- 判定摘要在重生成時沿用存下來的，只有場景與在場的人照現在的狀態重算（`turn.ts` 的 `stageOf`）：玩家可能移除了其中的人。
- `runTurn` 的 `commands` 不收 `instant` 的指令（丟錯）。
- `rememberSnapshot`：最後一個事件是 `manual` 時不存快照（那個序號不只屬於一個分支）。
- `marksOf`（`pipeline/turn.ts`）的 `beforeSeq` 跳過 `manual` 的事件，不然改過資料之後，同一輪的舊版本會從 `turnVersions` 消失。

### 事實與人物的編輯

| 指令 | 事件 | 檔案 |
|---|---|---|
| `edit_fact`、`delete_fact` | `fact_edited { fact, before? }`、`fact_deleted { factId, text }` | `modules/core/facts.ts` |
| `edit_person`、`edit_note`、`delete_note` | `npc_edited`、`npc_note_edited`、`npc_note_deleted`（payload 都帶改完的整個人） | `modules/core/people/edit.ts` |
| `remove_person`、`restore_person` | `npc_dismissed`、`npc_restored` | `modules/core/people/edit.ts` |

- `modules/core/people/`：`index.ts`（模組、實體種類、檔案、記憶掛點）、`edit.ts`（玩家改的）、`data.ts`（兩邊共用的上限、`personActive`、`activeFacts`）。外面照舊從 `modules/core/people` import。
- 平常在哪裡（ADR 0078）：`edit_person` 的 `locationId`（空字串＝不固定）與 `schedule`（整份取代，空清單＝清空；`[{ locationId, days?, parts? }]`，`days` 是 `weekdayNames` 的索引，`parts` 是時段 id），有一項不對就整筆拒絕。介面用 `personRoutine(s, id)`（`pipeline/session.ts`）讀生效的那一份，模組用查詢 `core.people.usualPlace`。萃取寫的走 `CharacterMention.schedule` → `bookkeep.ts` 的 `recordSchedules` → 事件 `npc_schedule_set { npcId, schedule }`。
- 年齡：`typedAge`（整格是一個數字，可以帶「歲」）→ `checkAge`，看不懂或不合格就整筆拒絕（不是 `parseAge`／`adultAge` 的盡量讀、補成 18，那是萃取建檔用的）。
- 改名時舊的名字留在 `aliases`；玩家補的筆記重要度 `PLAYER_NOTE_IMPORTANCE`（4）。

### 移除人物（`NpcState.removed`；INV-80）

只標記，不刪資料。`personActive({ state, world }, id)`（查詢 `core.people.active`）是唯一的判斷：存在、而且沒有被移除。

| 地方 | 做法 |
|---|---|
| `npcKind.list`（給 AI 的名單、`core.people.find`、所有用名字找人的指令） | 不列 |
| `knownNpc`（在場、遠端、檔案）、記憶掛點 `people`、偶遇 | 用 `personActive` 過濾 |
| 查詢 `core.people.label` | 照樣回名字：契約、欠款、紀要都還顯示得出來 |
| 記帳（`pipeline/bookkeep.ts`） | 萃取寫了他（id，或沒有別人在用的名字、稱呼：`!nameInUse && removedNamed`）→ 那一筆與筆記都略過、警告一次；不重新建檔。還有別人叫這個名字時，標 `new` 也當成還在的那個人 |
| `create_npc` 的檢查 | 同一個判斷，擋下萃取直接送的指令 |
| 進行中的場景 | `remove_person` 擋參與者；`npc_dismissed` 的 reducer 遇到 `state.scene` 有他就結束場景（倒回、切換版本會走到；`scene` 唯一不經過 kernel 事件改變的地方） |
| 行事曆的提醒 | 資料與提醒不動，更正段最後一行說明（`GONE_NOTE`） |
| 人物筆記的整理（`mergeDue`） | 跳過 |

題材模組要讓一個人出現或列出來之前先問 `core.people.active`；只是要寫名字時用 `label`。

### 玩家更正過的資料（`pipeline/corrections.ts`；INV-81）

`correctionLines(s, since, ids)` 從 `manual` 的事件整理出「哪一句改成哪一句、哪一句拿掉了、誰改了名字、誰離開了」，不多存狀態；`correctionSections` 包成一段「玩家更正過的資料」。萃取分組時，筆記的 id 與「怎麼取代」（`replaces`）只給 `story` 那組，其他兩組和正文看到的一樣。

- 正文、萃取帶（`stateSections`，起點是 `recentFloor(s)`：舊的說法還在最近正文裡的那幾輪）；章節摘要與事實整理也帶（起點是這次要整理的第一輪）；意圖解析不帶。沒有改過時整段不出現。
- 同一條改了幾次只列最初與最後；自己補的又自己刪、改回原樣、舊的說法現在又成立的不列；改成的那一句已經被新的發展取代時，只列「拿掉了」。最多 `CORRECTIONS_MAX`（12）條、每一句 `CORRECTION_TEXT_MAX`（60）字；移除的人不看起點、一直列（最近移除的 12 位，帶其他稱呼）；主角或名單上還有人叫這個名字時不列。
- 「改成『新』」只寫到改完之後的下一輪（`e.turn >= state.turn - 1`，重來時相同），再之後只寫「拿掉了」：故事推翻新的那一句時，不說它還算數（M7-WB-01）。給萃取（`ids`）的筆記例外：一直寫 `改成 [f39]「新」`，第一行換成 `CORRECTIONS_IDS_NOTE`（說明怎麼寫 `replaces`）。
- 是提示詞，程式不比對、不擋萃取記回來（ADR 0019）。

### 停用內建人物、資料的警告（INV-82）

- `WorldPack.removeCharacters?: string[]`：`mergePacks` 依序疊加，每一包先加自己的人物、再拿掉自己列的；後面的包可以再加回來。`sanitizeWorldPack` 清理、`exportWorldPack` 照抄。
- `core.people.label` 在沒有這個人時回傳 `undefined`（以前回 id）；偶遇略過那一條，租約寫「房東」。
- `worldProblems(world, modules)`（`pipeline/session.ts`）：各模組 `checkData` 的結果，加上模組的名稱，給世界書畫面。`core.people` 的 `checkData` 檢查開局名單與人物的所在地。

- 題材模組的部分：`relations` 的 `set_relation`（`M7-relations`）、手機過濾移除的人（`M7-phone`）。
- 測試：`tests/M7-core.test.ts`、`tests/M7-core-prompt.test.ts`、`tests/M7-core-world.test.ts`、`tests/M7-relations.test.ts`、`tests/M7-phone.test.ts`、`tests/M7-fixes.test.ts`（審查與白箱之後的修正）。

### 每個存檔記住自己的角色名單（ADR 0073；INV-137）

- `saveGame(s)` 多一份 `characters: CharacterDef[]`（`s.world.characters`，照原本的順序）；`createSession({ ..., characters })` 拿它取代 `world.characters`，其他的世界資料照傳進來的 `world`。省略或不是清單（新遊戲、舊存檔）時用 `world` 的，下次 `saveGame` 就有。
- 讀進來的名單交給 `sanitizeWorldPack`，和世界包的角色同一套清理。
- **要世界包的角色一律從 `session.world`（模組是 `ctx.world`）拿**，不從介面的世界書 store 拿：store 是「現在啟用的」，只給世界書畫面與開新遊戲用。重建 session（世界書、提示詞改了）時也把 `saveGame` 的整份傳回去。完整世界（`kind: base`）也是每一局自己的：`stores/game.ts` 的 `worlds`，存檔多一欄同名（ADR 0076）；引擎只收到合併好的世界。
- 名單不在 `GameState`、事件、快照裡：一局之中不變，放進去每個快照與根狀態都會多一份。
- 測試：`tests/saved-cast.test.ts`；畫面流程 `ui/tests/e2e/saved-cast.spec.ts`。

**讀檔時查年齡**（ADR 0074，INV-1）：`createSession` 用 `savedAgeProblem(state, timeline)`（`pipeline/timeline.ts`）看目前的狀態、根，以及每個分支的 `npc_` 事件裡的 `npc.age`、`set.age`；有一個不合格就丟出「名字＋`checkAge` 的理由」。`stateAt` 重建完再查一次。

- **會把人寫進狀態的新事件**：型別以 `npc_` 開頭，整個人放在 `payload.npc`、改成的值放在 `payload.set`，讀檔時才看得到。
- `npc_` 事件的 `payload.npc` 只放整個人，不放 id（id 用 `npcId`），不然正常的存檔會被當成缺少年齡。

## 31. M8 的掛點：主角的身體部位、正在進行的改變、玩家的原話（ADR 0048，M8-core）

使用者決定（2026-12-22）：療程由正文驅動、部位慢慢改寫，改寫交給獨立的 AI 任務。核心只認得「部位」與「正在進行的改變」，不知道改變是療程還是別的。`dev/work/M8-overview.md` §3。

### 資料（`core/state.ts`）

```typescript
Protagonist { description; parts?: Partial<Record<BodyPartId, string>>; partWork?: BodyPartWork }
BodyPartWork {
  notes: { id, part, text, turn, time }[]   // 正文寫到、還沒改寫進部位的
  steps: Record<string, number>             // 每一筆正在進行的改變，寫到第幾格
  mine?: Record<string, { [部位]: number }>  // 玩家改過的部位：改的時候那一筆改變走到第幾格
  cleared?: BodyPartId[]                    // 玩家清空的部位：不再從描述抄回來（改了描述就清掉）
  seeded?: boolean                          // 描述已經抄進部位（玩家改了描述就清掉，再抄一次）
  last?: number                             // 上一次照依據改寫的輪次（只抄描述的那次不算）
}
```

- `BODY_PARTS`：十四個部位的名稱、每輪送不送（`always`）、關鍵詞、介面預設摺疊不摺疊。`bodyPartId(v)` 認 id 與中文名稱。
- **讀一律走 `partsOf(pc)`、`descriptionOf(pc)`**（`modules/core/people/parts.ts`）：舊存檔沒有 `parts`，讀的時候從描述裡「頭髮：…」這種行現算，不轉檔；第一次寫入時才存成真的，那時有標籤的行從 `description` 移到 `parts`。直接讀 `pc.description` 會看不到它們。
- 開局：`WorldPack.start.protagonist.parts`、`newGameFromWorld` 都經過 `cleanBodyParts`；不認得的鍵列在世界包的問題裡。

### 誰可以寫（INV-84）

| 寫法 | 指令／事件 | 說明 |
|---|---|---|
| 玩家直接改 | `edit_protagonist { description?, parts? }` → `protagonist_edited` | `ui`、`instant`（§30）。只寫有改的欄位、值是改完的整段；改到的部位還沒處理的依據一起丟掉；正在進行的改變走到第幾格寫進 payload 的 `seen`（每個分支都套得到），那一格不再改寫這個部位，之後新的一格照常。一筆改變的部位都是玩家寫的，就當成寫到那一格（`steps`） |
| 維護任務 | `protagonist_parts_updated { parts, steps, notes, seeded? }` | 只改得到這次有依據的部位；沒有要改的也記（沒有摘要） |
| 萃取（只能記依據） | `note_body_change { part, text }` → `body_change_noted` | 可撤銷，處理過就不行。玩家在這一輪之後改過的部位（改完重生成）不收，下一輪起照常 |

### 維護任務（`pipeline/maintain.ts` 的 `partsJob`；INV-85）

```
partsDue(state, bodyChanges(ctx))：只看上一輪以前的
  1. 某一筆改變的 step 大於 partWork.steps[key]（跳過幾格也只跑一次），而且還有部位不是玩家在這一格改過的（pendingParts）
  2. 有 notes，而且距離上一次改寫滿 PARTS_NOTE_GAP（5）輪，或累積 PARTS_NOTE_MAX（4）筆；沒有改寫過時不等
  3. 描述還沒抄過，而且有空著的部位（玩家清空的不算）：只抄進空著的
  都沒有 → 不呼叫 AI。反正要跑時，等著的 notes 一起處理
→ partsPrompt：現在、要更新的部位、（描述）、依據 [T1] [N1] [D]、暫時的狀態、PARTS_SPEC；不放正文、別的部位
→ parseParts：部位要在這次的清單上、from 至少一個對得上；其他略過並警告。沒有 parts 清單算失敗（進退避）
```

排在章節、已知事實之後，人物筆記之前，一樣算進 `UPKEEP_PER_TURN`。

### 貢獻點 `bodyChanges`

模組回傳一筆或一個清單，核心只看進度：

| 欄位 | 寫什麼 |
|---|---|
| `key` | 整個存檔裡不重複的鍵（例：卡的 id） |
| `parts` | 部位 id |
| `text` | 完成之後的樣子，一句話。前面的「完成之後的樣子：」由核心加 |
| `step` | 0（還看不出來）、1–3（四分之幾）、4（完成，`CHANGE_DONE`） |
| `line` | 給 AI 看的進度：「大約四分之一（第 15 天／約 60 天）」「完成」。未完成時「現在」由核心加 |
| `turn` | 成立的輪次：這一輪才成立的還可以撤銷，下一輪才處理 |

形狀不對的略過。寫到第幾格由核心記在 `ctx.state.protagonist.partWork.steps[key]`，模組可以讀，不能寫。

### 送給 AI 的

- 正文：`stateSections` 的主角那一段接 `partLines`（每輪送的、被提到的、正在變化的、有依據還沒改寫的）；還沒改寫的依據接在後面：「頭髮：及腰，黑。（剛改變：剪到耳下）」，改寫後消失，部位還空著時直接寫依據；有描述時前面加一句 `PARTS_FIRST_NOTE`。意圖解析沒有部位。
- 萃取：一行 `partsStatusLine`（寫過的、空著的，不給內容）＋`NOTE_BODY_CHANGE_HINT`，在事件的說明裡。
- 玩家改過外貌：「玩家更正過的資料」多一行 `LOOKS_LINE`，不列舊的那一句；給萃取的再接 `LOOKS_RECORD_NOTE`（照著寫到的樣子不是新的改變；萃取分組時只給 `look` 那組）。

### 查詢 `core.turn.said(文字)`

玩家這一輪的輸入裡有沒有這句話（去掉空白、標點、符號，全形與簡繁摺疊之後比）；一兩個字的要等於整句輸入。給「正文寫了主角答應，要附上玩家的原話」這類指令核對用；只比文字，不判斷意思，擋不住猶豫。沒有輸入的一輪、空的話都是否。

## 32. M8 的掛點：開局的勾選項目、開新局的補齊、模組請 AI 開一份清單、例行的行程（ADR 0049，M8-start）

都不知道「學生」「課程」，換一套世界觀照樣用。

### 開局的勾選項目（`world/start.ts`；INV-92、110、111）

世界資料 `start.options: StartOption[]`，一個項目疊一份開局資料，也可以從世界資料的一份清單挑幾個（`picks`）。

```typescript
applyStart(world, [{ id: 'student', picks: ['e1', 'e3'] }, { id: 'dorm' }], extra?): StartDef   // 純函式；都沒套用時就是 world.start
pickList(world, option)                                                                          // 給介面列可以挑的
startNumbers(start)                                                                              // 給介面列可以改的數字與目前的值
```

- 開新遊戲時把世界換成 `{ ...world, start: applyStart(world, 勾的) }`，**`newGameFromWorld` 與 `createSession` 都用這一份**（模組的初始值是建立 session 時從 `world.start` 讀的）。讀檔不需要。
- 依 `options` 的順序疊；`needs` 沒勾（或被略過）的略過；`picks` 省略時用資料的 `default`，只收清單上的。
- 描述、地點、人物是取代；`modules` 用 `mergeModuleData` 的規則，多一條「值是 `null` 就拿掉那個鍵」；拿到一個鍵都不剩，那個模組就當作沒有開局資料。
- 世界包的檢查（`world/pack.ts`）：沒有 `id`、`label`、`id` 重複、`needs` 不是排在前面的項目 → 略過那一項；`picks` 欄位不全 → 拿掉 `picks`。都列在世界包的問題裡。

**劇本、開場、可以改的數字**（M10-start；ADR 0057；INV-110～112）：劇本也是勾選項目，不另做一套資料。

| 欄位 | 說明 |
|---|---|
| `StartOption.scenario: { pitch }` | 介面畫成卡片。一次最多一個：勾了兩個以上只算 `options` 裡排在前面的，其餘連同它帶的一起略過。沒有 `pitch` 就當成一般的項目 |
| `StartOption.includes: string[]` | 連帶勾選：先展開（一層一層），再照 `options` 的順序疊，所以劇本自己的資料疊在最後；`needs` 照舊。要排在它前面、不能是另一個劇本，寫錯的那幾個拿掉。連帶的項目要挑的，照樣可以在 `chosen` 裡寫它的 `picks` |
| `StartDef.opening`、`StartOption.opening` | 給第一段正文的一兩句。玩家寫的（`extra.opening`）> 項目的 > 一般開局的；空白視為沒寫。存進 `GameState.opening`，之後不變 |
| `StartDef.numbers: { id, label, module, list, item, key, min, max }[]` | 玩家可以改的數字（`extra.numbers`：id → 數字）：寫到 `start.modules[module][list]` 裡 id 是 `item` 的那一筆的 `key`。疊完項目才寫；不是有限數字、超出範圍、對不到那一筆的略過，不丟錯 |

開場只在還沒有任何紀要時送給正文（`pipeline/narrate.ts`：「開場」一段，在「玩家這一輪的行動」前面），也算進掃描文字（寫到的地方帶得出世界書條目）。意圖解析、萃取、整理記憶不送。第一輪重生成、重新判定、倒回到第一輪之前都還在。

### 開新局的補齊（`GameModule.onNewGame(ctx)`；INV-94）

`initState` 只能寫自己的狀態。開局的狀態要用到別的模組時（例：把這一週的課排進行事曆），用 `onNewGame`：

- `createSession` 沒有收到 `timeline`、狀態也還沒有任何事件時跑一次（`Kernel.openGame`），在所有模組的 `initState` 之後、建立時間線的根之前。讀檔不跑。
- 執行方式和 tick 一樣：可以查詢、寫自己的事件、送後續指令。事件套用之後不留在日誌：它們是開局狀態的一部分，所以沒有第 0 輪的變化，重播從根開始就有。
- 沒有地方寫事實與鉤子；要讓正文知道的寫進提示詞片段。要能重複執行。

### 貢獻點 `upkeepJobs`（`pipeline/maintain.ts`；INV-91）

模組說「現在要一份清單」，核心在一輪最後用整理記憶的便宜模型去問，解析成 JSON 物件後交回模組自己的指令：

| 欄位 | 寫什麼 |
|---|---|
| `key` | 模組自己的鍵。工作的名稱是 `mod:<模組>:<key>`，失敗的次數照它記；換一份清單就換一個 `key`（例：第幾學期） |
| `label` | 警告裡給玩家看的名稱 |
| `input` | 給 AI 看的 `{ title, text }[]`。只送這些：沒有正文、記憶、狀態 |
| `spec` | 「要寫的」。一定要請它寫成一個 JSON 物件（最外層的鍵由這裡說明） |
| `role` | 這個工作自己的角色說明，可以用 `{{city}}`、`{{world}}`、`{{language}}`。沒寫就和整理記憶同一份 |
| `command`、`params` | 用 `{ ...params, result }` 送這個指令，來源 `system`；一定要是貢獻的模組自己登錄的，內容由它的 `validate` 檢查 |
| `once` | 失敗就不再試（模組自己有預設）；沒寫照 2、4、8 輪退避 |

- **什麼時候要寫 `role`**：整理記憶的那一份是記錄員（「只根據紀要」「過去式」「不預告」）。開清單、整理資料的工作不用寫；要想接下來的事、替別人出主意的工作要自己寫（例：`director`）。寫了就取代那一段前言，記錄員的四條規則（`RuleEntry.segments: ['records']` 的 S1、S2、S3、S5）也不放；用語的規則、玩家自己加的規則與文風、世界概述、輸出格式照舊。
- **貢獻就代表要送**：收到結果之後就不要再貢獻，不然每一輪都會請一次。
- 排在內建的工作之後，一樣算進 `UPKEEP_PER_TURN`，排不進的下一輪再送。
- 不是 JSON 物件、指令被拒絕、丟例外都算失敗：這個工作寫的全部退回，這一輪照樣完成。按停止不算失敗。成功＝指令寫了事件（事件的 `causedBy` 認得出是哪個工作）。
- 指令寫的判定結果與鉤子沒有人接（正文已經寫完了）；要讓玩家看到就寫在事件的 `summary`。

### 例行的行程（`add_calendar_entry` 的 `routine`；INV-91）

模組用後續指令送 `{ title, start, minutes, location?, ref, routine: true }`：

- 不提醒、沒有鉤子，所以不會讓安靜的一輪改寫正文；排入與模組自己取消都不進本輪變化、不寫判定結果。玩家或正文取消的照樣列出來，可以撤銷。
- 狀態欄逐筆只列今天與明天的，後天起到一週內的收成一行「一週內還有」（最多 `STATUS_ROUTINE_MAX` 筆，其餘寫還有幾筆）；給 AI 的行程、時間衝突、`calendar_entry_ended` 和一般的一樣。
- 重複的判斷只看同一個模組、同一個 `ref`、同一個開始時間：AI 先記了名稱差不多的，不影響模組排入。
- `start` 已經過了的照樣拒絕：一次跳到某一堂的中間時，那一堂要由模組自己算。
- AI 或玩家送的 `routine`、`ref` 沒有作用。

## 33. M9 的掛點（手機那一批）：裝置、App 的畫面、通知（ADR 0052，M9-core-device）

使用者決定（2026-12-23）：手機當介面樞紐。核心只認得「裝置」「App」「通知」，不認得手機；奇幻世界可以拿同一套做信匣（`testing/fixtures.ts` 的 `mailboxFixture` 就是）。全部只讀：**不存檔、不進提示詞、不多一個指令**（INV-104）。

```
TabDef.layout 'device'（模組或世界包）──→ 一支裝置；狀態欄不列這一頁
  直接放在這一頁的面板 ──→ 一個面板一個 App；有 PanelDef.apps 的照它給的，好幾個圖示
  別的分頁寫 app: { on: 裝置的分頁 } ──→ 那一整頁（群組、面板、按鈕）變成一個 App；狀態欄不列、工具列不放
  裝置沒有載入（或改回 'apps'）──→ app 當成沒寫，分頁自動留在狀態欄
貢獻點 notices、deviceOff ──→ 通知、不在手上
pipeline/device.ts：deviceViews（桌面）、deviceTab／appView（打開一個 App）、contactView（聯絡人頁）、whereIs（某個面板在哪）
```

| 東西 | 檔案 | 說明 |
|---|---|---|
| `TabDef.app`（`TabApp { on, title?, icon?, accent?, order?, group? }`）、`TabView.app` | `world/types.ts`、`world/pack.ts`（`tabAppOf`、`sanitizeTabs`）、`kernel/kernel.ts`（`tabLayout`） | 世界包寫了就整個取代。`TabView.app` 只有真的放得進去才寫（`on` 是載入的裝置分頁、自己不是裝置）。模組自己宣告的沒有 `on` → `KernelError`；世界包的沒有 `on` → 清理時拿掉並記問題（`tabs.defs[i].app`）。`dataProblems`：`on` 在目錄裡都沒有 → 問題；沒載入的模組宣告的 → 略過；認得但不是裝置、或自己就是裝置 → 問題 |
| `PanelDef.group`、`online`、`apps`、`app`、`jump`；`PanelRow.person` | `kernel/types.ts`、`kernel/device.ts` | 分頁不是裝置版面時都沒有作用。`group: 'dock'`＝底列；`online`＝不在手上時不能打開（只看直接放在裝置分頁的面板）；`apps`＝好幾個圖示（鍵重複的略過）；`app(ctx, at)`＝自己的畫面，有它時 `render` 可以回傳 null；`jump`＝人物面板在聯絡人頁變成一顆按鈕 |
| `AppView`、`AppBlock`、`AppButton`、`AppAt`…… | `kernel/device.ts` | 畫面只是資料，沒有任何一種區塊為某個模組做。標 A 的（`cards`、`post`、`profile`、`gauge`、`numbers`、`form`；按鈕的 `app`、`quiet`）型別先定好，M9a 起才用 |
| `Kernel.appView` | `kernel/kernel.ts` | 沒有 `app` 的面板回傳一塊 `sections`，所以介面打開 App 只有一條路。走一遍找按鈕：指令沒載入、不開放給介面、`go` 沒有 `to`、送 `instant` 的指令 → `KernelError`；灰掉的理由用 `preview` 填，和面板按鈕、送出時的理由相同（INV-26）；要玩家先填的（`ask`、`send`、表單的 `submit`）只看場景模式 |
| `chatLines(body, names, live?)` | `kernel/device.ts` | 把正文切成對話的一行一行。模組整理過去的對話、介面在串流時（`live: true`）用同一個函式，寫完時兩邊一樣 |
| `Kernel.panelIcons`、`panelJumps`、`tabOf`、`groupPanel` | `kernel/kernel.ts` | 給 `pipeline/device.ts` 用；介面不直接呼叫 |
| `tabContents` | `pipeline/panels.ts` | 每一頁的內容（含裝置與放進去的）；`statusTabs` 拿掉裝置那些。`personTabs` 不受影響，也不寫 `app` |

貢獻點：

| 點 | 值 | 收集者 | 說明 |
|---|---|---|---|
| `notices(ctx)` | `Notice[]`：`{ id, app, title, text, at, to? }` | `deviceViews` | 即時算：還成立就在。`id` 由內容決定（介面靠它知道哪些跳過橫幅）。`app` 寫面板、面板:鍵、分頁或群組的 id。同 id 留第一則；找不到 App、那個 App 現在打不開的不列；一支裝置最多 20 則 |
| `deviceOff(ctx, 裝置的分頁 id)` | 理由（文字）或 null | `deviceViews`、`appView` | 取第一個有字的。只擋 `online` 的 App：灰掉、打不開、角標不進總數、不跳通知；其他照常 |

- 立刻跑一輪不需要新的入口：`runStaged(s, '', [...已經排好的, 這一個], cb)`；指令有 `CommandHandler.input` 時，那句話就是這一輪的輸入（INV-73）。
- 不變式：INV-104。測試：`tests/M9-core-device.test.ts`、`tests/smoke/main.test.ts`。

## 34. M9 的掛點（社群那一批）：旁人的聲音、App 動作、收起裝置、替玩家填好的表（ADR 0052、0059，M9-core A）

一輪之外多了兩件可以做的事：請便宜的 AI 寫一批短的字，與主角在 App 裡的小動作。兩件都**不改輪次、時間、地點、場景、紀要、正文**（INV-98）；沒有模組用到時，提示詞、事件、存檔一字不差。`testing/fixtures.ts` 的 `boardFixture`（布告欄）用到全部。

```
玩家打開一頁 ──→ runCrowd(s, id, 參數, { onItem, signal })
  CrowdDef.build（唯讀）：要寫什麼、資料、最多幾則、引擎自己排的 ──→ null＝都寫過了，不呼叫
  AI 任務 crowd（不思考），一行一個 JSON ──→ 收到一行 → parse → onItem（crowdCard 變成一張卡、一則留言、一個氣泡）
  寫完 ──→ CrowdDef.save：自己模組的 unlisted 指令，走 runInstant（manual，每個分支都有）
  失敗、服務拒答、一則都讀不懂 ──→ 有 fallback 就用；沒有就 source 'none'、什麼都不存：介面顯示 reason，同樣的參數再叫一次就是「再試一次」
玩家按 App 的按鈕（指令標 app）──→ runInstant：立刻生效；後續指令只能是 afterApp 的（花錢、記事實），錢不夠整個退回
收起裝置 ──→ leaveDevice(s, 那個分頁)：放在裡面的面板（PanelDef.leave）要不要排一件事進下一輪
一輪開始（runTurn、regenerateTurn、rejudgeTurn）──→ 還在寫的先停下，寫完整的幾則照存，再開始
```

| 東西 | 檔案 | 說明 |
|---|---|---|
| 任務 `crowd` | `prompts/types.ts`、`prompts/defaults.ts`、`ai/router.ts` | 沒有設定路由時用萃取的；預設 `effort: 'off'`（不思考：照 `low` 時第一則要 9.5 秒，關掉 1.3 秒）、`maxTokens` 4000。世界書條目要自己選 `crowd` 才送，最多 `CROWD_LORE_TOKENS` |
| `effort: 'off'` | `ai/types.ts`、`ai/anthropic.ts`；ui `providerInfo.ts` | 只有 Claude 認得：Haiku 5.5 送 `thinking: disabled`，關不掉的送 `low`。其他服務照來源原本的設定 |
| `TaskPrompt.preambles` | `prompts/types.ts`、`promptset.ts`、`compose.ts` | 同一個任務的另外幾種角色說明；`crowd` 有 `judge`、`chat`、`person`。舊的提示詞組讀進來時補上 |
| `CrowdDef` | `kernel/types.ts` | `kind`：`voice` 旁人寫的東西（說明在前、資料在後）、`judge` 看資料給一行判斷、`chat` 你一言我一語、`person` 某一個認識的人自己的話（都是資料在前、說明在後）。`by: 'narration'`：用正文的模型寫，一律不思考（認識的人要像本人；ADR 0062 §11）；省略用 `crowd` 的。`judge` 與 `single`：第一個非空白行不是 JSON 就整個不要（拒絕的說明後面常附一行改寫過的假答案）。`fixed`：引擎自己排的，AI 寫得少、失敗時也一定都在 |
| `runCrowd`、`crowdCard`、`LineReader` | `pipeline/crowd.ts` | 不丟 AI 的錯、不自動重試；`reason` 平常是簡短中文，服務拒答時是服務回傳的原文，模型沒照格式、只說了一段話時就是那段話（§35）。結尾多寫逗號或引號的一行修好再讀。同時最多 `CROWD_MAX`（2）批，多的排隊；同一個 id、相同參數的接著收同一批。模組給的一則有 `id` 時，同一批裡重複的不收。一輪進行中呼叫丟 `Error`；模組的 `parse` 丟的錯照樣往外丟 |
| `CommandHandler.app`、`afterApp` | `kernel/types.ts`、`kernel/kernel.ts`、`pipeline/changes.ts` | 限制同 `instant`（來源要含 `ui`；沒有 `judged`、`confirm`、`input`、`scenes`；事件遵守套到每個分支的四條）；擲骰丟錯，要運氣用 `stableUnit`。介面送的才立刻生效，意圖解析、萃取送的照一般指令。現在標 `afterApp` 的：`economy` 的 `spend` 與 `charge`（到了大額門檻也不能停下來問的用 `charge`，自己先問過 `canPay`；例：直播間送禮）、`core.facts` 的 `edit_fact`（主角看到一則消息按「記下來」）、`core.people` 的 `create_npc`、`phone` 的 `add_contact` 與 `send_message`（回一封陌生人的信） |
| `AppTo { app?, …AppAt }`、`linkApps` | `kernel/device.ts`、`pipeline/device.ts` | 按鈕的 `to`、列與卡片的 `open` 可以指到**另一個** App（面板、面板:鍵、分頁的 id）；換成桌面上的 id。那裡沒有或打不開時：按鈕灰掉並寫理由，列與卡片拿掉 `open` |
| `PanelDef.leave`、`leaveDevice` | `kernel/types.ts`、`pipeline/device.ts` | 介面把它當成排好的小標籤，同一個面板只留最新的，可以拿掉。問的是放在那個裝置的每個面板，不管有沒有打開：花了多少時間由模組自己記 |
| `AppCard.keep` | `kernel/device.ts` | 還沒存進這一局的卡片：介面對它做任何事之前先送這個指令（要標 `app`），成功了再做；它的按鈕不試算。存過的沒有這一欄 |
| 按鈕 `run: 'edit'`、`ChatRound.buttons` | `kernel/device.ts` | App 裡玩家直接改資料的按鈕（指令標 `instant`，例：改名、刪除）：和面板上的一樣，介面打開「編輯」才顯示、`runInstant` 立刻生效；其他 `run` 不能送 `instant` 的指令 |
| `runQuiet` | `pipeline/panels.ts` | 按鈕 `run: 'quiet'`：立刻跑安靜的一輪，只有這一個指令 |
| 查詢 `core.people.parts` | `modules/core/people` | 主角身體各部位的文字（`{ id, name, text }[]`，有寫的才有、依固定順序）。別的模組要描述她的樣子時用（模組之間不能直接 import `partsOf`） |
| 查詢 `core.turn.mentions(字詞[])` | `modules/core/turn.ts` | 這一輪提到任何一個嗎：玩家的話，加上這一輪已經寫好的正文（萃取時才有）。提示詞片段用它決定送不送，平常不提就一個字都不加；英數字的詞要是完整的一個詞（kernel 的 `hasWord(文字, 字詞)`：「X」不會在「XL」裡認到）；給萃取的指令同時要標 `unlisted`，用法寫在那個片段裡，不然它會一直列在「可用指令」 |

- **素材原則**（使用者 2026-12-23）：給 AI 的東西不因為可能被拒答而縮減，也不放繞過拒答的提示詞。說明用途、附上年齡是多給資料。真的被拒答時照 §35。
- 不變式：INV-98。測試：`tests/M9-core-a.test.ts`、`tests/smoke/main.test.ts`。

## 35. 拒答：原樣呈現，不換模型（使用者 2026-12-23）

使用者：「如果模型正文拒答，那我們直接呈現在日誌上就好，如果模型回傳錯誤拒答，那我們就判別為錯誤，直接呈現錯誤內容，不用加工，不用自動切模型。」

| 情形 | 做法 |
|---|---|
| 服務回傳的拒答：Anthropic 的 `stop_reason: refusal`、OpenAI 相容的 `finish_reason: content_filter` 或放在 `refusal` 欄位的話、Gemini 的 `blockReason` 與被擋下來的 `finishReason`、訊息裡寫明內容過濾的 HTTP 錯誤 | 各服務的實作丟 `AiRefusal`（`ai/errors.ts`），訊息是服務給的欄位，有什麼寫什麼：`stop_reason: refusal · category: … · explanation: …`。`errorBrief` 原樣回傳，不翻譯、不包裝、不建議 |
| 模型寫在正文裡的拒答 | 就是正文：照原文進日誌，不偵測、不改寫、不加警告 |
| 該回 JSON 的任務只說了一段話 | `withWords`（`ai/json.ts`）：原本的警告後面接那段話的原文 |

被拒答的是哪一種呼叫，決定影響多大（和其他 AI 錯誤走同一條路）：

| 呼叫 | 結果 |
|---|---|
| 正文、意圖解析 | 這一輪不成立，狀態還原；已經串流出來的半段不留；玩家打的字還在輸入框 |
| 萃取 | 正文照留，警告「萃取失敗：〈原文〉」；玩家可以「再記一次」（§36），又失敗時丟出原文、原狀不變 |
| 整理記憶、模組請 AI 開的清單 | 警告「〈工作〉失敗：〈原文〉（N 輪後再試）」，照樣退避 |
| 旁人的聲音 | `CrowdResult.reason` 是原文；有 `fallback` 的（判斷類）用引擎的數字，`reason` 照樣給 |
| 場景的側欄 | 正文與這一輪照留；`NarrativeSide.reason` 是原文（存進那一輪），玩家可以再試一次（§37） |

- 沒有自動換模型：`ModelSource.fallback` 與服務端備援的標頭都拿掉了；舊設定檔裡有那個欄位時略過。`ROUTE_FALLBACK` 是另一回事（沒有設定的任務沿用哪一個任務的設定）。
- `AiRouter.chat` 有一道保險：自己注入的服務只回 `stopReason` 是 `refusal`、`content_filter` 時也丟 `AiRefusal`。`ChatResult` 不會帶著拒答回來。
- 測試需要避開拒答時，那一段提示詞只存在測試腳本（`dev/test-harness.md` §4.1）。
- 不變式：INV-121。測試：`tests/ai-refusal.test.ts`。

## 36. 再記一次：正文不變，只重跑萃取（ADR 0060）

最新一輪沒記到（萃取失敗、拒答、讀不出來），或記得不對時，玩家按「再記一次」。

```
narration_written { entry }、side_written（有側欄的那幾輪，§37）   ← forkAt(…, 'reextract')；branch.versionId ＝ 這一版正文
（玩家在這一輪之後手動改過的：每個分支都有，INV-79）
extraction_parsed { … }、萃取的事件、record_written、整理記憶      ← 重新跑的
（restates 的事件：新的記錄動到玩家改過的地方，照玩家改的再寫一次）
```

- 判定、擲骰、正文、`versionId` 是同一批事件；原本那份記錄造成的一切（錢、關係、事實、紀要、人物、確認請求、整理記憶、撤銷過的）都不在新的分支上，所以不會記兩次。它們留在日誌裡，介面回不去。
- `recordTurn`（`pipeline/turn.ts`）是一輪與再記一次共用的後半段，沒有另一套。萃取的提示詞和第一次相同（玩家改過的資料除外）。
- **沒記到就整個不算**：請求失敗、拒答、不是 JSON、整份都是空的，拆成幾個請求時任何一個沒記到。丟出原本的錯誤，狀態與分支和按之前一樣（§35：不加工）。按停止也是。
- `reextractState(s)` → `{ can, reason?, missed }`：`reason` 是灰掉的理由；`missed` 是最新一輪沒有記到（從事件日誌看，讀檔後還在），介面在那一輪底下多一顆按鈕。只有最新一輪可以。
- 不是新的版本：`turnVersions` 不多一列，`branchId` 指到那一版最新的一份記錄，`switchVersion` 切回來也是它。
- `TurnResult.prompts.narration` 是空的（沒有送正文）；`onStage` 只有 `extraction`、`bookkeeping`、`memory`（到期時）。
- 萃取之後引擎才判定的事（時間推進之後的 `tick`）會重跑，和重生成相同。

玩家在這一輪之後做過的事（`pipeline/restate.ts`，不認得任何模組，只比「套用之後狀態有沒有變」）：

| 做過的事 | 結果 |
|---|---|
| 直接改過、刪過的資料 | 都在。新的記錄又動到同一處時，照玩家改的再寫一次（事件標 `restates`、非 `manual`、只屬於這個分支、不引起訂閱），警告「你改過的照你改的留著：…」；沒動到就不提。變化面板照樣標「你改的」，不重複列 |
| 改在原本那份記錄新增的東西上 | 模組用 payload 的整條補回來（`CommandHandler.instant` 的規則），不會不見，也不會變成兩個；模組沒有補的，警告「你改在原本那份記錄上的，重新記之後對不上，要的話再改一次：…」 |
| App 裡的小動作、寫好的字 | 都在，花掉的錢不會多扣 |
| 撤銷過的變化 | 跟著原本那份記錄退回；新的又記了一模一樣的，警告「你撤銷過的又記了一次，不要的話可以再撤銷：…」 |

- 重生成正文不走這一段：正文換了，後面的發展蓋過先前改的，照舊。
- 模組的規則（`CommandHandler.instant` 的說明）：先找 id、再找改之前的名字；刪除也帶名字；補上時不帶「已經付過」的記號；事件要有 `summary`。萃取會建檔、玩家又能改的東西都要照這樣寫，範例 `treatment_edited`、`treatment_deleted`。
- 不變式：INV-122。測試：`tests/M9-reextract.test.ts`。

## 37. 場景的側欄、場景自己的畫面（ADR 0051，M9-core B）

一種場景可以有自己的畫面（旁邊一塊、上面一條），而且正文旁邊有別人在說話、打字。核心不知道那是什麼場景；測試模組的例子是在布告欄前說書（`boardFixture` 的 `test_tale`）。沒有場景用到時，提示詞、事件、存檔一字不差。

```
narration_written
  ├─ 萃取（和現在一樣）
  └─ writeSide：SceneModeDef.side 那一種字（CrowdDef），params = { brief, body } ──→ 收到一則 → onSide
兩個都結束 → side_written { versionId, lines, pace, source, reason? }（併進這一版的 NarrativeEntry.side）→ extraction_parsed → …
```

### 側欄（`pipeline/side.ts`；INV-100）

| 東西 | 說明 |
|---|---|
| `SceneModeDef.side` | 一種旁人的聲音的 id。登記時檢查：那一種要載入了，而且沒有 `save`（它不走 `runCrowd`，結果屬於這一輪） |
| 哪一輪有 | 進行中的場景有 `side`；沒有時看這一輪剛離開的那一個。`CrowdDef.build` 回 null＝這一輪沒有。安靜的一輪、再記一次不寫 |
| `NarrativeEntry.side`：`NarrativeSide { lines, pace, source, reason? }` | 屬於那一版正文：重生成、重新判定換新的，切換版本換回來，倒回就沒有。不進記憶、紀要、「最近的正文」；萃取看不到。模組要用時自己讀：寫正文的片段裡上一段是 `narrative.at(-1)?.side`；`build` 裡這一輪已經寫好了，上一段是 `narrative.at(-2)?.side` |
| `SideLine` | `who`、`text`、`kind?`（`gift` 送東西、`event` 系統訊息、`host` 主角以外的主持人、`me` 主角）、`amount?`（顯示的字）、`value?`（數字，讓畫面跟著加）、`regular?`、`hot?`。**`gift`、`event`、`amount`、`value` 只有引擎排的有**：AI 寫了就拿掉或略過 |
| 引擎排的（`CrowdBrief.fixed`） | 全部出現、各剛好一次，不管 AI 寫了幾則、失敗或被停下 |
| `CrowdBrief.pace` | 0–1，有多熱鬧；省略是 0.5。只決定跳出來的快慢 |
| `source` | `ai`；`none`：沒寫出來，`lines` 只有引擎排的，`reason` 是原因（拒答是原文，最多 `SIDE_REASON_MAX` 字；全文在 `TurnResult.errors`）；`fallback`：玩家關掉了這種 AI（`SessionOptions.side: false`），用模組準備的句子。寫到一半斷掉是 `ai` 加 `reason` |
| 失敗 | 不影響這一輪、沒有警告、不補通用的句子、不自動重試。模組寫錯也是：讀壞的一行只丟那一行 |
| `rerunSide(s, { onSide, signal })` | 最新一輪是 `none` 時再要一次：材料是正文剛寫好的那一刻的狀態，所以引擎排的、給 AI 的字和第一次相同。寫出來才存（`side_written` 標 `manual`，每個分支都有，照版本 id 找，那一版不在的分支略過）；又沒寫出來就維持原樣、回傳這次的原因。`onSide` 從 AI 寫出第一則才開始送。一輪進行中丟錯；一輪開始時先收好；同時按兩次只送一次 |
| `releaseOffsets(lines, pace, seed)` | 每一則相對第一則幾毫秒後出現：種子（版本 id）相同就相同，一直往後，最長 `SIDE_SPAN_MAX`。串流時收到一則就整份再算一次；重新整理後不用跳，直接全部顯示 |

- 不存「什麼時候跳出來」：同一份 `lines` 加種子算得出來。
- 再記一次的分出點是這一輪自己寫的 `side_written`（沒有時是 `narration_written`），所以不重寫、不多花一次。
- 金鑰、模型、思考強度照任務 `crowd` 的設定；提示詞在 `TurnResult.prompts.side`。

### 場景自己的畫面（`SceneModeDef.view`；`sceneView(s)`）

`view(ctx)` 回傳 `SceneScreen` 或 null，和 App 的畫面同一套零件：`title`、`stats`（一格一個數字；`from` 是上一段的，`by: 'lines'` 是跟著側欄帶 `value` 的那幾則往上加）、`segments`（每一輪正文上面的分隔線）、`gauge`、`progress`、`pic`、`lines`（這一輪寫完之後玩家自己加的，接在側欄後面）、`rows`、`cards`、`chips`（點了把一句話放進輸入框）、`buttons`、`tools`、`placeholder`。

- 唯讀：不能擲骰、不能寫事件；回傳複本。按鈕照送出時的規則試算，灰掉的理由和真的送出時相同（INV-44）；按鈕的寫法錯了丟 `Error`。
- `sceneView(s)` 多給 `mode`、`turn`（從哪一輪開始）。剛離開場景的那一輪還有一次，標 `over: true`：模組在那時回結算；下一輪就是 null。
- 不是另一個頁面：主畫面在有它的時候換樣子，正文還是同一份。

不變式：INV-100。測試：`tests/M9-core-b.test.ts`、`tests/smoke/main.test.ts`。

## 38. 執行前請玩家挑做法、萃取的先執行（ADR 0056，M10-choice）

一個指令可以在執行前請玩家挑「怎麼做」：畫面停在正文之前，挑完同一輪接著寫。核心不知道那是什麼指令；沒有指令用到時，提示詞、事件、存檔一字不差。

```
介面送的 ──→ 問 ──→ turn_started { commands：挑好的, sent?：玩家當初送的 }
意圖解析 ──→ 問 ──→ intent_parsed { commands：挑好的 } ──→ 判定 ──→ 正文 ……
```

| 東西 | 檔案 | 說明 |
|---|---|---|
| `CommandHandler.choose(ctx, cmd)` → `ChoiceDraft` 或 null | `kernel/types.ts` | 唯讀。null＝不用問（例：對象不對，留給 `validate` 拒絕）。來源要含 ui 或 intent，不能和 `instant`、`app` 同時有（建立 kernel 時檢查）。看到的是輪到這個指令時的狀態：前面還有別的指令時先試跑（下面） |
| `ChoiceDraft` | 同上 | `title`、`text?`、`options: { id, label, hint?, params }[]`、`preset?`、`field?`（一格可以改的數字）、`none: { label, note }`。字給玩家看；`none.note` 給正文 |
| `TurnCallbacks.onChoice(draft)` → `{ option, field? }` 或 null | `pipeline/choice.ts` | 介面給的。null＝先不要；`field` 沒寫、不是數字＝空白，拿掉那個參數。沒有給 `onChoice` 時當成先不要，多一條警告 |
| `onStage('choice')` | `pipeline/turn.ts` | 真的要問時才有：介面送的在 `intent` 之前，意圖解析的在它之後 |
| `Command.chosen` | `core/types.ts` | 玩家挑過了，挑的已經併進 `params`。只由管線設定，AI 與介面寫的不算 |
| `Kernel.choice(ctx, cmd)` | `kernel/kernel.ts` | 給選項；來源不對、場景模式不開放時是 null |
| `Kernel.trial(s, fn)` | 同上 | 試跑：`fn` 做的一切（狀態、事件、擲骰與後續指令的計數）都退回，只留回傳值 |

- **沒有挑就不執行**（INV-116）：管線把它拿掉；問的時候還不用問、執行時變成要問了，kernel 也拒絕。`none.note` 放進判定摘要的「沒有發生的行動」，其他指令照做，正文照一般寫。
- 只問介面與意圖解析送的。系統、萃取、導演送的不問，也不擋：要不要接受由 `sources` 與 `validate` 決定。
- **前面還有別的指令時**（「回到合租房，隔天晚上我們……」：先移動、再等待，然後才是要挑的）：先試跑前面的（介面送的也算），照那時的狀態看要不要問、問什麼，再全部退回，挑完才真的判定（AI-73）。前面的沒做成、人還是不在，就不問，照舊由 `validate` 拒絕；前面的中途停了下來（`carry_on` 停在約好的事之前；`resolveCommands` 回傳的 `stopped`）也不問，這一輪輪不到它。
- 一輪最多問一次（兩邊合起來算）。同一種指令送了兩次當作同一件事；別種的拿掉，告訴正文這一輪還沒有輪到，並警告。
- 重播、重生成正文、切換版本、存讀檔都不再問。重新判定從 `sent` 與玩家的話重來，會再問一次；先前挑的不會留在參數裡。
- 等的時候按停止：整輪還原，介面不用結束那個 Promise。等的時候和等 AI 時一樣，介面不讓玩家做別的事。
- `choose` 丟錯、選項是空的或 id 重複：當成沒有發生，原文進 `TurnResult.errors`。
- 和確認卡（`confirm`）各管各的：先挑，話有歧義時再出確認卡，確認之後照挑的執行。
- `npm run play` 會列出選項，打數字。

**萃取的先執行**（`CommandHandler.early`）：萃取送的一批指令裡，標了的在地點之後、其餘之前執行，其餘順序不變，`extraction_parsed` 存的順序照原本的。用在「這件事成了，由引擎記」的指令：同一批裡別的模組的指令要先知道這件事，才不會再記一次。只排萃取寫的，不排引擎自己加的（地點、時間），也不影響其他來源。

不變式：INV-116。測試：`tests/M10-choice.test.ts`。

## 39. 照常過幾天（M10-routine）

玩家按「照常過 n 天」（1–14）：一天一輪安靜的回合（§26），該上班、上課、睡覺都照算，不叫正文與萃取；有事就停下來，那一輪照常寫正文。換一套世界觀照樣用得上（練功、值勤、採集）。一天怎麼排在 `pipeline/dayplan.ts`，按鈕（`routine.ts`）與打字（`carry_on`，下面）共用。

```
routineClashes(s, days)        開始之前：這幾天有沒有不同類的事撞在一起（沒有就不必問玩家）
runRoutine(s, { days, first?, onDay, …callbacks })
  每一天：onDay(n) → planDay：收集貢獻點 routine → first 的那一類優先，別類讓開
        → 照開始的時間排、補上路程（move）與等待（wait）
        → runTurn(s, '照常過一天', { commands, intent: false, quiet: true })
        → 不是安靜的：停，stopped 寫理由
```

### 貢獻點 `routine`

唯讀。參數是 `from: { time, place }`（這一天從幾點、在哪裡開始），一次只看接下來的一天。`from.time` 晚於現在時是 `routineClashes` 往後看：到時才知道的（精力）當作沒問題。形狀不對的略過。

| 欄位 | 說明 |
|---|---|
| `start`、`end` | 做這件事的時間，不含路程，不早於 `from.time`。從 `from.place` 過去已經晚了、還做得成的，寫到得了的時間 |
| `label` | 給人看的名稱；沒去成時列在 `missed` |
| `commands` | 依序送的指令（介面來源，照一般的規則判定） |
| `place?` | 在哪裡做（地點 id）。路程由管線補（`routeBetween`，`modules/core` 匯出） |
| `last?: true` | 一天在這一步結束（睡到隔天）：先到那個地方，再等到 `start`。在它的 `start` 之後才開始的事不算這一天（`late` 的除外）。沒有人給時，一天是 24 小時 |
| `late?: true` | 夜裡的事：可以在 `last` 那一步的 `start` 之後才開始。做完才睡，睡滿同樣的時數；隔天從醒來的時間接著排（ADR 0063） |
| `kind?` | `{ id, name }` 類別：撞在一起時玩家選哪一類優先。id 與名稱都由貢獻的模組給，核心不認得；`name` 接在「先」後面要通順（先上課） |
| `shorten?(start, end)` | 可以只做一部分的才有：給一段已經扣掉路程的空檔，回傳做得成的 `{ start, end, commands }`，做不成是 null。`last` 那一步也可以有：到某時就得起來時用 |

- **做不了的不要給**（精力不夠、還沒開門）：給了被拒絕，這一天就停在那裡，再按一次又停在同一個地方。
- **被狀態擋住的照給**，由管線看貢獻點 `routineBlocks`（`{ commands, until }`）：擋住的事那天不做，記進 `missed`，不停下來。擋住 `move` 時哪裡都去不了：在原地過、在原地睡；能走了才出門，已經晚了的做剩下的（有 `shorten` 的用它），睡前還走不了就再睡一晚。留置十幾天照樣一天一輪過完。
- 要玩家挑做法的指令（`choose`，§38）也不要給：沒有挑就不執行，每天都會為它停。
- 撞在一起時留先開始的（玩家選了哪一類優先時見下一節）；前一件事結束了才開始、只是路上會遲到的照樣去。
- 現在的貢獻者：`occupation` 一份工作一天一班，從工作地點開門起（最早 9:00）一班那麼長、最晚到關門，已經過了一部分的上剩下的整點，自己有動詞的工作（開播）不自動做；`courses` 有固定時段、還沒上過、沒停掉的每一堂；`body` 回住處睡 `nightHours` 小時，已經是半夜時睡到起床時間為止那麼久。

### 撞在一起時讓玩家選（使用者決定 2026-12-23）

- `routineClashes(s, days)` → `{ kinds, clashes }`：`clashes` 每筆是第幾天（`day`）與撞在一起的兩件（`steps`，依開始時間），`kinds` 是撞到的類別。只算**不同類、時間重疊**的；同一類自己撞的、只是路上會遲到的不算。唯讀、不擲骰，一天一天接著排，照現在的資料往後看：途中才變的（換工作、停課、累倒）看不到。
- `RoutineOptions.first`（類別的 id）：那一類的照去；和它重疊的別類，有 `shorten` 的縮到**最長的一段空檔**（前後都扣掉路程；一樣長取早的），縮不成或不能縮的整件不做，列進 `missed`。班只上整點，薪水照實際的時數。
- 沒給 `first`、沒有那一類、或那天沒有撞：照原本的（先開始的）。同一類自己撞在一起的也是。
- 選了什麼由介面記住（不進存檔、不進事件）；那一輪的指令已經是排好的，重新判定、重播不用再問。

### 停在約好的事之前（貢獻點 `routineDates`，ADR 0066）

唯讀、沒有參數，值是 `{ start, end, at, label, place? }`：約好的事，去不去由玩家決定。那一天只排到 `at`（行事曆是提醒的時間），路遠的提早到從現在的地方與住處都趕得上；`at` 已經過了就排到 `start`。做到一半就到那時的，有 `shorten` 的做到那時，其他的不去、列進 `missed`。名稱裡有某一步的類別名稱、時間又重疊的（AI 也把上班記了一筆）當作同一件事，不停。

`planDay` 回傳 `due`（那件事的名稱）。按鈕在那一天做完之後停：有鉤子（提醒）時照舊寫正文，沒有時 `stopped` 是「快到約好的事了（……）」。`routineClashes` 也只往後看到那時。

### 打字說照常過到某時（`carry_on`，ADR 0066）

意圖解析送 `carry_on { until }`（寫法和 `wait` 的 `until` 一樣）。指令只檢查時間、在 `Resolution.carryOn` 放要過到什麼時候；`resolveCommands` 判定完這個指令就跑 `carryOn(s, until, from, out)`：

- **都在這一輪裡**：一天一天 `planDay(s, undefined, 現在, until)`，步驟用介面來源判定，一天做完跑一次 `tick`。所以倒回、重新判定、重播、重生成正文都和一般的一輪一樣。帳目和按鈕過同樣的天數相同。
- 事實一天一行；等了多久、走了哪段路不寫；沒去成的寫在那一天。
- 過到了才做後面的指令。沒過到（約好的事、鉤子、被拒絕、要玩家回答、進了場景、滿 `ROUTINE_DAYS_MAX` 天）就停：後面的指令不做，多一個鉤子告訴正文原本要過到什麼時候、為什麼停。剛好過到那時才跳出來的提醒不算停。
- 玩家說的時間就是約好的事的時間（或更早）時，不為它停。
- 撞在一起時留先開始的，不問先後。場景進行中不能用。

### 途中有事就停在那裡（`pipeline/resolve.ts`）

安靜的一輪一次排了好幾個指令時，某個指令判定完有鉤子、被拒絕、要玩家回答、進了場景，**剩下的指令不做**。上班第一個小時被打斷，主角就還在工作的地方，不會先走回家睡完一覺才寫正文。看的是 `turn_started.quiet`，所以重新判定照樣；一般的一輪（打字、確認卡）照舊全部判定。時間推進之後的 `tick` 才有的事（帳單、行事曆提醒）在那一天做完之後停。

### 回傳與錯誤

| 東西 | 說明 |
|---|---|
| `days` | 過了幾天，含停下來的那一天 |
| `stopped?` | 為什麼停（給人看）：要玩家回答的那件事 → 被拒絕的那一行 → 場景的名稱 → 發生的事（`brief.happened`，鉤子的 `player`；§44）；按停止是「已停止」。過完天數時沒有 |
| `missed` | 沒去的事：撞在一起的、那天被狀態擋住的；縮短了還是有去的不算 |
| `changes` | 這幾天的變化清單，和每一輪的同一份；進出的錢是 `icon` 為 `wallet` 的那幾行 |
| `last?` | 最後一輪的 `TurnResult`；一輪都沒跑時沒有 |

- 正在場景裡：一天都不過，`stopped` 是理由。
- 有要先做的事（貢獻點 `turnFirst`，§40：還沒寫進故事的手機對話）：第一天之前先跑一輪做完，不算天數，變化一起列；那一輪留下要玩家回答的事、或進了場景，就停在那裡（`days` 是 0、有 `last`）。
- 按停止：停在上一天結束的地方；正寫到一半的那一天還原。
- 停下來的那一天寫正文失敗（連不上、拒答）：錯誤照樣丟出來，那一天還原，前面幾天都在。
- 每一天就是一般的一輪：有紀要、可以倒回、照常觸發章節摘要；存檔裡沒有新的事件與欄位。
- `onDay` 回傳 Promise 時等它做完：安靜的一輪不等網路，介面要在這裡讓出一次，畫面才會更新、停止才按得到。

### 取捨

- **移動照樣擲偶遇**：20 個種子各 28 天，平均幾天停一次：助理 4.6、主播 3.8、學生 12.2、學生兼助理 4.4；其中因為偶遇停的是每 13 到 21 天一次（學生沒有）。都多於三天，所以沒有特別的模式（ADR 0039 補記）。
- **「錢花光了」只提一次**：`economy` 的日結每天都給這個鉤子，會讓每一天都停。改成上一次結算就已經付不出來時不再給（事實照寫）；中間付得出來過、再花光時又會提。一般的回合也一樣，不再每天重複。
- 存檔一天約 9 KB（一般的一輪該有的事件與紀要），比自己一個一個按小；一天約 30 毫秒。

不變式：INV-123、130。測試：`tests/M10-routine.test.ts`、`tests/b2-time-place.test.ts`。

## 40. 一輪之外說的話，下一輪一次寫進故事（ADR 0062，M9-phone-chat）

玩家在一輪之外說過話、還沒寫進故事時（手機訊息；換一套世界觀是信、傳音符），下一輪開始先寫進去，再做這一輪的行動。核心只多兩個貢獻點，不認得手機。沒有模組給東西時，提示詞、事件、存檔一字不差（INV-125）。

```
玩家在 App 裡傳一則（App 動作，不跑一輪）→ 對方的話由旁人的聲音寫（CrowdDef by: 'narration'）→ 存在模組的狀態
下一輪開始（打字、按鈕、地圖、安靜的一輪、照常過幾天、「結束」）
  playTurn：firstCommands(s) ＝ 貢獻點 turnFirst → 排在介面指令最前面，記進 turn_started.commands
            有它就一定做意圖解析（帶著玩家說過的話），所以也不是安靜的一輪
  判定：turnFirst 的指令 → 介面指令 → 意圖解析的指令
  正文、萃取：模組自己的提示詞片段給原文；隔空往來的人由貢獻點 remotePeople 給
```

| 東西 | 檔案 | 說明 |
|---|---|---|
| 貢獻點 `turnFirst`、`firstCommands(s)` | `pipeline/turn.ts` | 沒有參數、唯讀。值是 `CommandInput { type, params, label? }` 或 null；形狀不對的略過。指令是一般的介面指令（App 動作丟 `Error`），帶 `input` 時那些話就是這一輪輸入的前半。玩家按的就是同一種指令時不重複。重新判定照 `turn_started.commands` 重跑，不再問。介面用 `firstCommands` 告訴玩家下一輪會先寫什麼 |
| 貢獻點 `remotePeople`、`remoteNpcIds(s)` | `pipeline/context.ts` | 沒有參數。值是人物 id 的清單：這一輪和主角隔空往來的人。不認得的、就在身邊的（`presentNpcIds`）濾掉 |
| 「遠端的人物」 | `pipeline/context.ts`（`stateSections`） | 正文、意圖解析、萃取的狀態區另列一段：「（不在主角身邊）」＋人物檔案（同在場人物的寫法） |
| `NarrativeBrief.remote`、`CharacterTag.apart` | `core/types.ts`、`pipeline/bookkeep.ts` | 萃取沒有標的人補 `{ role: 'remote' }`（萃取失敗也補），標了什麼就照萃取的（可能聊完就去見他了）。標成 `remote` 的都加 `apart: true`：只有隔空往來，不說明他人在哪裡，`presentNpcIds` 第 3 條（常駐地點）略過；一般正文的 `remote` 沒有它，照舊算不在（ADR 0020） |
| 記憶檢索 | `pipeline/memory.ts` | `RecallQuery.present` ＝ `presentNpcIds` ＋ `remoteNpcIds`，打分照在場 |

- **App 動作的事件每個分支都有**（§30），「寫過沒」只屬於那個分支。兩個要對得起來：寫進故事的指令帶**編號清單**；傳、回、收回的事件記「發生的時候最近一次 `turn_started` 的序號」，reducer 套用時，這條歷史裡前面最近的一輪不是它，就是發生在別條時間線上的，不算（INV-124；`modules/common/phone/events.ts` 的 `sameLine`）。別的模組做同樣的事時照抄這個做法。
- `turnFirst` 的指令要能在那一刻做成：被拒絕時照一般的規則進「沒有發生的行動」，不會擋下玩家的行動。
- 測試：`tests/M9-phone-core.test.ts`（兩個貢獻點、`person`、`create_npc` 的 `afterApp`）、`tests/M9-phone-chat.test.ts`（手機）。

## 41. 正文替主角做的決定：照記、只記一次、一定通知（ADR 0068）

正文可以替主角做重大決定。難的不是記，是**不要記兩次**：同一件事意圖解析已經做了、正文又寫一遍、下一輪又回頭提到。程式只比「是不是同一件」，不判斷正文寫得對不對。

```
萃取送來一個有 confirm 的指令
  來源、validate、驗證規則 ──不過──→ 拒絕（變化清單一行）
  confirm(ctx, cmd) → { title, standing? }；null＝這一次不是重大決定，照一般的指令執行
  Kernel.refusal 依序看，第一個成立的就不記：
    還有同一件在等玩家回答             → 還在等你回答
    這一輪已經有同標題的決定           → 看起來和剛才那筆相同，沒有再記        ┐ 可以補記
    玩家這一輪在卡上說了不要           → 你這一輪說了不要                    │
    這一輪判定過、沒有發生             → 這一輪判定沒有發生                  │
    前三輪有同標題的、或 standing      → 看起來是之前就記過的那一筆，沒有再記 ┘
  都不是 → 執行；它在 resolve 裡送的後續算同一個決定；事件帶 decision（標題）
```

| 東西 | 檔案 | 說明 |
|---|---|---|
| `ConfirmationDraft.title` | `kernel/types.ts` | 「哪一個決定」的鍵，跨指令比對。寫出對象與金額；同一個決定由不同的指令提出時，標題要一樣（`take_job` 與帶「已經答應」的 `note_job`；`accept_treatment` 與 `record_treatment`） |
| `ConfirmationDraft.standing` | 同上 | 這件事已經算數（合約還在、欠款沒還、工作在做）：隔多久再寫到都不再記。只管萃取；玩家自己說的照做 |
| `ValidationResult.data: { same: true }` | 同上 | 標題比不出來的（同一筆錢換了說法），模組在 `validate` 自己比：回傳拒絕、理由寫「看起來…，沒有再記」、帶這個，就和上面一樣可以補記 |
| `Command.again` | `core/types.ts` | 玩家按了「補記」：只由 kernel 設。模組自己的比對看到它就跳過 |
| `recordAgain(s, eventId)`、`ChangeLine.again` | `pipeline/changes.ts` | 補記最新一輪沒有再記的那一筆：照原本的指令再執行一次，紀要補上事實；重生成、再記一次時跟著退掉；不通知（玩家自己按的）。做不到時沒有 `again` |
| 補記的撤銷 | `kernel.ts`（`recordedAgain`） | 和萃取記的一樣，連它自己的後續一起（`GameEvent.origin`；§43）。撤銷之後「沒有再記」那一行回來，可以再補記；補記幾次都是同一個指令 id |
| `AGAIN_PREFIX` | `kernel/index.ts` | 補記的指令 id＝它＋那一行的事件 id。模組要認得「玩家按補記的那一筆」時看 `causedBy`，不要另抄。補記時跟著改了自己狀態的（訂閱 `recorded_again`），也要訂閱 `undone` 改回來（例：`common/treatment` 的欠款） |
| `EventDef.failed: true` | `kernel/types.ts` | 有這個事件就表示它的指令**沒有做成**（錢不夠、對方不肯）：那個決定不算決定過。這一輪正文寫成做了也不記（「這一輪判定沒有發生」）；之後做得成了，正文再寫就照記。從確認卡答應的也一樣。只用在 `resolve` 才知道成不成的；`validate` 就知道的直接拒絕。現在有：`story_unpaid`、`borrow_refused` |
| 事件的 `maybeSame`、`maybeSameWas` → `ChangeLine.maybeSame` | 擁有扣款的模組；`kernel.ts`（`sameAs`） | 付款**分不出**是不是同一筆時照扣，事件記下像哪一筆（事件 id）與給人看的說法（「第 3 輪的「晚餐 ¥45」」）。那一行帶「和…可能是同一筆」，介面放在「可能沒記到」那一區、附撤銷；不必開覆盤。撤銷了任何一筆就不再提醒，過了一輪也不提醒。像的那一筆是玩家在交易紀錄退掉的，由擁有者的 `EventDef.stillMaybeSame` 說不用提醒了（取消退款就再提醒）。不寫進摘要：紀要的事實照摘要一字不差地拿掉 |
| `DECISION_RECALL_TURNS` | `kernel/index.ts` | 前幾輪算「剛記過」（3）。模組自己比的（前幾輪付過的學費）用這一個，不要另寫數字 |
| `EventDef.notice(e, ctx, told)` | `kernel/types.ts`、`kernel.ts`（`toldNotices`） | 一個決定（同一個萃取指令，連它的後續）一則：有模組寫 `notice` 的用那一句，否則是第一行的摘要。介面把同一輪的合成一則 |
| `renderBrief(s, brief, { recorded: true })` | `pipeline/context.ts` | 只給萃取：判定摘要的「結果」每件前面寫是哪個指令；後面列貢獻點 `standing` 的「之前就記好、還算數的」，一件一行「〔id〕做了什麼｜對象｜金額｜帳戶｜其他」。不要再記的規則只寫在 E1 一處，模組不再各寫一份 |

- **誰寫得出「主角做了決定」**：玩家（介面、意圖解析）與正文（萃取）。導演、tick、訂閱照舊不行：系統可以施壓，不能替主角答應。
- **玩家說不要的**：確認卡上按的由 kernel 擋；模組自己的「不要」指令（不做療程、不去上班）由那個模組在 `validate` 擋；其他的靠提示詞（N4、E4）。
- **按鈕（`ui`）被拒絕不留事件**，所以正文若寫成做了，「這一輪判定沒有發生」擋不到。面板的按鈕做不到時本來就是灰的，機會很小。
- 重生成、再記一次會把正文決定的退掉重記；玩家做的留著。回到這一輪之前整個退回。
- 不變式：INV-7、131。測試：`tests/story-decides.test.ts`（核心）、`tests/pending/story-decides.test.ts`（七種決定 × 各種情形，模組改完移到 `tests/`）。

## 42. 萃取分三組、覆盤（ADR 0069；都預設關，量過再決定）

**分組**（`AiConfig.extractionSplit: 'groups'`）：會是同一件事的放同一組，三個請求並行。

| 組 | 記什麼 | 只記指令 |
|---|---|---|
| `deals` | 錢、東西與約定 | 是 |
| `look` | 穿著、身體與外觀 | 是 |
| `story` | 時空、人物、筆記、事實、紀要，與其他指令 | — |

| 東西 | 檔案 | 說明 |
|---|---|---|
| `GameModule.extractionGroup`、`CommandHandler.group`、`ExtractionHint.group` | `kernel/types.ts` | 指令與萃取提示屬於哪一組；個別的蓋過模組的，都沒寫是 `story`。`Kernel.extractionGroupOf(type)` 查 |
| `PromptFragment.group` | 同上 | 分組送時只給那一組；**沒寫是每一組都給**。只有資料的（有哪些東西、哪些欠款）不寫；教萃取用哪個指令的一定要寫 |
| `ExtractionHint.grouped`、`PromptFragment.render(ctx, group)` | 同上 | 分組送時的說法：不提別組的指令與欄位（「不要再寫進 facts」要拿掉）。只有分組時才需要的提醒：`text: ''` 加 `grouped` |
| `RuleEntry.commands` | `prompts/types.ts` | 只記指令的兩組要不要這條規則、用哪個說法 |
| `EXTRACTION_GROUPS`、`ExtractionRequest.group`、`.dropped` | `pipeline/extract.ts` | 三組的定義與順序；`dropped` 是送錯組而丟掉的，給量測看 |

新的模組：指令和錢、東西、約定有關寫 `deals`，和穿著、身體、外觀有關寫 `look`，其他不用寫。一句提示同時教兩組的指令時拆成兩條。守門：`tests/extraction-groups-modules.test.ts`。

**覆盤**（`AiConfig.extractionAudit`）：一輪結束、萃取記好之後，介面呼叫 `auditTurn(s)`（`pipeline/audit.ts`），不用等它。

```
正文＋玩家的話＋這一輪記好的＋還算數的＋看過沒記的＋指令簡表（describe 的 brief）
  → 萃取的模型 → {"missed": [{ quote, what, command }]}
  → 原句在正文裡？指令萃取能用？recordedBefore 說記過了？（同 §41 的比對）
  → 事件 maybe_missed：本輪變化 kind 'missed'，有 quote；指令現在做得到的有 again
  → 玩家按補記 → recordAgain（§41）
```

- 一輪之外的工作，和旁人的聲音同一個佇列（`inJob`）：下一輪開始時停下、丟掉。
- 不重試、不丟錯；`AuditResult.errors`、`.dropped` 給除錯與量測。
- 不變式：INV-132、133。測試：`tests/extraction-groups.test.ts`、`tests/extraction-audit.test.ts`。

## 43. 撤銷一行、撤銷一個決定（ADR 0070）

只看兩件事：是不是最新一輪、那種事件有沒有寫 `EventDef.undo`。不看來源——按鈕、玩家的話、萃取、系統代扣、到點自動扣的都一樣。

| `undo` | 用在 | 怎麼退 |
|---|---|---|
| 函式 | 單獨一筆，退法有自己的規矩（退錢並標明已退、把關係加回去） | 模組發反向事件（`causedBy: undo:<事件 id>`）。它帶出的、看得到的後續一起撤，各自看 `canUndo`；看不到的由模組聽反向事件改回來 |
| `true` | 主角的一個決定（簽約、續約、解約、入職、換職位、離開、搬家、答應或不做療程、報名、退課、刺青、下單、發文……） | `kernel/revert.ts`：從快照重播這一件事的事件，記下各改了哪裡（`diff`），倒著改回去（`revert`），寫進 `undone.restore`。模組什麼都不用寫 |
| 不寫 | 時間、擲骰、到點的整理、只是說一聲的；玩家自己動手改的（`manual`） | 不能單獨撤。有摘要又不寫的，要列進 `tests/undo-all.test.ts` 的清單，寫是哪一種 |

- **哪些是同一件事**：`GameEvent.origin`（萃取引起的）、`startedBy`（玩家的決定引起的），都沒有時看自己的指令；一樣的就是同一件。沒有指令的（系統到點做的）一個事件一件。
- **按鈕放哪一行**：指令自己寫的那一行；它沒有寫看得到的變化時，是後續裡最重要的一行，一樣重要的取後面的（買東西是「新物品：…」那一行，花的錢另外可以單獨退）。同一件事裡只要有一個 `undo: true`，按那一行就整件一起退；其他 `undo: true` 的行寫「跟著「…」一起撤銷」，函式的行各自還有撤銷。單獨退過的不會退兩次。
- **後面的事用到它做出來的東西**（事件的 payload 提到新的 id）：那一件撤得了就併進來一起退；撤不了的寫明是哪一件，指向「回到這一輪之前」。`revert` 先在複本上試，有一處對不上（同一個地方後來又改過、退回去會變成負的）也一樣不能撤。
- **理由**：`canUndo` 回傳 `false`（kernel 寫「現在退不乾淨」）、一句話（有別的辦法，例：已經有同名的固定收入），或 `{ why, rewind: true }`（只能整輪退回）。「要退就「回到這一輪之前」」一律由 kernel 接上，同時標 `ChangeLine.rewindOnly`；模組不要自己寫這句。
- 數字只補這一件事的差；時間、輪次、正文不退。紀要裡要拿掉的句子由 `undoChange` 找：撤銷的事件的摘要，加上 `GameEvent.facts`（那個指令寫進 `out.facts`、和摘要不同的句子，kernel 自己記在它的第一個事件上）。
- App 裡做的事（`manual` ＋ `app`）撤銷時也標 `manual`：每個分支都有它，也都要退。
- `Kernel.past`（`createSession` 給的）回答「某個序號那一刻的狀態」；算好的結果記到下一個事件發生為止。
- 不變式：INV-13、93、134。測試：`tests/undo-all.test.ts`。

## 44. 給玩家看的和寫給 AI 的（ADR 0071）

同一個判定有兩種讀者。寫的時候就分兩欄，不要在顯示的地方切字。

| 欄位 | 誰看 | 寫什麼 |
|---|---|---|
| `Resolution.facts` | 兩邊：判定摘要、紀要、系統紀錄 | 已經發生的事，一句一件 |
| `Resolution.hooks[].ai` | 只有 AI：判定摘要的「可用的劇情鉤子」（`brief.hooks`） | 發生了什麼、要正文寫什麼 |
| `Resolution.hooks[].player` | 只有玩家：照常過停下的理由（`brief.happened`，順序和 `brief.hooks` 相同） | 短短一句：發生了什麼 |
| 事件的 `summary`、拒絕的理由、確認卡 | 玩家（AI 也看得到） | 完整的句子，不寫要正文做什麼 |

- 世界資料的 `hook` 是寫給 AI 的，旁邊的 `text` 是給玩家看的：`{ ai: hit.hook ?? hit.text, player: hit.text }`。
- 兩句可以相同（行事曆提醒）；不同時，`ai` 那一句不得出現在玩家看得到的地方。
- 帶到下一輪的（`record_written.carry.hooks`）也是兩句；舊存檔是字串，當成只有 `ai`。
- **檢查**：`tests/helpers.ts` 的 `aiOnlyShown(s)`。用 `testSession`、`saveAndLoad` 開的局，每個測試之後自動檢查；新的模組不用另外寫。要故意測漏出去的用 `unwatched(s)`。

**對玩家沒有差別的拒絕**：`moot(理由)` ＝ `reject` 加上 `data: { moot: true }`。

| 讀的地方 | 有沒有 `moot` 的那幾行 |
|---|---|
| `turnChanges(s, turn)`、`TurnResult.changes`（玩家） | 沒有；同時標了 `same` 的（可以補記）照列 |
| `TurnResult.unlisted`、`unlistedChanges(s, turn)`（檢視提示詞） | 只有這幾行 |
| 判定摘要的「沒有發生的行動」、覆盤的「看過、沒有記的」（AI）、`command_rejected` 事件 | 有 |

- 不變式：INV-135。測試：`tests/player-vs-ai.test.ts`。

## 45. 玩家可以編輯的清單（ADR 0072）

模組宣告、框架算、介面照著畫；框架與介面都不認得內容。

| 東西 | 檔案 | 說明 |
|---|---|---|
| `GameModule.lists: ListDef[]` | `kernel/types.ts`（型別在 `world/lists.ts`） | `path`：清單在 `world.modules[模組 id]` 裡的位置，`'*'` 表示那一層的每個鍵各一份（例：每家店）；`key`：名字的欄位；`fields(world)`：欄位；`unit`：件數後面的字 |
| `Kernel.lists`、`worldLists(modules)` | `kernel/kernel.ts`、`pipeline/session.ts` | 帶著模組 id 的清單，照載入順序。id 重複、`path` 寫錯時建構就丟錯。介面用 `worldLists`，不用先開新遊戲 |
| `WorldPack.edits: ListEdit[]` | `world/types.ts` | `{ module, path, key, of, item }`：`of` 是那一筆在底下的世界包裡的名字，`item` 是改成的整筆，`null`＝拿掉 |
| `sanitizeWorldPack` | `world/pack.ts` | 說不清楚改哪一筆的略過並記問題（`edits[i]`）；同一筆寫兩次用後面的；內容不檢查 |
| `applyEdits(modules, edits)` | `world/lists.ts` | `mergePacks` 對每個包呼叫。改的在原位、新增的接在後面，套上去的標 `edited: true`；沒有那一份清單時不套 |
| `packCounts(pack, lists)` | 同上 | 一個包自己有幾件：`{ id, count, removed, text }[]`，沒有的不列 |
| `listParts`、`listRows(list, world, pack)` | 同上 | 有哪幾份；每一筆的名字、狀態（`same`、`changed`、`added`、`removed`）、小字、篩選值。`world` 是**不含玩家修改**的那一份 |
| `findRows`、`rowFilters` | 同上 | 搜尋與篩選；篩選的選項附件數 |
| `cleanEntry`、`shownFields` | 同上 | 照欄位清理一筆；現在該顯示哪些欄位（`only`） |
| `saveEntry`、`removeEntry`、`restoreEntry` | 同上 | 純函數：回傳新的整份 `edits`，或不能存的理由 |

- 欄位種類：`text`、`long`、`number`、`flag`、`choice`、`choices`、`words`。`words` 收一整句時只用頓號與換行分開，逗號算在內容裡（「白珍珠，銀夾」是一個）。
- 選項的值存 `id`；資料寫的是名稱時，存的時候換成 `id`。選項是空的（那個模組沒載入）時照寫的字收。
- 沒宣告的欄位原樣留在那一筆裡。
- 名字的規則：同一份裡 `nameKey` 不重複；玩家加的，`of` 跟著名字走；改名空出來的名字被新的一筆用掉時，新的那一筆 `of` 加「 (2)」。
- `edited` 只給模組判斷「這一筆是玩家寫的」：商店買到和物品目錄同名的東西時，照玩家寫的（`create_item` 只在 `system` 來源時認它）。
- 進行中的局：介面離開世界書畫面時用新的 `World` 重建 session（和條目一樣；角色用存檔自己的名單）。模組用 `WeakMap<World, …>` 快取解析結果，換了 `World` 就重算。存進狀態的要是複本。
- 不變式：INV-136。測試：`tests/world-lists.test.ts`（機制＋每一套世界觀的每一份清單）、`tests/goods-edit.test.ts`（商店與刺青）。
