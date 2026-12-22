# 魔都迷途 — 遊戲設計書

## 03 狀態與 Schema

> 本章定義狀態欄的 Schema 驅動架構：狀態欄的結構由設定檔定義，介面自動渲染、AI 自動理解、驗證器自動產生。

---

## 1. 設計原則

「足夠的兼容性」最好的做法是 **Schema 驅動**。換一套世界觀或新增一個系統時，只需要新增 schema，不需要改 UI 程式碼。

| 原則 | 說明 |
|---|---|
| 狀態欄由介面渲染 | AI 不輸出狀態欄（世界書 v2 條目 19）；狀態由引擎持有並渲染 |
| Schema 是單一來源 | UI 元件、驗證規則、prompt 中的欄位說明，都由同一份 schema 產生 |
| 模組貢獻欄位 | 各模組透過 `GameModule.statusSchema` 註冊自己的欄位群組（01 章 §6） |
| 衍生欄位不儲存 | 外觀、資產描述等由其他狀態即時計算 |

---

## 2. Schema 結構

### 2.1 型別定義

```typescript
interface StatusSchema {
  version: string;
  groups: StatusGroup[];
}

interface StatusGroup {
  id: string;
  label: string;
  icon?: string;
  module: string;                    // 貢獻此群組的模組
  order: number;
  collapsedByDefault?: boolean;
  visibleWhen?: Condition[];         // 例：未開啟某內容設定時隱藏
  fields: StatusField[];
}

type StatusField =
  | NumberField | GaugeField | TextField | EnumField
  | TagListField | EntityRefField | EntityMapField
  | DateTimeField | CounterMapField | DerivedField | NarrativeField;

interface BaseField {
  id: string;
  label: string;
  icon?: string;
  locked?: boolean;                  // AI（L2 指令）不可修改
  hidden?: boolean;                  // 不顯示在 UI（如隱藏屬性）
  promptExposure: "always" | "conditional" | "never";   // §5
  description?: string;              // 給 AI 看的欄位說明
}

interface NumberField extends BaseField { type: "number"; min?: number; max?: number; step?: number }
interface GaugeField extends BaseField {
  type: "gauge"; max?: number; max_ref?: string; color?: string;
  bands?: { from: number; to: number; label: string }[];   // 區間文字，例「疲憊」
}
interface TextField extends BaseField { type: "text"; maxLength?: number }
interface EnumField extends BaseField { type: "enum"; options: string[] }
interface TagListField extends BaseField { type: "tag_list"; source?: string }   // source: 狀態標籤、經歷紀錄等
interface EntityRefField extends BaseField { type: "entity_ref"; entity_type: string }
interface EntityMapField extends BaseField {
  type: "entity_map"; entity_type: string; value_type: "number" | "object"; range?: [number, number];
}
interface DateTimeField extends BaseField { type: "datetime" }
interface CounterMapField extends BaseField { type: "counter_map"; keys?: string[] }
interface DerivedField extends BaseField { type: "derived"; formula: string; render: "number" | "text" | "gauge" }
interface NarrativeField extends BaseField {
  type: "narrative";                  // 由 AI 生成的文字（例：內心想法）
  generatedBy: "extraction";       // 與回合紀要同一次萃取呼叫產生
  maxLength: number;
}
interface BodyPartField extends BaseField {
  type: "body_part";                  // 顯示一個身體部位的形態 · 修飾 · 暫時狀態（07 章 §2.7）
  part: BodyPartId;
  intimate?: boolean;
}
interface TurnLogField extends BaseField {
  type: "turn_log";                   // 讀取回合紀要（02 章 §2.2.1），不持有資料
  showLatest: number;                 // 預設展開幾筆
  expandable: number;                 // 展開後最多顯示幾筆
}
```

### 2.2 Schema 範例

