# M6-stage-data

- 交給：lic-data（世界觀資料）
- 目標：照 `phone`、`shop` 兩個題材模組的資料格式，寫魔都迷途的店與商品（B1 拆出生鮮超市、便利店、藥妝店三個下層地點，1F 精品店，一個架空的網購平台）、營業時段、「在這裡購物」的標籤、手機的開局聯絡人與主動傳訊息的參數、購物 App 放進手機分頁。
- 設計書出處：05 章 §6.1、§6.1.1、§6.2（商店）；04 章 §6.5（標籤）；11 章 §2、§5（通訊錄、主動傳訊息）；附錄 C 階段 7；世界書 v2 條目 27（四季國際中心：B1–B2 生活機能層的業態、1 層的精品店）；`dev/work/M6-overview.md` §5、決定 D5、D6、D8、D10、D12
- 層：世界觀資料（`engine/src/worlds/lustincity/data/base.json`）
- 前置：沒有（可以和 M6-phone、M6-shop 同時做）。模組的 `checkData` 在 `M6-phone`、`M6-shop` 裡，那兩張單提交之前，驗收測試的模組檢查不會過（先照格式寫，等它們提交再跑）。
- 可以改的路徑：
  - `engine/src/worlds/lustincity/data/base.json`
  - `engine/tests/`（把 `engine/tests/pending/M6-stage-data.test.ts` 移到 `engine/tests/M6-stage-data.test.ts`；既有測試因為新增地點、標籤而失敗的期望，逐條改並回報）
- 資料格式（照抄，不要自己加欄位）：`dev/work/M6-shop.md` §1、`dev/work/M6-phone.md` §1；營業時段照 `world.modules.hours.places` 既有的寫法；分頁照 `TabLayout`（`engine/src/world/types.ts`）。
- 不可以做的事：
  - 不寫程式；不改模組。
  - 不用真實的城市、城區、地標、公司、品牌、平台名稱（滬海市、架空名）。網購平台不得叫淘寶、天貓、京東、拼多多、唯品會、得物、抖音商城、小紅書、閒魚，也不要只改一個字；商品不寫真實品牌（「名牌包」「進口面霜」這種說法就好）。
  - 不賣違禁品、處方管制藥品；藥妝店只有成藥、保養品、化妝品、日用品。
  - 文字不得出現反面的年齡字眼（16 章 §1.2）；不寫露骨內容。
- 驗收測試：`engine/tests/pending/M6-stage-data.test.ts` 全部通過；`npm test`、`npm run typecheck` 不變紅。
- 完成時回報：加了哪些資料（id 清單）、價格怎麼定的（引用的世界書條目與目錄）、和這張單不一樣的地方。

## 1. 固定的 id（測試與整合測試用到，不要改）

| 種類 | id | 說明 |
|---|---|---|
| 地點 | `fsic_b1_market` | 生鮮超市（名稱自取）：`parentId: "fsic_b1"`、`level: -1`、和 `fsic_b1` 互連 1–3 分鐘、標籤含「商店」 |
| 地點 | `fsic_b1_cvs` | 便利店（名稱自取）：同上；**24 小時**（`hours` 不寫 `open`） |
| 地點 | `fsic_b1_drugstore` | 藥妝店（名稱自取）：同上 |
| 地點 | `fsic_1f_boutique` | 精品店（名稱自取）：`parentId: "fsic_1f"`、`level: 1`、和 `fsic_1f` 互連 1 分鐘、標籤含「商店」 |
| 店 | `shop_market` | `location: "fsic_b1_market"`：生鮮、蔬果、蛋奶、米麵、調味、冷凍食品 |
| 店 | `shop_cvs` | `location: "fsic_b1_cvs"`：**一定要有「便利店飯糰」¥8**（目錄 `rice_ball`）；咖啡、能量飲料、雨傘照目錄名稱與價格；其他（泡麵、礦泉水、零食、日用品）自訂 |
| 店 | `shop_drugstore` | `location: "fsic_b1_drugstore"`：止痛藥、解酒藥照目錄名稱與價格；保養品、化妝品、衛生用品自訂 |
| 店 | `shop_boutique` | `location: "fsic_1f_boutique"`：至少一樣 ¥3000 以上（大額要確認，01 §3.6；例：名牌包、真絲洋裝、腕錶）；其他 ¥300 以上；不寫 `owner`（店員不是人物） |
| 店 | `shop_online` | 網購平台（**名稱自取、架空**）：沒有 `location`；`deliveryHours: 24`；衣物（照目錄的名稱與價格，例：連身洋裝、薄外套、高跟鞋）、直播用品（補光燈、手機支架）、日用品，至少 10 樣 |

