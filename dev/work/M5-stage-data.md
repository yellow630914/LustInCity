# M5-stage-data

- 交給：lic-data（世界觀資料）
- 目標：照四個題材模組的資料格式，寫魔都迷途的工作室、職業、合約範本、組織事件、住處與租約；補 M4 留下的資料（顧明遠持卡、2307 的描述、老小區的房租 `ref`）。
- 設計書出處：08 章 §4.4（文化原型）、§5.3（機會事件）、§5.4（助理視角）、§6（直播工作室）、§7（職場暗流）；06 章 §6.7–6.8（主播合約、助理勞務協議、租約）；04 章 §3.3、§9；附錄 C 階段 6；世界書 v2 條目 1、6、15–17、21、24–28（直播、經濟基準）；`dev/work/M5-overview.md` §5、決定 D2、D10、D12
- 層：世界觀資料（`engine/src/worlds/lustincity/data/base.json`）
- 前置：`M5-contract`、`M5-organization`、`M5-occupation` 提交（`checkData` 在它們的模組裡）；`M5-housing` 的格式見它的工單（它的檢查要等它提交才會過）。
- 可以改的路徑：
  - `engine/src/worlds/lustincity/data/base.json`
  - `engine/tests/`（把 `engine/tests/pending/M5-stage-data.test.ts` 移到 `engine/tests/M5-stage-data.test.ts`；`M4-stage-data.test.ts` 裡因為 2307 描述或老小區標籤改變而失敗的期望，逐條改並回報）
- 資料格式（照抄，不要自己加欄位）：`dev/work/M5-occupation.md` §1、`dev/work/M5-contract.md` §1、`dev/work/M5-organization.md` §1、`dev/work/M5-housing.md` §1。
- 不可以做的事：
  - 不寫程式；不改模組。
  - 不用真實的城市、城區、地標、公司、平台名稱（滬海市、架空名）；不寫違禁品與犯罪細節；條文與事件文字不寫露骨內容（尺度交給正文與玩家設定，16 章）。
  - 新的人物（可以不加）一律成年、年齡明確寫在資料；名字不和現有人物相近。
  - 文字不得出現反面的年齡字眼（16 章 §1.2）。
- 驗收測試：`engine/tests/pending/M5-stage-data.test.ts` 全部通過；`npm test`、`npm run typecheck` 不變紅。
- 完成時回報：加了哪些資料（id 清單）、數值怎麼定的（引用的世界書條目）、和這張單不一樣的地方。

## 1. 固定的 id（測試與整合測試用到，不要改）

| 種類 | id | 說明 |
|---|---|---|
| 組織 | `org_xingqiao` | 星橋直播工作室：`location: "fsic_15f_studio"`、`type: "studio"`、原型 `sugarcoated_family`、`scale` 8、`hire: "assistant"` |
| 組織 | `org_studio_b` | 15F 第二間工作室（名稱自取）：`location: "fsic_15f_studio_b"`、`type: "studio"`、**同原型** `sugarcoated_family`、`scale` 3（和星橋不同）、`hire: "assistant"` |
| 地點 | `fsic_15f_studio_b` | 新的單位：`parentId: "fsic_15f"`，和 `fsic_15f` 互連 1 分鐘，標籤和星橋一樣（娛樂、直播）；`hours` 照星橋或自訂 |
| 職位（兩間都有） | `assistant` | 助理（名稱可以依工作室不同）：`occupation: "studio_assistant"`、`contract: "assistant_basic"`、`backstage: true` |
| 職位（兩間都有） | `streamer` | 主播：`occupation: "streamer"`、`contract: "streamer_standard"` |
| 職業 | `studio_assistant` | 工作室助理：`category: "service"`、`pay.hourly` 範圍、`shift` 約 6 小時 |
| 職業 | `streamer` | 主播：`category: "gig"`、`pay.revenue` 範圍（每小時的流水）、`pay.commission`（沒有合約時）、`shift` 約 4 小時 |
| 範本 | `assistant_basic` | 助理勞務協議（`kind: "employment"`）：簡單、低綁定（06 §6.8）；只有敘事條款，沒有違約金 |
| 範本 | `streamer_standard` | 主播經紀合作協議（`kind: "employment"`），見 §2 |
| 範本 | `lease_2307` | 2307 小開間的租約（`kind: "lease"`）：`rent`（月租，入門價位，`prepay: 3`）、`deposit`（一個月租金）、敘事條款 |
| 範本 | `lease_old_compound` | 老小區合租房的租約（`kind: "lease"`）：`rent`（2500，`prepay: 0`，和開局的房租相同）、敘事條款；不要 `deposit` |
| 開局合約 | `lease_home` | `world.start.modules.contract.contracts`：`{ id: "lease_home", template: "lease_old_compound", party: 〈房東，名稱或人物 id〉, subject: "old_compound" }` |
| 組織事件 | `substitute_stream` | 機會：頂班。`orgs: ["studio"]`、`positions: ["assistant"]`、`ask`、`offer: { position: "streamer" }` |
| 組織事件 | `patron_dinner` | 升級：大額支持者的飯局（08 §6.4「經理的機會」）。`positions: ["streamer"]`、`ask` |
| 組織事件 | `workplace_incident` | 暗流（08 §7）：`kind: "incident"` |
| 住處 | `fsic_2307` | `{ lease: "lease_2307", landlord: 〈人物 id 或名稱〉, quality: 1.1 左右, card: "card_resident", containers: 至少兩個（衣櫃 `wardrobe`、收納 `storage`） }` |
| 住處 | `old_compound` | `{ lease: "lease_old_compound", quality: 0.9 左右 }`（開局的容器在 `inventory` 的開局資料，不用再寫） |