```yaml
# status_schema.yaml
version: "0.1"
groups:
  - id: basics
    label: 基礎資訊
    module: core
    fields:
      - { id: name, type: text, label: 姓名, locked: true, promptExposure: always }
      - { id: public_job, type: derived, label: 正職, formula: "employment.primary.title ?? '無業'", render: text, promptExposure: always }
      - { id: secret_job, type: derived, label: 秘密, formula: "occupation.hidden.join('、') ?? '無'", render: text, promptExposure: conditional }

  - id: vitals
    label: 身體狀態
    module: body
    fields:
      - { id: stamina, type: gauge, label: 精力, max: 100, color: green,
          bands: [{from: 0, to: 20, label: 筋疲力盡}, {from: 21, to: 50, label: 疲憊}, {from: 51, to: 100, label: 尚可}],
          promptExposure: always }
      - { id: stress, type: gauge, label: 壓力, max: 100, color: purple, promptExposure: always }
      - { id: statuses, type: tag_list, label: 狀態, source: body.statuses, promptExposure: always }

  - id: finance
    label: 經濟
    module: economy
    fields:
      - { id: cash, type: number, label: 現金, min: 0, promptExposure: always }
      - { id: bank, type: number, label: 存款, promptExposure: conditional }
      - { id: wealth_desc, type: derived, label: 資產, formula: "describeWealth(cash, bank, debts)", render: text, promptExposure: always }
      - { id: income_main, type: derived, label: 主要收入, formula: "topIncomeSource(30)", render: text, promptExposure: conditional }
      - { id: expense_main, type: derived, label: 主要支出, formula: "topExpenses(30)", render: text, promptExposure: conditional }

  - id: appearance
    label: 當前形象
    module: wardrobe
    fields:
      - { id: outfit, type: derived, label: 服裝, formula: "appearance.outfitDescription", render: text, promptExposure: always }
      - { id: extras, type: tag_list, label: 飾品與其他, source: outfit.extras, promptExposure: always,
          description: "額外服飾欄（05 章 §4.1.1）中可見的條目；不可見的條目只對 AI 揭露" }
      - { id: impression, type: derived, label: 氣質, formula: "appearance.styleTags", render: text, promptExposure: always }

  - id: world
    label: 世界
    module: core
    fields:
      - { id: time, type: datetime, label: 時間, locked: true, promptExposure: always }
      - { id: location, type: entity_ref, label: 地點, entity_type: unit, locked: true, promptExposure: always }
      - { id: weather, type: enum, label: 天氣, options: [晴, 多雲, 雨, 暴雨, 霧], promptExposure: always }

  - id: relations
    label: 人際
    module: relations
    collapsedByDefault: false   # 「人際」自己一頁（狀態欄分頁，dev/adr/0035），不預設摺疊
    fields:
      - { id: relations, type: entity_map, label: 關係, entity_type: npc, value_type: object, promptExposure: conditional }

  - id: intimate_scene
    label: 親密場景
    module: intimate
    visibleWhen: [ "scene.mode == 'intimate' && scene.intimate.mode == 'interactive'" ]
    fields:
      - { id: meters, type: scene_meters, label: 場景數值, source: scene.intimate.meters, promptExposure: never,
          description: "主導天秤、興奮度、滿意度、精力；版面見 17 章 §7" }
  - id: inner_thought
    label: 內心想法
    module: narrative
    fields:
      - { id: inner_thought, type: narrative, label: 內心想法, generatedBy: extraction, maxLength: 40,
          playerEditable: true, promptExposure: never }
```

> 注意：`time` 與 `location` 為 `locked`，只能經由 `move` / `advance_time` 指令改變（01 章 §4.2），AI 的 L2 `modify_stat` 不能直接寫入。

---

### 2.3 紀要欄位

```yaml
  - id: recent_log
    label: 最近紀要
    fields:
      - { id: turn_log, type: turn_log, showLatest: 1, expandable: 5, promptExposure: never }
```

`turn_log` 讀取記憶系統的回合紀要（02 章 §2.2.1），本身不持有資料；`promptExposure: never` 是因為紀要已經透過記憶系統進入 prompt，不必重複注入。

---

## 3. 由世界書 v1 狀態欄遷移

