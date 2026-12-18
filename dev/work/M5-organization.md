# M5-organization

- 交給：lic-feature（題材模組）
- 目標：組織與主角在組織裡的位置：組織資料、文化（原型＋穩定偏移）、職能打包的工作人員、主角的雇用（隨合約加入、換職位、離開）、應徵、`change_position`、組織事件（機會、升級、暗流）、拒絕的後果、看穿與印象；給上班、合約、營業時段的貢獻。
- 設計書出處：08 章 §1、§2.3、§2.6、§3.1、§4（全部）、§5（全部）、§6.4、§7；01 章 §3.6；`dev/adr/0042-M5組織職業合約住處的模組設計取捨.md` §3、§4、§7；`dev/work/M5-overview.md` §3.3、決定 D5、D14–D16
- 層：題材（`engine/src/modules/common/organization/`）
- 前置：M5-occupation（測試用真的 `occupation`）。
- 可以改的路徑：
  - `engine/src/modules/common/organization/**`（新）
  - `engine/tests/`（把 `engine/tests/pending/M5-organization.test.ts` 移到 `engine/tests/M5-organization.test.ts`）
  - `dev/invariants.md`（INV-65、INV-66 移到上表；INV-61 的組織部分；INV-67 的文化部分）
- 可以用的介面：`kernel/index.ts`（`stableUnit`、`MINUTES_PER_DAY`、`nameKey`、`clipText`…）；查詢 `core.space.within`、`core.space.find`、`contract.get`（可選）；後續指令 `offer_contract`（`contract`，可選）、`modify_stress`（`body`，可選）；收集者在別的模組的貢獻點 `jobs`、`shiftRisks`、`shiftTerms`（`occupation`）、`hoursPass`（`hours`）、`contractInsight`（`contract`）、`placeNote`（`core.space`）。
- 不可以做的事：
  - 不 import 其他模組。合約的事只用 `offer_contract` 與 `contract_signed`／`contract_ended`；上班的事只用貢獻點與 `shift_worked`／`shift_interrupted`。
  - 文化的數值不進 prompt、不進面板（INV-66）。
  - 任何後果都不改主角的職位、不送主角的重大決定（INV-65）；職位只在玩家下令（`change_position`、簽約）時改。
  - 不做 AI 新建組織、排行榜、組織關係、曝光、客人系統（決定 D13）。
  - 不改 `modules/common/index.ts`。
- 驗收測試：`engine/tests/pending/M5-organization.test.ts` 全部通過；`npm test`、`npm run typecheck` 不變紅。
- 完成時回報：改了哪些檔、測試結果、和這張單不一樣的地方。

## 1. 資料（`world.modules.organization`）

