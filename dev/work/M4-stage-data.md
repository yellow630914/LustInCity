# M4-stage-data

- 交給：lic-data
- 目標：照 `core.space`、`access`、`hours`、`encounters` 的資料格式，寫四季國際中心與城市的資料：大樓的層級與樓層、單位、電梯與地鐵的連結、中文標籤、功能標籤對照、門禁表與門禁卡、時段表與氛圍、偶遇表、大樓的人物、樓層固定的知識條目。
- 設計書出處：04 章 §2、§3.3、§4.1、§5、§7、§8、§10；世界書 v2 條目 27（`source/worldbook_v2_四季國際中心.json`）；`dev/work/M4-overview.md` §5、決定 D8、D9、D10、D11、D12；各模組工單的「資料」一節（`M4-core.md` §1、§4，`M4-access.md` §1，`M4-hours.md` §1，`M4-encounters.md` §1）
- 層：世界觀資料（`engine/src/worlds/lustincity/data/`）
- 前置：`M4-core`、`M4-access`、`M4-hours`、`M4-encounters` 都已提交（`checkData` 要用）。
- 可以改的路徑：
  - `engine/src/worlds/lustincity/data/base.json`
  - `engine/tests/M4-stage-data.test.ts`（把 `engine/tests/pending/M4-stage-data.test.ts` 移過來）
  - `engine/tests/M3-life-data.test.ts`：「目錄沒有會改變規則的組件」改成「只有 `card_` 開頭的門禁卡有 `access`，而且只有 `access`」（逐條寫原因回報）
  - 其他因為資料改變而失敗的既有測試的**期望**（例：固定了地點清單或分鐘數）；只改正當的差異，逐條回報
- 不可以做的事：
  - 不改程式（`engine/src/` 的 `.ts`）；資料格式不夠用時寫 bug 報告（`dev/bugs/`），不要自己加欄位。
  - **不改現有地點的 id 與名稱**（測試、e2e、存檔都靠它們）；新地點加在既有地點之後（順序影響同分路徑與冒煙測試）。不改開局（林夏仍從老小區 09:00 開始，沒有門禁卡）。
  - 不寫真實地名、高校名、地標名（滬海市；城區與地標用架空名）；不全文複製世界書。
  - 人物一律成年，年齡明確寫在資料（不寫反面年齡字眼）；名字不和現有人物（林夏、周以寧、阿Ken）相近。
  - B3、塞壬、盲區路線、居住選項（租下）不做（M8、M9、M5）。
- 驗收測試：`engine/tests/pending/M4-stage-data.test.ts` 全部通過；`npm test`、`npm run typecheck` 全綠。
- 完成時回報：改了哪些地方、新增的地點與人物清單、改了哪些既有測試的期望（逐條原因）、資料格式不夠用的地方。

## 要做的事

### 1. 地點（`base.json` 的 `locations`）

既有的九個地點 id 與名稱不變；改的只有：加 `parentId`、`level`、`links` 的 `via`、標籤改中文。新地點的 id **照下表**（測試用它們）；名稱、別名、描述由你照世界書條目 27 與 04 §3.3 寫（名稱不能和既有地點或別名重複）。

| id | 名稱（建議） | 上層 | level | 備註 |
|---|---|---|---|---|
| `fsic` | 四季國際中心 | — | — | 新：整棟大樓（外面的廣場與正門）；連 `fsic_1f` 1 分鐘 |
| `fsic_garage` | 四季國際中心 B4-B5 車庫 | `fsic` | -4 | 新 |
| `fsic_b1` | （不變） | `fsic` | -1 | |
| `fsic_1f` | （不變） | `fsic` | 1 | |
| `fsic_hotel` | 四季國際中心 2-10F 酒店 | `fsic` | 2 | 新；門禁 `hotel_guest` |
| `fsic_mixed` | （不變） | `fsic` | 11 | 公開（決定 D11） |
| `fsic_15f` | 四季國際中心 15F | `fsic_mixed` | 15 | 新：白天辦公、晚上娛樂的一層 |
| `fsic_15f_startup` | （新創公司的名字） | `fsic_15f` | — | 新；白天開 |
| `fsic_15f_trade` | （貿易公司的名字） | `fsic_15f` | — | 新；白天開 |
| `fsic_15f_ktv` | （KTV 的名字） | `fsic_15f` | — | 新；晚上開 |
| `fsic_15f_club` | （會所的名字） | `fsic_15f` | — | 新；晚上開 |
| `fsic_15f_studio` | （直播工作室的名字） | `fsic_15f` | — | 新；晚上開（工作室的組織資料是 M5 的事，這裡只是地點） |
| `fsic_res` | （不變） | `fsic` | 21 | 門禁 `resident` |
| `fsic_23f` | 四季國際中心 23F | `fsic_res` | 23 | 新 |
| `fsic_2307` | 2307 小開間 | `fsic_23f` | — | 新；描述裡寫租金與格局（居住選項 M5） |
| `fsic_top` | 四季國際中心 41-50F 高區 | `fsic` | 41 | 新；門禁 `high_zone` |
| `fsic_41f` | 四季國際中心 41F | `fsic_top` | 41 | 新 |
| `expo_center` | （漫展會場的架空名） | — | — | 新：城市節點（04 §10.1），連 `fsic_1f` 60 分鐘、地鐵 |

連結（雙向寫一邊就好；分鐘照 04 §6.3 的 1–5 分鐘）：