## 2. 其他資料

- 營業時段（`modules.hours.places`）：時段 id 是 `late_night`（02–06）、`morning`（06–09）、`day`（09–18）、`evening`（18–22）、`night`（22–02）。
  - `fsic_b1_market`：`["morning", "day", "evening"]`
  - `fsic_b1_cvs`：不寫 `open`（一直開；`ambiance` 可以寫）
  - `fsic_b1_drugstore`：`["day", "evening"]`
  - `fsic_1f_boutique`：`["day", "evening"]`
- `modules.shop`：
  - `shops`：§1 的五家（都不寫 `owner`：店員不是世界包的人物；議價照基礎機率）。實體店各至少 5 樣、網購至少 10 樣。商品的 `kind` 是「衣物」「消耗品」「其他」；吃的、喝的、藥、保養品是「消耗品」；衣物寫 `wear`（照 `modules.inventory` 的穿著部位）與 `style`。每樣一句 `description`（可以省略）。
  - **商品名稱對到目錄（`modules.inventory.items` 的 `name` 或 `aliases`）時，價格要和目錄一樣**（`create_item` 用目錄的價格；I9）。
  - 價格照世界書條目 0（物價以現實的大城市為藍本）與目錄的量級：便利店 ¥3–40、超市 ¥5–120、藥妝店 ¥20–400、精品店 ¥300–30,000、網購 ¥10–1,500。
  - `openTags`：`["商店", "百貨", "市場", "攤位", "商圈", "夜市"]`（決定 D8）。
  - `delivery`：`{ "hours": 24 }`（不寫 `pickup`：送到最新的住處；決定 D10）。
  - `haggle`：照預設（可以不寫；寫的話 `chance: 0.4`、`multiplier: 0.85`、`min: 0.7`、`cooldownHours: 24`、`failAffinity: -2`；決定 D11）。
  - `maxGoods`：照預設（可以不寫）。
- 地點的標籤：`fsic_b1` 加「商店」（B1 還有描述裡的麵包店、家電賣場等，「在這裡購物」照樣能開；決定 D12）；`shopping_district` 加「商圈」。`fsic_b1` 的描述保留；可以補一句「往裡走是超市、便利店與藥妝店」。
- `modules.phone`（決定 D5）：
  - `proactive`：`{ "perDay": 0.5, "minAffinity": 10, "hours": [9, 23], "reasons": [3–6 句一般的理由] }`（例：「問你吃過飯沒」「分享一張路上拍的照片」「抱怨今天的工作」）。
  - `people.roommate_zhou.reasons`：3–6 句周以寧自己的理由（照她的人物設定：合租的室友、生活上的小事，例：「問你晚上回不回來吃飯」「說冰箱裡的牛奶要過期了」）。
- `start.modules.phone`：`{ "contacts": ["roommate_zhou"] }`。
- `tabs`：`{ "assign": { "shop.online": "phone" } }`（購物 App 放進手機分頁；決定 D6）。

## 驗收（`engine/tests/pending/M6-stage-data.test.ts`）

- `phone`、`shop` 的 `checkData` 沒有問題；整個世界包沒有資料問題。
- §1 的地點：上層、層、互連、標籤；營業時段（便利店凌晨 3 點開著；超市、藥妝店、精品店凌晨 3 點沒開、早上 10 點開著）。
- §1 的店：地點、便利店的飯糰 ¥8、精品店有 ¥3000 以上的商品、網購平台沒有地點、送達 24 小時、至少 10 樣、名稱不是真實的平台。
- 對到目錄的商品，價格和目錄一樣。
- `openTags` 含「商店」「商圈」；`fsic_b1` 的標籤有「商店」、商圈有「商圈」。
- 手機：開局聯絡人只有周以寧；主動傳訊息的參數；周以寧的理由。
- `tabs.assign` 把網購放進手機；在遊戲裡網購面板在手機分頁。
- 遊戲裡：在便利店，這裡的店是 `shop_cvs`；在 B1 有「在這裡購物」的按鈕（提示底下有 3 個地方有商品清單）。
- 新的文字沒有「上海」。