```typescript
export interface Culture {
  exploitation: number   // 剝削度 0–100：合約條件（tilt）、升級壓力、拒絕的後果
  transparency: number   // 透明度 0–100：隱藏條款、看穿的速度
  protection: number     // 保護力 0–100：拒絕的後果、暗流的機率
  cohesion: number       // 內部關係 0–100：M5 沒有讀者（M7 的消息傳播）
}

export type OrgFunction = 'leadership' | 'talent_ops' | 'live_control' | 'patron_relations' | 'training' | 'production' | 'recruiting' | 'finance' | 'support'

export interface PositionDef {
  id: string
  title: string
  /** 職業 id（occupation 的資料） */
  occupation: string
  /** 合約範本 id（contract 的資料）：應徵、換到這個職位都要簽它 */
  contract?: string
  /** 能看到後台（合約、分帳）：之後簽這個組織的合約時，隱藏條款標「你見過這條」（08 §5.4） */
  backstage?: boolean
  /** 覆寫職業的薪資（形狀同 occupation 的 pay） */
  pay?: Record<string, number | [number, number]>
}

export interface OrgDef {
  id: string
  name: string
  aliases?: string[]
  /** studio、company、venue……（開放；事件表可以用它篩） */
  type: string
  /** 地點 id：工作的地方（員工的營業時段例外、應徵按鈕都在這裡或它的下層） */
  location: string
  /** 成員規模：決定工作人員的打包方式 */
  scale: number
  archetype?: string
  /** 直接給文化（不套原型、不偏移） */
  culture?: Culture
  /** 真實的氛圍（省略：原型的 vibe） */
  vibe?: string
  /** 表層的氛圍：剛接觸時感受到的 */
  presentedVibe: string
  /** 給 AI：這間組織的樣子、行規、常見情況 */
  description: string
  /** 明面業務、實際業務（看穿之後才進 prompt） */
  facade?: string
  trueBusiness?: string
  positions: PositionDef[]
  /** 開放應徵的職位 id；省略＝不招人 */
  hire?: string
  /** 內規原文（給 AI 引用） */
  policies?: string[]
}

export interface OrgEventDef {
  id: string
  kind: 'opportunity' | 'escalation' | 'incident'
  /** 哪些組織（比對組織的 id、type、archetype）；省略：全部 */
  orgs?: string[]
  /** 主角要在哪些職位（職位 id）；省略：任何 */
  positions?: string[]
  /** 每小時的基本機率（0–1） */
  chance: number
  /** 發生時的那一句（事實） */
  text: string
  /** 給正文的鉤子（省略：用 text） */
  hook?: string
  /** 機會與升級：確認卡的標題（例：頂班上播） */
  ask?: string
  /** 機會：答應之後給這個職位（同一個組織的職位 id） */
  offer?: { position: string }
  once?: boolean
  cooldownDays?: number
}

export interface DeclineLevel { factor?: number; days?: number; stress?: number; text: string }

export interface OrganizationData {
  archetypes: Record<string, { name: string; culture: Culture; vibe?: string }>
  /** 原型 id 或 '*' → 職能 → 職位名稱 */
  functionTitles: Record<string, Partial<Record<OrgFunction, string>>>
  orgs: OrgDef[]
  events: OrgEventDef[]
  /** 拒絕的後果三檔（預設見 §4.4） */
  decline: { light: DeclineLevel; medium: DeclineLevel; heavy: DeclineLevel }
  /** 暗流的壓力（預設 { light: 3, medium: 8, heavy: 15 }） */
  incident: { light: number; medium: number; heavy: number }
  /** 看穿到多少，prompt 換成真實的氛圍與業務（預設 50） */
  revealAt: number
  /** 文化偏移的幅度（預設 10） */
  cultureJitter: number
}
```

`checkData`：數值 0–100；組織 id 唯一；`location` 是世界包的地點；職位 id 在組織裡唯一；`hire` 是那個組織的職位；事件的 `kind` 對、`chance` 在 0–1、機會與升級有 `ask`、`offer.position` 是某個組織的職位；`functionTitles` 的鍵是職能。職業與範本 id 跨模組，`checkData` 不查（`M5-stage-data` 的測試查）。

## 2. 算出來的東西（不存）

- **文化** `cultureOf(ctx, org)`：有 `culture` 照用（夾到 0–100）；否則原型的四個數值各加 `round((stableUnit(seed, 'org:' + id + ':' + 欄位) × 2 − 1) × cultureJitter)`，夾到 0–100；沒有原型時四個都是 50。同一個存檔固定；同原型的兩間不同（INV-67）。
- **升級壓力** `pressure = clamp(round(0.7 × exploitation + 0.3 × (100 − transparency)), 0, 100)`（08 §4.5）。
- **合約條件** `terms = { tilt: exploitation / 100, transparency }`：送 `offer_contract` 時帶（剝削度高 → 範圍的第二個值，資料寫成「分成差、違約金高」那一端）。
- **拒絕的檔位** `score = 0.6 × exploitation + 0.4 × (100 − protection)`：< 40 light、< 65 medium、其他 heavy（08 §4.5「保護力高 → 不想做就算了；剝削度高 → 調冷門時段」）。
- **工作人員**（08 §4.2 生成器）`staffOf(org)`：

  ```
  scale ≤ 3：  [leadership, talent_ops, recruiting, finance], [live_control, production, support]
  scale ≤ 10： [leadership], [talent_ops, patron_relations], [live_control], [production], [recruiting, training], [finance], [support]
  其他：       每個職能一個職位（9 個）
  ```

  每一組的名稱：`functionTitles[原型][第一個職能] ?? functionTitles['*'][第一個職能] ?? 預設名`（負責人、運營、場控、客戶維護、培訓、製作、招募、財務、助理）。回傳 `{ title, functions }[]`。NPC 是誰由正文寫（M5 不綁人物）。

