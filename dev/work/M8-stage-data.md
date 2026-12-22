# M8-stage-data

> 草稿。

- 交給：lic-data
- 目標：B3 的兩個地點、會籍、可以談療程的地點、培訓班的氛圍條目、一位諮詢師。
- 設計書出處：04 章 §4、§12；07 章 §4.2、§4.4；世界書 v2 條目 1（價格）、28；`dev/work/M8-overview.md` §5；ADR 0048 §5
- 層：世界觀資料
- 前置：`M8-support`；和 `M8-treatment` 並行（照總覽的型別寫，`checkData` 在 `M8-wiring` 才跑得到）
- 可以改的路徑：`engine/src/worlds/lustincity/data/base.json`、`engine/tests/`（多了地點與人物造成的期望）
- 不可以做的事：
  - 不改 `worldbook.json`：條目 28 維持 `audience: 'narrator'`（除非 T4 沒過、總指揮另外指示）。
  - 會員區的地點描述不寫內情，玩家在地圖上看得到它。
  - 不寫「這裡沒有訊號」：手機照樣收得到訊息，會打架。
  - 不用真實的校名、地名、品牌。人物寫明確的年齡，不得出現反面的年齡字眼。醫療與培訓的內容保持抽象。
  - 新人物不得被別的資料引用（M7 D10）；`access.holders` 引用的是既有的許曼青，拿掉她時不得丟錯（INV-82）。
  - 不 commit。
- 驗收測試：`engine/tests/pending/M8-stage-data.test.ts`

## 要加的

| 區塊 | 內容 |
|---|---|
| `locations` | `fsic_b3`（上層 `fsic`、從 `fsic_b1` 搭電梯 2 分鐘）；`fsic_b3_inner`（上層 `fsic_b3`、1 分鐘）；`university` 換掉有「（09 章）」的描述，加別名「滬海城市大學」 |
| `modules.access` | 等級 `b3_member`；`places.fsic_b3_inner`；`holders.resident_xu` 加它；拒絕的理由「裡面只接待會員：要會員卡，或由會員帶進去」 |
| `modules.inventory` 目錄 | 會員卡，`components.access.grants: ['b3_member']` |
| `modules.contract` | 範本 `b3_membership`（`fee` ¥50,000、擔保人一條敘事條款、`grants` 會員卡）；`desks` 一筆，在 `fsic_b3_inner` |
| `modules.treatment.clinics` | `fsic_b3` ¥3,000–30,000；`fsic_b3_inner` ¥20,000–300,000，附一句「這裡的多半要定期回來保養」；`hospital` ¥3,000–30,000 |
| `modules.hours` | 前廳的營業時段與氛圍 |
| `lore` | `siren_training`，見下 |
| `characters` | 葉映真，32 歲，前廳諮詢師，常駐 `fsic_b3`，一到兩句 |

## 培訓班的條目

`audience: 'narrator'`、`tasks: ['narration']`，關鍵詞：培訓、學員、教室、形象課、會員區。400 字以內，寫這些：

- 對外叫「形象與職能培訓」；裡面實際在教什麼，用一句抽象的話帶過，細節看條目 28。
- **課程模板**：儀態與形體、妝容與鏡頭、說話與應對、情境練習、遇到麻煩怎麼脫身。一天大概怎麼過（上午、下午、收課）。
- **氛圍**：同班是什麼樣的人、老師怎麼說話、鏡子與燈光、大家不太問彼此的本名。
- 上課時手機統一收在門口的櫃子裡，下課或要走時自己拿。
- 長短、上幾堂、收多少錢由正文決定；**隨時可以走**，沒有人攔。
- 結業時會有人來看、來開條件，要不要答應由玩家決定。
- 學到什麼不寫成數值，正文寫出來就好。