世界書 v1 條目 19 要求 AI 每輪以 ```status 代碼塊輸出狀態欄。改寫版（v2 條目 19）已取消此要求，狀態欄改由介面渲染。v1 的欄位分組原樣轉為 schema：

| v1 分組 | v1 欄位 | 新架構處理 | 欄位類型 | 來源章節 |
|---|---|---|---|---|
| 基礎信息 | 姓名 | `basics.name` | text（locked） | 15 |
| 基礎信息 | 正職 | 由主要雇傭關係衍生 | derived | 08 |
| 基礎信息 | 秘密 | 由隱藏職業 / 身分衍生；僅玩家可見，prompt 依知情過濾 | derived | 08、12 |
| 經濟狀況 | 資產 / 收入 / 支出 | 由帳務計算的描述性文字，同時提供精確數字 | derived + number | 06 |
| 當前狀態 | 服裝 | 由衣櫃穿著衍生 | derived | 05 |
| 當前狀態 | 氣質 | 由外觀 styleTags 衍生 | derived | 05 |
| 當前狀態 | 姿態 | 屬於當下場景描寫，不作為狀態保存 | （移除，交給正文） | — |
| 當前狀態 | 特殊狀態 | 狀態標籤（醉酒、被騷擾、術後恢復…） | tag_list | 07 |
| 身體細節 | 口腔、胸部、腰臀、私處、後庭 | 擴充為十四個文字欄：身高、體型、膚色、特徵、頭髮、表情、口唇（對應 v1 口腔）、胸部、腰肢、臀部、性器、後庭、手部、足部；預設摺疊，受內容設定控制 | 群組 `body_detail`（§3.1） | 07、15、16 |
| 服務紀錄 | 各類次數、其他、最近對象 | 職業統計計數器 | counter_map + entity_ref | 08 |
| 評價 | 一句文藝短句 | 改為「內心想法」：主角此刻的一句心聲 | narrative | — |

### 3.1 身體細節群組

部位的完整定義見 07 章 §2.7。狀態欄依部位清單逐列顯示：

```yaml
  - id: body_detail
    label: 身體細節
    module: body
    collapsedByDefault: true
    visibleWhen: [ "content_settings.show_body_detail == true" ]   # 預設 true（16 章 §3.1）
    fields:
      - { id: height,     type: body_part, label: 身高, part: height,     promptExposure: always }
      - { id: build,      type: body_part, label: 體型, part: build,      promptExposure: always }
      - { id: skin,       type: body_part, label: 膚色, part: skin,       promptExposure: conditional }
      - { id: marks,      type: body_part, label: 特徵, part: marks,      promptExposure: conditional }
      - { id: hair,       type: body_part, label: 頭髮, part: hair,       promptExposure: always }
      - { id: expression, type: body_part, label: 表情, part: expression, promptExposure: always }
      - { id: lips,       type: body_part, label: 口唇, part: lips,       promptExposure: conditional }
      - { id: chest,      type: body_part, label: 胸部, part: chest,      promptExposure: conditional }
      - { id: waist,      type: body_part, label: 腰肢, part: waist,      promptExposure: conditional }
      - { id: hips,       type: body_part, label: 臀部, part: hips,       promptExposure: conditional }
      - { id: genitals,   type: body_part, label: 性器, part: genitals,   promptExposure: conditional, intimate: true }
      - { id: anus,       type: body_part, label: 後庭, part: anus,       promptExposure: conditional, intimate: true }
      - { id: hands,      type: body_part, label: 手部, part: hands,      promptExposure: conditional }
      - { id: feet,       type: body_part, label: 足部, part: feet,       promptExposure: conditional }
```

每一列顯示為「形態 · 修飾 · 暫時狀態」三段，例如：

```
頭髮：及肩黑色直髮 · 昨天剛修的空氣瀏海 · 被雨打濕
手部：手指細長 · 裸粉色美甲（剩 9 天）· —
```

- `conditional` 的部位依 07 章 §2.7 的 `promptWhen` 條件注入 prompt
- `intimate: true` 的部位另受內容設定控制：可設為隱藏、只顯示形態、或完整顯示（16 章）
- 永久形態只能由開局設定（15 章）、外貌投資與經玩家確認的改造（07 章）改變
- 正文萃取只能寫入**暫時狀態**
- 世界書 v1 中「角色不會輕易動情」之類的描寫指示屬於文風，不進 schema

### 3.2 服務紀錄群組

```yaml
  - id: service_log
    label: 服務紀錄
    module: occupation
    collapsedByDefault: true
    visibleWhen: [ "experiences.any('first_gray_service')" ]
    fields:
      - { id: service_counts, type: counter_map, label: 次數統計, promptExposure: never }
      - { id: last_client, type: entity_ref, label: 最近對象, entity_type: npc, promptExposure: conditional }