## 3. 狀態

```typescript
export interface Member {
  org: string
  /** 資料的職位 id；敘事給的新名稱沒有 */
  position?: string
  title: string
  /** 現在做的職業（換成敘事的新名稱時沿用） */
  occupation: string
  backstage: boolean
  contract?: string
  since: GameTime
}

export interface OrganizationState {
  members: Member[]
  /** 做過的職位（離開或換掉的）：你見過這條要用 */
  history: { org: string; position?: string; title: string; backstage: boolean; since: GameTime; until: GameTime }[]
  views: Record<string, { impression?: string; revealed: number }>
  /** 拒絕之後的冷處理 */
  cold: { org: string; factor: number; until: GameTime; why: string }[]
  /** 組織事件發生過的次數與最後一次（`org:entry`） */
  seen: Record<string, { count: number; last: GameTime }>
}
```

## 4. 指令

### 4.1 `apply_job { org? }`（L1；`['ui', 'intent']`；`label` 應徵）

- `validate`：`org` 照 id、名稱、別名找；省略時找所在地點（`within(目前地點, org.location)`）的組織；找不到「沒有這個組織」／「這裡沒有可以應徵的地方」。
- `plausibility`：已經是成員「主角已經在〈name〉工作」；沒有 `hire`「〈name〉現在沒有在招人」。
- `confirm`：`hire` 的職位**沒有**合約範本時才是重大決定（直接加入）：`{ title: '到〈name〉當〈title〉', … }`；有範本時回傳 `null`（只是拿到邀約）。
- `resolve`：職位有範本而且有 `contract` → `dispatch('offer_contract', { template, party: org.id, partyName: org.name, position, positionTitle, terms })`，事實「向〈name〉應徵〈title〉」；沒有範本 → `org_joined`，事實「成為〈name〉的〈title〉」。（引擎不檢定資格，決定 D15）

### 4.2 `change_position { org, position?, title? }`（L1；`['ui', 'intent', 'extraction']`；`label` 換職位；**重大決定**）

- `validate`：組織存在；主角是成員「主角不在〈name〉工作」；`position` 或 `title` 至少一個。`position` 照職位的 id 或名稱找資料的職位；找不到就當成新的名稱（敘事的升遷，08 §5.1）。
- `confirm`：`{ title: '在〈name〉改當〈新名稱〉', summary, consequences }`；新職位有範本、而且和現在的合約不是同一個範本（`contract.get(member.contract)?.template`）時，`consequences` 加「要簽新的合約」。
- `resolve`：要換約 → `offer_contract`（同 §4.1），事實「〈name〉拿出了〈新職位〉的合約」（職位在簽約時才改）；否則 `position_changed`，事實「在〈name〉的職位改為〈新名稱〉」。**不檢查資格**。

### 4.3 `leave_job { org }`（L1；`['ui', 'intent', 'extraction']`；`label` 離職；**重大決定**）

- 主角不是成員「主角不在〈name〉工作」；有生效中的合約（`contract.get(member.contract)?.status === 'active'`）「和〈name〉還有合約：要先解約」。
- `confirm`：`{ title: '離開〈name〉', … }`；`resolve`：`org_left { reason: 'player' }`，事實「離開了〈name〉」。

### 4.4 `org_ask { org, entry }`（L2；`['system']`；`label` 組織的要求；**重大決定**）

上班時發生的機會與升級，由訂閱送出。它是重大決定，所以在玩家的操作（介面、意圖解析）引起的連鎖裡 kernel 會把它變成**確認請求**（只活一輪）；其他連鎖裡被拒絕（決定 D5）。

