# M3-life-data

- 交給：lic-data
- 目標：魔都迷途的 M3 資料：`base.json` 的 `modules`（物品目錄、標記、衣櫃部位、服裝規範、洗衣地點、身體的檔位與狀態標籤範本、經濟的生活檔次與參數）與 `start.modules`（林夏開局的錢、固定支出、生活檔次、身上與衣櫃裡的衣服、套裝、精力壓力、和周以寧的關係）。
- 設計書出處：05 章 §2.1、§4.1、§4.4、§4.5；06 章 §3.1、§3.3；07 章 §2.2–2.4；12 章 §1；附錄 A（`economy.monthly_expenses`、`dress_codes`）；03 章 §2（精力的檔位）；`dev/work/M3-overview.md` §5、§8（D13、D14）；各模組工單的「世界資料」一節（**格式以工單為準**）：`dev/work/M3-body.md` §2、`M3-economy.md` §2、`M3-inventory.md` §2、`M3-wardrobe.md` §2、`M3-relations.md` §1
- 層：世界觀資料（`engine/src/worlds/lustincity/data/`）
- 前置：`M3-body`、`M3-economy`、`M3-inventory`、`M3-wardrobe`、`M3-relations` 都已提交（資料用它們的 `checkData` 檢查）。`M3-core` 已經讓世界包能放 `modules`。
- 可以改的路徑：
  - `engine/src/worlds/lustincity/data/base.json`（只加 `modules` 與 `start.modules`；不改其他欄位）
  - `engine/tests/M3-life-data.test.ts`（把 `engine/tests/pending/M3-life-data.test.ts` 移過來，必要時補）
- 不可以做的事：
  - 不改程式（模組、kernel、pipeline、ui）；格式不夠用時回報，不自己加欄位。
  - 不寫真實的地名、商場名、高校名（滬海市的架空名照 `base.json` 已有的寫）；品牌名不用（「快時尚的 T 恤」而不是真實品牌）。
  - 狀態標籤、物品的描述保持抽象（違禁品、犯罪、醫療細節不寫；16 章）；不寫反面年齡字眼。
  - 不 commit。
- 驗收測試：`engine/tests/pending/M3-life-data.test.ts` 全部通過；`npm test`、`npm run typecheck` 不變紅。
- 完成時回報：加了哪些資料（數量）、測試結果、格式不夠用的地方。

## 要寫的資料

### 1. `modules.body`

- `bands.stamina`：03 §2：`0 筋疲力盡`、`21 疲憊`、`51 尚可`（可以再加 `81 精神很好`）。
- `bands.stress`：`0 平靜`、`30 有點緊繃`、`60 壓力很大`、`85 快撐不住`。
- `sleep`：`{ perHour: 10, wake: '07:00', stressPenaltyAt: 70, stressPenalty: 0.7 }`（07 §2.2）。
- `slump`：`{ resetTo: 60, tag: '擺爛', blocks: [] }`；`exhausted.tag`：「精疲力盡」；`defaultHours: 24`。
- `statusTemplates`：07 §2.4 的範例改成工單的格式（`id`、`name`、`aliases`、`description`、`hours` 或 `untilTreated`、`staminaMax`、`recovery`、`stressDaily`、`look`、`visible`）：
  - `hangover` 宿醉（12 小時、精力上限 −20、看得出來：眼睛浮腫、帶著酒氣）
  - `cold` 感冒（72 小時、精力上限 −15、看得出來：鼻子紅、說話帶鼻音）
  - `lumbar_strain` 腰肌勞損（要治療、睡覺恢復 −5）
  - `injured` 受傷（要治療、精力上限 −30、看得出來）
  - `std_generic` 感染（要治療、每天壓力 +10；描述保持抽象）
  - `post_op` 術後恢復（要治療、精力上限 −40、看得出來）
  - 再加幾個常見的日常標籤：`sunburn` 曬傷、`sprain` 扭傷、`insomnia` 失眠（每天壓力 +3、睡覺恢復 −10）、`hoarse` 嗓子啞了。
  - `blocks` 先都不寫（M3 還沒有對應的行動指令；之後的模組補）。07 YAML 的 `action_cost_mod`、`treatment` 不轉（寫進 `description`）。

### 2. `modules.economy`

- `currency`：`{ prefix: '¥', suffix: '' }`。
- `payOrder`：`['cash', 'wallet', 'bank']`。
- `lifestyle`：06 §3.1 / 附錄 A：
  - `food`：`frugal` 極限節約 1200（`recovery: 0.9`）、`standard` 日常標準 2500、`social` 社交達人 5000
  - `transport`：`public` 公共交通 300、`mixed` 公共交通＋偶爾網約車 800、`car` 駕車出行 2000
  - `lifestyleNames`：`{ food: '飲食', transport: '交通' }`
- `majorAmount: 3000`（決定 D7）、`overdueStress: 10`、`billLookaheadDays: 7`。
- `wealthBands`：`0 身無分文`、`1 捉襟見肘`（03 §7 的例子）、`5000 勉強過活`、`20000 手頭寬裕`、`100000 小有積蓄`。
- `leverage`：`{ per: 1000, points: 10, max: 60 }`；`personalLoan`：`{ minScore: -20, yuanPerPoint: 100 }`。

### 3. `modules.inventory`