## 2. 主播合約 `streamer_standard`（06 §6.7）

條款照 06 §6.7 的編號，條文是給人看的原文（繁體、具體、可以帶一點流程喜劇的味道，14 章文風）：

| 編號 | type | 參數 | 隱藏 | 其他 |
|---|---|---|---|---|
| 3.1 | `revenue_share` | `share: [好的一端, 差的一端]`（例 `[0.3, 0.15]`；條文寫平台、工作室、主播三方，主播的那一份用 `{share%}`） | 否 | |
| 4.2 | `min_hours` | `hours: 120` | 否 | 條文可以寫「有效天」的定義（引擎只算時數） |
| 4.3 | `guarantee` | `amount: 4000` | 否 | 條文寫條件（達成 4.2、未違反直播間守則） |
| 5.1 | `account_ownership`（敘事） | — | 否 | 帳號歸工作室 |
| 6.3 | `image_rights`（敘事） | — | `true` | **`trigger: { afterDays: [30, 45], text, stress }`**：發作時的一句（例：片段被剪進別人的廣告） |
| 7.1 | `debt_offset` | `total: [低, 高]`、`monthly` | 否 | 培訓、設備、流量扶持 |
| 9.2 | `penalty` | `amount: [低, 高]`（前期投入 × 3 的意思） | `60`（透明度低於 60 時隱藏） | |

助理約、主播約都寫給兩間工作室用；兩間的條件不同來自各自的文化（`terms`），不要為兩間寫兩份範本。

## 3. 其他資料

- `organization.archetypes`：08 §4.4 的五個原型（`true_family`、`sugarcoated_family`、`cold_fair`、`content_factory`、`chaotic_hustle`），四個數值照抄 08 §4.4，`vibe` 轉繁體。
- `organization.functionTitles`：`*` 寫一般的名稱；`sugarcoated_family` 等原型可以寫自己的叫法（例：運營小姐姐、經紀總監）。九個職能見 08 §4.1。
- 兩間工作室的 `presentedVibe`（剛進去的感覺）、`description`、`facade`、`trueBusiness`、`policies`：同原型但寫出各自的樣子（規模、老闆、空間）；`trueBusiness` 是看穿之後才給 AI 的。
- `organization.events`：§1 的三個之外可以再加（例：08 §6.4 的業績攀比 `escalation`、意外入鏡 `opportunity`），機率是**每小時**（一班 4–6 小時；頂班大約幾週一次、升級大約一兩週一次的量級）。`text` 是系統紀錄的一句，`hook` 給正文的方向。
- `organization.decline`：可以改寫三檔的 `text` 成工作室的說法（數值照預設或微調）。
- `occupation.categories`：五個類別的預設一班（formal 8/25、service 8/30、gig 4/25、gray 6/35、underground 4/40 之類）。
- `housing`：§1 的兩個住處；`world.start.modules.housing.homes = ["old_compound"]`。
- `economy` 開局：房租 `rent` 加 `"ref": "lease_home"`（金額不變，和 `lease_old_compound` 的 `rent` 相同）。
- `access.holders.manager_gu = ["hotel_guest", "resident"]`（決定 D12）。
- 地點：`fsic_2307` 的描述拿掉「還不能租下」，寫房子本身（月租寫不寫都可以，介面的註記會顯示）；`old_compound` 拿掉靜態標籤「住處」（`housing` 的功能標籤會補上；搬走後就不是住處了）；新增 `fsic_15f_studio_b`。
- 人物（可選）：兩間工作室各一位運營之類的人物（成年、年齡明確、`location` 在工作室）。

## 驗收（`engine/tests/pending/M5-stage-data.test.ts`）

- 四個模組的 `checkData` 都沒有問題。
- §1 的 id 都在、格式對；兩間工作室同原型、規模不同、都有兩個職位且職業與範本存在。
- 主播合約的條款類型與隱藏、6.3 的發作天數在 20–60 天；助理約沒有違約金。
- 組織事件的三個 id 與種類；職位與 `offer.position` 對得上。
- 原型的數值照 08 §4.4。
- 住處與開局合約、開局房租的 `ref` 與金額一致；2307 的卡是住戶卡、月租在入門價位（2,500–6,000）。
- 顧明遠持卡；2307 的描述沒有「還不能租下」；老小區沒有靜態的「住處」標籤。