- `validate`：組織與事件存在、`kind` 是機會或升級、有 `ask`。
- `confirm`：`{ title: ask, summary: text, consequences }`：升級加「拒絕的話：〈檔位的 text〉」；機會有 `offer` 時加「答應的話：會拿到〈職位名稱〉的合約」。
- `resolve`（玩家確認了）：`org_accepted`；事實「答應了：〈ask〉」；鉤子「主角答應了〈ask〉」；機會有 `offer` → 那個職位有範本就 `offer_contract`（同 §4.1），沒有範本就 `position_changed`。
- `declined`（玩家拒絕了）：
  - 機會：`org_declined { level: 'none' }`，事實「推掉了：〈ask〉」。
  - 升級：檔位照 §2；`org_declined { org, entry, level, factor?, until?, why: text }`（有 `factor` 時加進 `cold`，到 `現在 + days 天`）；事實＝檔位的 `text`；鉤子「主角拒絕了〈ask〉：〈text〉」；有 `body` 且有 `stress` 時 `modify_stress`。
  - **不改職位、不送別的指令**（INV-65）。沒回答（作廢）kernel 不呼叫 `declined`：沒有後果（＝周旋）。
- 預設的檔位（資料沒寫時）：`light { text: '對方說不想做就算了' }`、`medium { factor: 0.85, days: 7, stress: 5, text: '之後的排班變差了' }`、`heavy { factor: 0.7, days: 14, stress: 10, text: '流量扶持被撤，排班被調到冷門時段' }`。

### 4.5 `note_impression { org, text }`、`note_insight { org, note? }`（L2）

- `note_impression`（`['intent', 'extraction', 'system', 'director']`）：主角對組織的看法（1–80 字，截短）；`impression_noted { org, text, previous? }`；可以撤銷（回到 `previous`）。
- `note_insight`（`['extraction', 'system', 'director']`）：看清了一點（細讀附件、看到別人的下場、同事交心）；`revealed += 10`（最多 100）；`insight_gained { org, amount: 10, reason: 'narrative', note }`；可以撤銷。

## 5. 訂閱

| 事件 | 條件 | 做什麼 |
|---|---|---|
| `contract_signed` | `contract.party` 是組織、`contract.position` 是它的職位 | 不是成員 → `org_joined { org, position, title, occupation, backstage, contract }`；是成員 → `position_changed`（同職位也發，更新 `contract`） |
| `contract_ended` | `party` 是組織、理由不是 `replaced`、成員的 `contract` 是這份 | `org_left { org, reason }` |
| `shift_worked` | `payload.org` 是成員 | 看穿：`round(小時 × (0.5 + transparency / 100) × (backstage ? 2 : 1))`，至少 1 → `insight_gained { reason: 'shift' }`（沒有摘要） |
| `shift_interrupted` | `payload.module === 'organization'` | `org_event { org, entry, kind, severity? }`（記 `seen`）；機會、升級 → `dispatch('org_ask', { org, entry })`；暗流 → `ctx.rng.weighted` 擲嚴重度（輕 0.6、中 0.3、重 0.1），鉤子「嚴重程度：〈輕微／中等／嚴重〉；〈保護力 ≥ 60：有人會出面處理／< 30：沒有人會替主角出頭／其他：看情況〉」，有 `body` 時 `modify_stress`（`incident` 的數值） |

`title`：`contract.positionTitle ?? 職位的 title`。

## 6. 貢獻

| 點 | 值 |
|---|---|
| `jobs()` | 每個成員一份：`{ key: org.id, title, occupation, workplace: org.location, org: org.id, orgName: org.name, position?, contract?, pay?: 職位的 pay }` |
| `shiftRisks(job)` | `job.org` 是成員時，符合的事件（`orgs`、`positions`、`once` 沒發生過、`cooldownDays` 過了）各一個 `{ id, chance, text, hook }`；`chance`：機會照資料、升級 × `pressure / 50`、暗流 × `(100 − protection) / 50`，夾到 0–1 |
| `shiftTerms(job)` | `job.org` 有還沒到期的冷處理：`{ factor: 相乘, why }` |
| `hoursPass(locId)` | 主角是某個組織的成員、`within(locId, org.location)` → `{ why: '主角在〈name〉工作' }` |
| `contractInsight(party)` | `party` 是組織，主角現在或以前在那裡做過 `backstage` 的職位 → `{ why: '主角在〈name〉的後台見過這類合約' }` |
| `placeNote(locId)` | 組織的 `location` 是這裡：成員「你在這裡當〈title〉」；不是成員但在招人「在招人：〈職位〉」 |

## 7. 按鈕、面板、prompt、查詢