- `marks`：`wet` 濕了（3 小時、`cleared: '乾了'`）、`dirty` 髒了（`washable`、`cleared: '洗乾淨了'`）、`damaged` 破了、`stained` 沾了污漬（`washable`）。
- `items`（目錄）：30–50 件，價格照 06 §3 的滬海經濟基準（`price` 元）。`components.wearable.slot` 用衣櫃部位的 id；`formality`（0–100）、`exposure`（暴露的加減，一般 −10～+20）、`style`（正式、休閒、可愛、性感、運動……）、需要時 `identifying`。至少要有：
  - 林夏的衣服（開局用）：日常一套（T 恤、牛仔褲、帆布鞋、運動內衣、內褲）、上班面試一套（白色襯衫、黑色窄裙、肉色絲襪、低跟鞋、米色風衣、一套成對的內衣褲）、睡衣、一件連身洋裝（`slot: 'dress'`）、外套、帆布包或通勤包（`slot: 'bag'`）。
  - 其他常見衣物（之後商店用）：針織上衣、短裙、高跟鞋、運動服、絲巾、耳環……
  - 消耗品：止痛藥（`consumable: { stamina: 5 }`）、解酒藥、咖啡（`{ stamina: 10 }`）、便利店飯糰、能量飲料（`{ stamina: 15, stress: 3 }`）。
  - 一般物品：手機、錢包、鑰匙、雨傘、化妝包（沒有組件或 `giftable`）。
  - **不要**放門禁卡、證件、合約這類（它們由之後的系統發放）。

### 4. `modules.wardrobe`

- `slots`：照 `M3-wardrobe.md` §2 的預設清單寫一份（可以調名稱、`bare`、`formality`）。
- `minutes`：`{ single: 2, outfit: 10, tidy: 5, wash: 60 }`。
- `laundry`：`['old_compound', 'fsic_b1']`（合租房的洗衣機、B1 的洗衣店）。
- `dressCodes`（附錄 A）：
  - `office_formal`：「商務正裝，不能穿運動服」，`check { formalityMin: 60, exposureMax: 30 }`，`locations: ['riverside_office']`
  - `hotel_lobby`：「衣衫不整會引來保全的目光」，`locations: ['fsic_1f']`
  - `nightclub`：「不收穿拖鞋短褲的人」，`locations`：照 `base.json` 的地點描述選夜生活的地點（例：`fsic_mixed`），沒有合適的就不寫 `locations`。

### 5. `start.modules`（林夏的開局）

- `body`：`{ stamina: 75, stress: 35 }`（剛搬來、錢緊）。
- `economy`（決定 D13）：
  - `accounts`：`cash` 現金 300、`wechat` 微信錢包（`wallet`）150、`bank` 銀行卡 2650（合計 3100）。
  - `expenses`：`rent` 房租 2500 每月月底（`dueDay: -1`）從 `bank`，`locked: true`，類別「住房」；`utilities` 水電網路通訊 400 每月 15 日從 `bank`，`locked: true`，類別「固定雜項」。
  - `lifestyle`：`{ food: 'frugal', transport: 'public' }`（每天 ¥50）。
  - 驗算：不賺錢的話，到 9/30 生活費共 ¥1,450、9/15 水電 ¥400，銀行卡剩 ¥1,250 < 房租 ¥2,500 → 月底逾期（附錄 C 的驗證情境）。改數字時要保持這個結果。
- `inventory`：
  - `containers`：`carried` 隨身、`home_closet` 合租房的衣櫃（`kind: 'wardrobe'`、`location: 'old_compound'`）、`home_room` 合租房的房間（`kind: 'storage'`、`location: 'old_compound'`）。
  - `items`（用固定的 id，例：`it_tee`、`it_jeans`；套裝要引用）：身上穿的日常一套與內衣褲在 `carried`；手機、錢包、鑰匙在 `carried`；上班一套、睡衣、洋裝等在 `home_closet`；雜物在 `home_room`。
- `wardrobe`：
  - `worn`：身上那套日常衣服的 id（都在 `carried`）。
  - `presets`：`{ id: 'pre_work', name: '上班裝', items: [白色襯衫、黑色窄裙、肉色絲襪、低跟鞋、成對的內衣褲 的 id] }`、`{ id: 'pre_casual', name: '休假裝', items: [日常一套的 id] }`、`{ id: 'pre_sleep', name: '睡衣', items: [...] }`。
- `relations`（決定 D14）：`{ roommate_zhou: { affinity: 20, trust: 15, attitude: '把你當成好相處的室友，但不太過問你的事' } }`。

## 驗收測試

`engine/tests/pending/M3-life-data.test.ts`：

- 五個模組的 `checkData` 對魔都迷途的資料都沒有問題（`kernel.dataProblems(world)` 是空的）。
- 開局：錢合計 3100、房租 2500 月底從銀行卡、生活檔次每天 50；身上穿的看得到（外觀不是空的、內衣褲在看不到的那一層）；「上班裝」的每一件都在目錄與開局物品裡、在合租房的衣櫃；周以寧的關係。
- 目錄沒有會改變規則的組件（`access`、`evidence`、`fixture`、`device`）。
- 服裝規範：濱江金融區辦公區有正裝要求；穿「上班裝」通過 `dressCheck('office_formal')`、穿日常一套不通過。
- 驗算：等到 9/30，房租逾期。
- 資料裡沒有真實地名（`上海`、`陸家嘴`、`徐家匯`、`南京路`……用測試裡的清單）。