```

- 計數器由規則引擎在服務事件結算時累加，AI 不可直接修改（`locked`）
- 計數鍵不預先定義：萃取器依正文產生服務類型名稱（例：「陪酒」「出台」），新的類型自動成為新鍵
- 在首次相關經歷之前，整個群組不顯示

### 3.3 內心想法

狀態欄底部顯示主角此刻的一句心聲（≤ 40 字），取代世界書 v1 的「評價」。

- **生成**：與回合紀要同一次萃取呼叫產生（02 章 §2.2.1），不額外花費
- **依據**：只能根據玩家在本輪**明確表達**的行動、對白與選擇來推想；玩家什麼都沒表達時，寫成中性的觀察（「今天的外賣又遲到了。」），不替主角下判斷或做決定
- **不回流**：`promptExposure: never`，內心想法不進入敘事 prompt，因此不會反過來影響 AI 對主角的描寫，也不違反「禁止替代」原則——正文仍不得描寫主角未表達的心理（14 章）
- **可編輯**：玩家可以直接改寫或清空；改寫後的內容視為玩家的表達，可以寫入記憶
- **文風**：遵循世界書 v2 條目 26，不得出現「命運」「深淵」等宣判式詞彙（14 章）

---

## 4. 這套設計的好處

1. **UI 自動渲染**：`gauge` 顯示成條、`tag_list` 顯示成標籤、`entity_map` 顯示成列表、`derived` 即時計算
2. **AI 自動理解**：schema 轉成文字放進意圖解析與萃取的 prompt，AI 就知道有哪些欄位可以修改、範圍是多少
3. **驗證器自動產生**：`min`、`max`、`options`、`locked` 自然成為驗證規則（01 章 §3.4）
4. **衍生欄位**：支援 `formula`，例如 `describeWealth(cash, bank, debts)`

### 4.1 Schema → 驗證規則

```typescript
function buildValidators(schema: StatusSchema): ValidationRule[] {
  // number / gauge  → clamp(min, max)
  // enum            → reject 若不在 options
  // locked          → reject 來自 source: "narrative" 的 modify_stat
  // derived         → reject 任何直接寫入
  // counter_map     → 只接受 increment，且只接受 system 來源
}
```

### 4.2 衍生欄位的公式

```typescript
interface FormulaContext {
  state: GameState;
  helpers: {
    describeWealth(cash: number, bank: number, debts: Debt[]): string;  // 「捉襟見肘」「略有結餘」……
    topIncomeSource(days: number): string;
    topExpenses(days: number): string;
  };
}
```

公式以受限的表達式語言撰寫（不允許任意程式碼），由模組提供 helper 函數。描述性文字的門檻（例如多少錢算「捉襟見肘」）在資料表中定義，並參考世界書條目 1 的月度開銷基準。

---

## 5. 狀態注入 Prompt 的方式

不需要每次都把整個狀態丟給 AI。依 `promptExposure` 分為：

| 類別 | 說明 | 範例 |
|---|---|---|
| **常駐（always）** | 精簡摘要，每輪都帶 | 時間、地點、精力、壓力、狀態標籤、服裝、現金 |
| **條件（conditional）** | 依場景、在場 NPC 決定 | 在場 NPC 的關係值、相關物品、合約要點、秘密身分（僅在知情者在場或與場景相關時） |
| **隱藏（never）** | AI 不需要知道的內部數值 | 隨機種子、NPC 隱藏的危險度、服務計數器 |

### 5.1 狀態摘要的渲染格式

```
【狀態快照】
時間：第 12 天（週五）21:40　地點：四季國際中心 15F 星芒直播工作室
天氣：小雨
精力：34/100（疲憊）　壓力：58/100
狀態：宿醉（剩 6 小時）
服裝：白色針織上衣、牛仔短裙、帆布鞋（衣物微濕）
現金：¥312
在場：小魚（運營｜信任 62、好感 40）、阿凱（攝影）
```

- 「在場」的名單照 02 章 §2.2.1「在場的判定」計算（世界包角色在常駐地點不一定在場）
- 由 `status` 模組依 schema 自動渲染，屬於 context 預算的 `state` 類別（01 章 §10）
- 世界書 v2 條目 12「狀態一致性」要求正文與注入的狀態快照自然銜接，即指此格式

### 5.2 Schema 說明注入萃取器

萃取器需要知道可修改的欄位，由 schema 渲染為：

```
可修改欄位：
- stamina（精力，0–100）
- stress（壓力，0–100）
- statuses（狀態標籤：開放清單，可沿用既有標籤（例：hangover, wet_clothes, minor_injury），也可依正文新建；完整定義與效果種類詳見 07 章 §2.4）
- relations.<npc>.<dimension>（-100–100）
不可修改：time, location, name, service_counts, 所有 derived 欄位
```

### 5.3 已知事實（GameState.facts）

`GameState.facts` 是萃取記下的**現在成立的通用事實**的文字清單（不屬於哪個人物，例：「主角欠阿Ken兩百元」），依產生的順序；狀態區帶最後 20 條，更早的是記憶的候選。它是狀態區渲染的資料，不是 schema 欄位。

完整紀錄放在模組狀態 `core.facts`（`FactsState`，內含 `FactRecord`：id、輪次、時間、被取代／過期／合併來源），`GameState.facts` ＝其中沒有 `supersededBy` 的文字，兩份由同一個 reducer 一起改。已經不成立的事實標記而不刪，不在狀態區、不進檢索，介面要列出時讀 `core.facts`。型別、id 規則與事實整理的流程見 02 章 §2.6。

---

## 6. 身體狀態欄位的變更說明

早期設計中的 HP、每日健康結算、疾病分級與多項心理數值**已被取代**。狀態欄中與身體相關的欄位只有：

| 欄位 | 說明 |
|---|---|
| 精力 `stamina` | 每日行動資源 |
| 壓力 `stress` | 唯一的心理數值 |
| 狀態標籤 `statuses` | 取代 HP、疾病、創傷，有明確期限與治療方式 |
| 經歷紀錄 `experiences` | 不和精力、壓力放在一起，於角色頁面以時間軸呈現（狀態欄的「經歷」分頁，§7.1） |

完整定義詳見 07 章。

---

## 7. 狀態欄 UI

```
┌───────────────────────────┐
│ 林小滿  ｜ 直播助理         │
│ 第 12 天 21:40 · 15F · 🌧   │
├───────────────────────────┤
│ 精力 ▓▓▓░░░░░░░ 34          │
│ 壓力 ▓▓▓▓▓▓░░░░ 58          │
│ 🏷 宿醉(6h)                 │
├───────────────────────────┤
│ 💰 ¥312 ｜ 捉襟見肘          │
│ 👗 白色針織上衣、牛仔短裙…    │
│ 🎀 左手腕紅緞帶、工作證       │
├───────────────────────────┤
│ ▸ 人際                      │
│ ▸ 身體細節                  │
│ ▸ 服務紀錄                  │
├───────────────────────────┤
│ 📜 最近紀要                  │
│ D12 21:40 · 15F 星芒工作室   │
│ #運營小魚 #榜一大哥           │
│ 下播後小魚把你叫到茶水間，     │
│ 約了週五 20:00 的飯局。       │
│ ▸ 更早的紀要（4）             │
├───────────────────────────┤
│ 💭 排行榜上的名字，比臉更好記。 │
└───────────────────────────┘
```

- **最近紀要**：顯示最新一筆回合紀要（02 章 §2.2.1）的時間、地點、人物標籤與紀要文字；展開可看到更早的紀要。點擊紀要可跳到對應的正文段落，點擊人物標籤可開啟該 NPC 的通訊錄頁面；有代表形象圖的角色，人物標籤顯示頭像（18 章 §3.3）
- 人物標籤與狀態欄的「在場」照 02 章 §2.2.1「在場的判定」
- 紀要群組在 schema 中定義為 `turn_log` 型別欄位，與其他群組一樣可摺疊、可調整順序
- 數值變動時以短暫的 ± 標示動畫呈現，與「本輪狀態變化」面板（01 章 §4.4）同步
- 群組可由玩家自訂顯示順序與摺疊狀態

### 7.1 分頁

狀態欄的群組與各種面板（帳務、衣櫃、物品、人物頁）依**類別**分在不同的分頁（頁籤），不疊成一欄。上面的示意圖是一個分頁裡的樣子。

```
┌───────────────────────────────────────────────┐
│ 角色狀態｜經濟｜衣著｜物品｜經歷｜人際｜其他      │
├───────────────────────────────────────────────┤
│ （「角色狀態」頁）                               │
│ 精力 ▓▓▓░░░░░░░ 34                              │
│ 壓力 ▓▓▓▓▓▓░░░░ 58                              │
│ 🏷 宿醉(6h)                                     │
│ ── 身體（主角的人物頁面板）──                     │
└───────────────────────────────────────────────┘
```

**分頁由模組宣告，介面只照宣告畫。** 介面不認得任何分頁或模組；換世界觀、加模組都不改介面。

```typescript
/** 一個分頁的定義（模組宣告、世界包可以覆寫） */
interface TabDef {
  id: string        // 類別的英文小寫（condition、money……），不是模組 id；全遊戲一個命名空間
  title: string     // 頁籤上的名稱
  icon?: string
  order?: number    // 小的在前；同 order 照宣告順序
  layout?: 'apps'   // 這一頁的遊戲面板畫成 App 圖示格（M6：手機，11 章 §2）；省略時是一般的清單
}