- 按鈕 `organization.apply`：`label` 應徵、`command` `apply_job`、`params { org }`、`when`：所在地點有組織、主角不是成員、有 `hire`；`hint`「應徵〈職位名稱〉」。
- 分頁：宣告 `{ id: 'work', title: '工作', icon: 'briefcase', order: 25 }`。
- 面板 `organization.jobs`（分頁 work，`order` 10）：每個成員一節：職位、印象（沒有時寫表層氛圍）、工作人員（名稱與職能的中文）；按鈕：離職 `leave_job { org }`。**不顯示數值**。
- prompt（正文、意圖解析、萃取的狀態）：主角是成員或在那裡的組織：
  - 「〈name〉（在〈地點〉）：〈description〉」
  - 看穿之前「給人的感覺：〈presentedVibe〉」；`revealed ≥ revealAt` 之後「真實的樣子：〈vibe〉；實際在做：〈trueBusiness〉」
  - 「工作人員：〈名稱〉（〈職能〉）、……」；「主角：〈title〉；主角的印象：〈impression〉」；內規原文
  - 意圖解析加組織 id 與用法（`apply_job`、`change_position`、`leave_job`）；萃取加（`note_impression`、`note_insight`；換職位與離職是主角的重大決定，萃取不要記）。
  - **不寫文化的數值、不寫 pressure**（INV-66）。

| 查詢 | 回傳 |
|---|---|
| `organization.get(id)` | `OrgDef` 複本或 `null`（id、名稱、別名） |
| `organization.all()` | 所有組織 id |
| `organization.members()` | `Member[]` 複本 |
| `organization.memberOf(org)` | `Member` 或 `null` |
| `organization.culture(id)` | `Culture`（給引擎與測試；不給 prompt） |
| `organization.pressure(id)` | 數字 |
| `organization.terms(id)` | `{ tilt, transparency }` |
| `organization.staff(id)` | `{ title, functions }[]` |
| `organization.view(id)` | `{ impression?, revealed, seenThrough: boolean }` |
| `organization.at(locId)` | 地點在這裡的組織 id |

## 8. 事件

| 事件 | payload | 摘要 | 撤銷 |
|---|---|---|---|
| `org_joined` | `{ org, position?, title, occupation, backstage, contract? }` | 「成為〈name〉的〈title〉」 | 不能 |
| `position_changed` | `{ org, position?, title, occupation, backstage, contract? }`（舊的寫進 `history`） | 「在〈name〉改當〈title〉」（只換 `contract` 時沒有摘要） | 不能 |
| `org_left` | `{ org, reason }` | 「離開了〈name〉」 | 不能 |
| `org_event` | `{ org, entry, kind, severity? }` | 沒有 | 不能 |
| `org_accepted` | `{ org, entry }` | 「答應了：〈ask〉」 | 不能 |
| `org_declined` | `{ org, entry, level, factor?, until?, why }` | `why` | 不能 |
| `impression_noted` | `{ org, text, previous? }` | 「對〈name〉的印象：〈text〉」 | 能 |
| `insight_gained` | `{ org, amount, reason, note? }` | 有 `note` 時「看清了〈name〉一點：〈note〉」 | `reason: 'narrative'` 能 |

## 驗收（`engine/tests/pending/M5-organization.test.ts`）

- 文化：同原型兩間在偏移範圍內、彼此不同、讀檔不變；`pressure`、`terms`；直接給 `culture` 的不偏移。
- 工作人員：規模 3 與 8 的打包、名稱的優先順序。
- 應徵：送 `offer_contract`（替身 `contract` 收到 `terms`）；不招人、已經是成員被拒絕。
- 雇用：替身發 `contract_signed` → 加入、`jobs` 有這份工作；換成主播合約 → 換職位；`replaced` 不離開；主角解約 → 離開。
- 員工例外與你見過這條：`hoursPass`、`contractInsight`。
- 組織事件：`shiftRisks` 依職位與文化；上班被頂班打斷 → 確認請求 → 確認 → 主播合約的邀約、`once`。
- 拒絕升級：檔位依文化、冷處理讓 `shiftTerms` 的倍率 < 1、壓力；職位不變；沒回答沒有後果；系統直接送的 `org_ask` 不執行。
- `change_position`、`leave_job`、印象與看穿、prompt 不含數值、看穿之後換成真實的氛圍。
