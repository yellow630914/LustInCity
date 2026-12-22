# M8-stage-data

> 草稿，等決定後補細節（數字在 D6、D7、D10）。

- 交給：lic-data
- 目標：B3 的兩個地點、會籍、療程地點、進修班與培訓班、健身卡、三位新人物。
- 設計書出處：04 章 §4、§12；07 章 §4.2、§4.4；09 章 §1.1、§7；世界書 v2 條目 1（價格）、28；`dev/work/M8-overview.md` §5
- 層：世界觀資料
- 前置：`M8-support`；和 `M8-treatment`、`M8-courses` 並行（照總覽的型別寫，`checkData` 在 `M8-wiring` 才跑得到）
- 可以改的路徑：`engine/src/worlds/lustincity/data/base.json`、`engine/tests/`（多了地點與人物造成的期望）
- 不可以做的事：
  - 不改 `worldbook.json`：條目 28 維持 `audience: 'narrator'`。
  - 會員區的地點描述不寫內情，玩家在地圖上看得到它。
  - 不用真實的校名、地名、品牌。人物寫明確的年齡，不得出現反面的年齡字眼。醫療與培訓的內容保持抽象。
  - 新人物不得被別的資料引用（M7 D10）；`access.holders` 引用的是既有的許曼青，拿掉她時不得丟錯（INV-82）。
  - 不 commit。
- 驗收測試：`engine/tests/pending/M8-stage-data.test.ts`

## 要加的

| 區塊 | 內容 |
|---|---|
| `locations` | `fsic_b3`（上層 `fsic`、從 `fsic_b1` 搭電梯 2 分鐘）；`fsic_b3_inner`（上層 `fsic_b3`、1 分鐘）；`university` 換掉有「（09 章）」的描述，加校名「滬海城市大學」當別名 |
| `modules.access` | 等級 `b3_member`；`places.fsic_b3_inner`；`holders.resident_xu` 加它；拒絕的理由「裡面只接待會員：要會員卡，或由會員帶進去」 |
| `modules.inventory` 目錄 | 會員卡，`components.access.grants: ['b3_member']` |
| `modules.contract.templates` | `b3_membership`（`fee` ¥50,000、擔保人一條敘事條款、`grants` 會員卡）；`course_evening`、`course_training`（`kind: 'course'`，`fee`）；`gym_card`（`rent` 當月費） |
| `modules.contract.desks` | 會籍、培訓班在 `fsic_b3_inner`；進修班在 `university`（`subject` 寫課程 id）；健身卡在 `fsic_1f` |
| `modules.treatment.clinics` | `fsic_b3` ¥3,000–30,000；`fsic_b3_inner` ¥20,000–300,000，附一句：這裡的方案多半要定期回診 |
| `modules.courses.courses` | `evening_business`：週二、四 19:00，2 小時，6 週；`image_training`：每天 10:00，6 小時，2 週，地點 `fsic_b3_inner` |
| `modules.phone.noSignal` | `['fsic_b3_inner']` |
| `modules.hours` | 前廳的營業時段 |
| `characters` | 前廳諮詢師（`fsic_b3`）、班主任與一位同學（`university`），各一到兩句 |

培訓班的合約寫明：可以隨時離開，學費不退；對外名稱用「形象與職能培訓」。