interface GameModule {
  // …（01 章 §6）
  tabs?: TabDef[]   // 這個模組用到的分頁，各自宣告一份；同 id 以先載入的為準
}

// 狀態欄群組、面板各自寫它放在哪一頁；沒寫的放預設分頁「其他」（id: 'other'，order 1000）
interface StatusGroup { /* … */ tab?: string }
interface PanelDef {
  /* … */
  tab?: string
  badge?(state, subject?): number | null   // 角標（M6：未讀數）；只顯示正整數，唯讀
}

/** 世界包可以覆寫：改名、改圖示、改順序、加新的分頁，或把某個群組、面板改放到別頁 */
interface WorldPack {
  // …
  tabs?: {
    defs?: TabDef[]                  // 依 id 逐欄覆蓋（只寫要改的欄位）
    assign?: Record<string, string>  // 群組或面板 id → 分頁 id
  }
}
```

- **一個面板只在一頁。** 內容分屬兩類時拆成兩個面板（例：主角的人物頁分成「身體」的狀態標籤與「經歷」的時間軸）。
- 好幾個模組可以宣告同一個分頁（例：之後的服務紀錄也放「經歷」頁）；用到的分頁各自宣告，別的模組沒有載入時才不會缺。
- 群組或面板指到沒有人宣告的分頁是程式錯誤（建立遊戲時就報錯）；世界包指到不存在的分頁或沒有載入的群組、面板時不生效，列在資料問題裡。例外（2026-12-21）：指到的群組或面板屬於這一局沒有載入的模組時略過、不算問題（例：魔都迷途把網購放進手機，沒有載入商店模組的局不報錯）；已載入的模組打錯 id 照樣回報。
- 沒有內容的分頁不顯示。人物對話框（別人的人物頁）照同樣的分頁畫。
- **角標**（M6）：面板的 `badge` 畫在 App 圖示或面板標題上；頁籤的角標是這一頁遊戲面板（人物對話框是那個人物的面板）角標的加總。
- **App 格**（M6）：`layout: 'apps'` 的分頁，遊戲面板畫成圖示（圖示、名稱、角標），點了打開面板；狀態欄群組照舊畫在上面。世界包的 `tabs.defs` 也可以寫 `layout`（不合格的值當成沒寫）。
- 手機上頁籤橫向捲動，不換行擠壓。

魔都迷途的分類（M3 起，M5、M6 加的頁標在後面）：

| 分頁 id | 名稱 | 內容 |
|---|---|---|
| `condition` | 角色狀態 | 精力、壓力、狀態標籤；主角人物頁的「身體」 |
| `money` | 經濟 | 錢與帳戶、帳務面板 |
| `clothing` | 衣著 | 形象（穿著、配飾）、衣櫃面板 |
| `items` | 物品 | 物品面板（隨身、容器、消耗品） |
| `history` | 經歷 | 主角的經歷時間軸（§6）；之後的性經歷、服務紀錄 |
| `social` | 人際 | 關係、人物頁的「關係」 |
| `work` | 工作 | 職業、組織（M5） |
| `contracts` | 合約 | 合約、租約與住處（M5） |
| `phone` | 手機 | App 格（`layout: 'apps'`）：訊息、網購；狀態欄「手機」（未讀）（M6，11 章 §2） |
| `shopping` | 購物 | 這裡的店（M6，05 章 §6.5）；網購由魔都迷途的世界包改放到「手機」 |
| `other` | 其他 | 場景、行事曆、沒有分類的 |

想把物品併進衣著的世界，在世界包寫 `"tabs": { "assign": { "inventory.items": "clothing" } }` 即可。決策紀錄見 `dev/adr/0035-狀態欄與面板的分頁.md`。

---

## 8. 世界觀模組化

Schema 驅動也讓**整套世界觀可替換**：另一個世界觀模組可以提供不同的 `status_schema.yaml`、職業資料表與世界書。此功能目前不在開發範圍內，列為待定。

---

## 待確認

- 公式表達式語言的具體語法（採用現成的 expression evaluator 或自訂 DSL）。
- 「姿態」欄位移除後，是否需要以短期狀態標籤保留部分資訊（例：「醉倒」）。
- 身體細節群組的預設顯示與否，應由開局時的內容偏好設定決定（16 章），需確認預設值。
- 內心想法目前由功能模型生成；若文風不夠一致，可改由敘事模型生成，但成本較高。
- 玩家改寫的內心想法是否應注入下一輪 prompt（目前只寫入記憶）。
- 世界觀模組化（替換整套 schema 與設定）是否列入長期目標。