- 大樓裡跨樓層的一律 `via: "電梯"`：`fsic_1f` ↔ `fsic_garage`、`fsic_hotel`、`fsic_mixed`、`fsic_res`、`fsic_15f`、`fsic_23f`、`fsic_top`、`fsic_41f`；既有的 `fsic_mixed` ↔ `fsic_res` 也加 `via: "電梯"`。`fsic_1f` ↔ `fsic_b1` 寫 `via: "手扶梯"`。**`fsic_23f` ↔ `fsic_1f` 一定要有直達的電梯連結**（附錄 C 驗證一）。
- 同一層裡的（樓層 ↔ 單位、區 ↔ 樓層、`fsic` ↔ `fsic_1f`）不寫 `via`，1 分鐘。
- 大樓與城市節點之間、城市節點之間：既有的分鐘不變，加 `via: "地鐵"`（走路就到的不加）。

標籤（中文，決定 D10）：`building` → 大樓、`public` → 公共、`city` → 城市、`home` → 住處；新地點照性質標（例：KTV「娛樂」、會所「娛樂」、新創公司「辦公」、2307「住宅」），一個地點 1–4 個。

### 2. 模組資料（`base.json` 的 `modules`）

- `core.space`：`{ "featureTags": { "shop": ["商店"], "residence": ["住處"] } }`。
- `access`：
  - `levels`：`hotel_guest`（名稱「酒店」）、`resident`（「居住層」）、`high_zone`（「高區」），`order` 依序；每個寫一句 `denied`（例：「電梯不會停在 41 樓：要高區住戶卡」）。
  - `places`：`fsic_hotel: hotel_guest`、`fsic_res: resident`、`fsic_top: high_zone`。
  - `holders`：§4 新增的居住層住戶（`resident`）；其他照人物設定。
  - `escort`：`{ "minAffinity": 0 }`。
- `hours.places`：15F 的五個單位（照 04 §5 的 F15：白天新創公司、貿易公司；夜晚 KTV、會所、直播工作室，時段 id 用框架預設的 `late_night / morning / day / evening / night`）；`fsic_15f`、`fsic_1f`、`fsic_res`、`fsic_23f` 各時段的氛圍（一句，20–50 字）。城市節點與 24 小時的設施不寫 `open`。
- `encounters.tables`：
  - `elevator`：`on.via: ["電梯"]`，`chance` 0.3–0.4；條目 10 個左右：小插曲至少 6 個（外賣騎手、遛狗的住戶、深夜喝醉的人、保潔、拎補光燈的主播……，用 `parts` 分時段），反覆出現的小梗至少 1 個（`weight` 小於 1、沒有 `cooldown`、不是 `once`，04 §7.5），短場景（`form: "scene"`、`npc`、`hook`、`cooldown` 至少 720）至少 2 個，用 §4 的人物。
  - `subway`：`on.via: ["地鐵"]`，`chance` 0.1–0.2；小插曲 3–5 個（早高峰、末班車……）。
- `inventory.items`：加三張卡（只有 `access` 組件；不放進開局）：`card_resident`「住戶門禁卡」`{ "access": { "grants": ["resident"] } }`、`card_hotel`「酒店房卡」`["hotel_guest"]`、`card_high`「高區住戶卡」`["high_zone", "resident"]`。價格不寫。

### 3. 知識條目（`base.json` 的 `lore`）

一條常駐或以「樓、電梯、四季」為關鍵字的條目（`tasks`：意圖解析、正文、萃取）：「大樓的樓層是固定的：B5–50F；新出現的地方掛在既有的樓層或區域底下，不要新增樓層，也不要寫出繞過門禁的通道」（照提示詞的口吻寫；ADR 0019、0021）。

### 4. 人物（`base.json` 的 `characters`，決定 D12）

照世界書條目 27 與 04 §8 加 2–4 個大樓的人物：至少一個住在 `fsic_23f`（`locationId`）、持 `resident`（寫進 `access.holders`），可以帶主角上樓；其他的分在大堂、15F。每個人：成年、年齡明確（數字）、一兩句描述、別名。不加進 `start.npcIds`（開局不認識）。

## 驗收測試

`engine/tests/pending/M4-stage-data.test.ts`：

- 各模組的 `checkData` 沒有問題（`kernel.dataProblems` 是空的，四個模組都載入時）。
- 既有地點的 id 與名稱不變；表裡的新地點都在；層級（`fsic_23f` 在 `fsic_res` 在 `fsic` 裡；`fsic_15f` 的五個單位）；`level`。
- `fsic_23f` ↔ `fsic_1f` 有 `via: "電梯"` 的連結；大樓與老小區之間 `via: "地鐵"`；路程：老小區 → 23F 經地鐵、電梯。
- 標籤都是中文（沒有 `building`、`public`、`city`、`home`）。
- 門禁：三個等級、三個區域；三張卡只有 `access` 組件、不在開局；至少一個持 `resident` 的人物住在 `fsic_23f`。
- 時段：15F 白天開的有兩個、晚上開的有三個，互不重疊。
- 偶遇：電梯表有小插曲、短場景、沒有冷卻的小梗；地鐵表。
- 人物都成年；新增的 2–4 個都在大樓裡（`locationId` 是 `fsic` 開頭）；沒有新的開局人物；`featureTags` 有 `shop`；知識條目（意圖解析與萃取都看得到、提到樓層）。
