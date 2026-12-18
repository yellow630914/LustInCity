# M5「第一個完整玩法」分析設計與拆工

- 寫的人：lic-architect（2026-12-18）
- 範圍：`dev/plan.md` M5——組織、職業、合約（06 §6、08 章）＋工作室原型資料；職位清單與 `change_position`（要確認）、批次上班與中斷交棒、隱藏條款；M4 留下的居住選項（04 §9，決定 D3）、營業時段的員工例外（04 §5）、顧明遠持卡、05 §3.3 設備欄。驗收是附錄 C 階段 6。
- 相關 ADR：`dev/adr/0041-M5新掛點（安靜的地點動作、穩定雜湊）.md`（核心框架要加的掛點）、`dev/adr/0042-M5組織職業合約住處的模組設計取捨.md`（模組設計的取捨）。
- 這份是總覽：每個模組完整的欄位、指令、事件與驗收寫在各自的工單（`dev/work/M5-*.md`）。兩邊不一致時**以工單為準**。

---

## 0. 一頁看完

| 工單 | 交給 | 層 | 做什麼 | 前置 |
|---|---|---|---|---|
| `M5-core` | lic-architect | 核心框架 | 安靜的地點動作（`ActionDef.quiet`、`runAction` 的 `describe`）、穩定雜湊 `stableUnit`、測試模組改名（`test_sign_contract` 等，讓出 `sign_contract`、`contract_signed`）、architecture §27 與貢獻點表、不變式 | M4 全部提交 |
| `M5-support` | lic-feature | 題材（改既有） | `economy`：`charge`、`end_expense`、固定支出的 `locked`/`ref`/`start`；`inventory`：`grant_item`、`revoke_item`、`add_container`、`remove_container`；`hours`：員工例外（貢獻點 `hoursPass`） | M5-core |
| `M5-occupation` | lic-feature | 題材 | 職業資料、`work_shift`（逐小時模擬、中斷、薪資、精力、時間）、「上班」按鈕（安靜的一輪）、收集 `jobs`／`shiftRisks`／`shiftTerms` | M5-core |
| `M5-contract` | lic-feature | 題材 | 範本、邀約（有期限）、細讀、簽約（要確認）、換約、解約、條款（分成、時數、保底、墊付扣款、違約金、預付租金、押金、一次付清、觸發）、收集 `contractInsight` | M5-support |
| `M5-organization` | lic-feature | 題材 | 組織資料與文化（原型＋穩定偏移）、職能打包的工作人員、主角的雇用、應徵、`change_position`、組織事件（機會、升級、暗流）、拒絕的後果、看穿與印象；貢獻 `jobs`、`shiftRisks`、`shiftTerms`、`hoursPass`、`contractInsight` | M5-occupation |
| `M5-housing` | lic-feature | 題材 | 住處（開局的老小區、租下的地方）、看房（邀約）、搬入搬出（容器、卡、租約）、睡眠品質、地圖註記與功能標籤 | M5-contract |
| `M5-stage-data` | lic-data | 世界觀資料 | 文化原型、兩間同原型的工作室（星橋＋15F 新的一間）、助理與主播的職業與合約範本、組織事件、2307 與老小區的租約、住處資料、顧明遠持卡、2307 的描述 | M5-contract、M5-organization、M5-occupation 提交；housing 的格式見工單 |
| `M5-wiring` | lic-feature | 登錄 | 四個模組登錄進 `COMMON_MODULES` 與 `LUSTINCITY_MODULES`；整合測試（附錄 C 階段 6，假 AI） | M5-housing、M5-stage-data |
| `M5-work-ui` | lic-ui | 介面 | 設定「上班時寫正文」、安靜按鈕的系統紀錄、工作與合約兩個分頁的面板（真模組）、確認卡、手機版、修 e2e | M5-wiring |
| `M5-whitebox` | lic-tester-whitebox | 測試 | 真 AI 從介面驗附錄 C 階段 6 | 以上全部 |

驗收測試（預期失敗，工單完成時移到 `engine/tests/`）：`engine/tests/pending/M5-core.test.ts`、`M5-support.test.ts`、`M5-occupation.test.ts`、`M5-contract.test.ts`、`M5-organization.test.ts`、`M5-housing.test.ts`、`M5-stage-data.test.ts`、`M5-stage.test.ts`。

---

## 1. 範圍

### 1.1 做

| 設計書 | 內容 | 在哪 |
|---|---|---|
| 08 §2.1、§2.3 | 職業（薪資、一班幾小時與精力）；主角的雇用（組織、職位名稱、合約） | `occupation`、`organization`＋世界包 |
| 01 §3（批次動作）、02 §5 | 上班＝一次批次：逐小時模擬，中斷時停下交棒給正文；一班一筆紀要 | `occupation` |
| 08 §3.1、§4.1–4.6 | 組織、職能打包成職位（生成器）、文化四數值＋氛圍、原型＋偏移、表層與真實、看穿程度、印象 | `organization`＋世界包 |
| 08 §5.1、§5.3–5.5 | 職位是清單、`change_position`（要確認、不檢查資格）、機會事件（頂班）、助理的後台視角、轉職換約 | `organization`、`contract` |
| 08 §6.4、§2.6 | 升級的選擇事件：接受、拒絕（後果依文化）、周旋；不強迫 | `organization`（確認請求） |
| 08 §7 | 職場暗流：組織事件表的一種，機率依保護力，嚴重度三檔 | `organization` |
| 06 §6.2–6.9 | 合約、條款編號與原文、敘事條款、隱藏條款（摺疊、細讀、幾十天後發作、你見過這條）、簽約（重大決定）、連動、解約、換約 | `contract` |
| 06 待確認 8 | 有期限的邀約：合約系統自己的狀態 | `contract` |
| 04 §9 | 居住選項：開局的租約、租下 2307、押一付三、月租、住戶卡、搬家、住處品質 | `housing`＋`contract`＋世界包 |
| 04 §4.2 | 租屋給門禁卡（物品，系統發、系統收） | `inventory`、`housing` |
| 04 §5 | 營業時段的員工例外 | `hours`＋`organization` |
| 附錄 C 階段 6 | 工作室原型資料、兩間同原型的工作室 | 世界包 |

### 1.2 不做（之後的里程碑）

| 內容 | 為什麼 | 之後在哪 |
|---|---|---|
| AI 新建組織與職業（08 §2.2、§3.1 的 L3） | 沒有讀者：新建的職業沒有職位能上班、新建的組織沒有範本與事件 | 有敘事工作的需求時（決定 D13） |
| 客人系統、試探分級（08 §2.4–2.5、redline_probe） | 背景客與關鍵客要社會網絡 | M7 |
| 排行榜、組織之間的關係（工作室 → 塞壬）、帳號歸屬 | 沒有讀者／直播與平台 | M8、M9 |
| 議約（06 §6.4、待確認 4）、合約期限、附件 | 06 待確認 4 未定；期限沒有讀者 | 之後（決定 D7） |
| 底薪月結（`baseSalary`） | 助理與主播都按時與分成算；保底由合約條款做 | 有正規職場時（決定 D13） |
| 場所設備欄（05 §3.3） | 第一個讀者是直播設備 | M9（決定 D11） |
| 跨天的批次（「接下來一週每天上班」）、行事曆自動排班 | 要通勤與睡眠的模擬；時數由合約月結檢查 | 之後（決定 D4、D8） |
| 室友、隱私、房況（04 §9） | P9：交給描述 | 不做 |
| 服裝規定擋上班（05 wardrobe 的 dressCode） | 工作室沒有規定；之後的會所、KTV 再接 | M8 |
| 曝光（`exposure`）、職位的後台權限表（`visibility`） | 社會網絡、手機 | M6、M7 |

---

## 2. 核心框架要加的掛點（詳見 ADR 0041、工單 `M5-core`）

| 掛點 | 做什麼 | 為什麼要加 | 換世界觀還用得上嗎 |
|---|---|---|---|
| **安靜的地點動作**：`ActionDef.quiet`、`ActionView.quiet`、`runAction(…, { describe })` | 按下按鈕是安靜的一輪（INV-59）：判定照走，沒有中斷、要回答、被拒絕、鉤子時不呼叫正文與萃取 | 上班是重複的機械動作（02 §5「沒有 narrativeLine」）；中斷時要交棒給正文（01 §3） | 是（打工、練功、採集） |
| **穩定雜湊** `stableUnit(seed, key)` | 同一個存檔裡固定、和 key 有關的 [0,1) 值；不消耗擲骰，唯讀階段也能用 | 組織文化的 ±10 偏移、工資在範圍內的落點、隱藏條款幾天後發作：要「這一局固定、兩間不同」，而且在查詢、貢獻、`initState` 裡算 | 是 |
| 測試模組改名 | `energyFixture` 的 `sign_contract`、`contract_signed`、`contract_declined` 加 `test_` | 指令與事件的名稱全域唯一；e2e 的測試模式同時載世界模組與測試模組 | — |

**不加的**：kernel 的「同意繼承」（已確認的決定引起的重大後續指令自動通過）——改由 `sign_contract` 當唯一的綁定入口、後果的付款用不是重大決定的系統指令（`charge`），見 ADR 0042 §2；`SceneMode = "work_shift"`（01 §7）——中斷用鉤子交棒給正文，下一輪照常；不經回合的即時上班。

貢獻點（新）：

| 點 | 收集者 | 參數 | 值 | 貢獻者 |
|---|---|---|---|---|
| `jobs` | `occupation` | （無） | `JobView[]`：主角的工作 | `organization`（之後：個體戶） |
| `shiftRisks` | `occupation` | `job: JobView` | `{ id, chance, text, hook? }[]`：這一班每小時可能發生的中斷 | `organization` |
| `shiftTerms` | `occupation` | `job: JobView` | `{ share?, factor?, why? }`：分成與收入倍率 | `contract`（分成）、`organization`（冷處理） |
| `hoursPass` | `hours` | `locId` | `{ why }`：不受營業時段限制 | `organization`（員工） |
| `contractInsight` | `contract` | `party` | `{ why }`：主角見過這一方的隱藏條款 | `organization`（後台職位） |

既有的點多了貢獻者：`staminaRecovery`（`housing`：住處品質）、`placeNote`（`organization`、`housing`）、`placeFeatures`（`housing`：`residence`）。

---

## 3. 各模組設計（摘要；完整的寫在工單）

### 3.1 `occupation`（08 §2、01 §3 批次動作；工單 `M5-occupation`）

| 項目 | 內容 |
|---|---|
| 資料 `world.modules.occupation` | `occupations: [{ id, name, category, pay: { hourly?, revenue?, commission?, tips? }, shift?: { hours, stamina }, description }]`（數值可以是範圍 `[a, b]`）、`categories: { 類別: { hours, stamina } }` |
| 指令 | L1 `work_shift { job?, hours? }`（介面、意圖解析；判定類：萃取不能記） |
| 模擬 | 逐小時：每小時對每個中斷候選擲一次，第一個中的就停（做完那一小時）；收入＝時薪＋流水 × 分成＋小費，再乘倍率；精力依比例扣；時間前進 |
| 事件 | `shift_worked`（一班一個）、`shift_interrupted` |
| 狀態 | `today`（今天各工作上了幾分鐘）、`month`（本月的分鐘與收入） |
| 查詢 | `jobs()`、`get(id)`、`rates(job)`、`today(job)`、`month(job)` |
| 按鈕 | 「上班」（`occupation.work`，安靜的一輪；在工作地點、今天還有班時） |
| 面板 | 「上班」（分頁 work）：各工作的時薪／分成、今天、本月 |

### 3.2 `contract`（06 §6；工單 `M5-contract`）

| 項目 | 內容 |
|---|---|
| 資料 `world.modules.contract` | `templates: [{ id, kind, title, readMinutes?, clauses: [{ number, type?, text, params?, hidden?, trigger? }] }]` |
| 開局 `world.start.modules.contract` | `contracts: [{ id, template, party, partyName?, subject? }]`（老小區的租約） |
| 指令 | L2 `offer_contract`（系統、導演）；L1 `read_contract`、`sign_contract`（重大決定）、`decline_offer`、`terminate_contract`（重大決定）；L2 `end_contract`（對方終止：萃取、系統、導演）、`note_breach` |
| 條款 | 引擎執行：`revenue_share`、`min_hours`、`guarantee`、`debt_offset`、`penalty`、`fee`、`rent`、`deposit`；其他＝敘事條款。任何條款都可以有 `trigger`（幾天後發作） |
| 換約 | 同一方、同一 `kind`、同一標的的新合約取代舊的（`contract_ended` 理由 `replaced`） |
| 事件 | `offer_made`、`offer_declined`、`offer_expired`、`contract_read`、`contract_signed`、`contract_ended`、`clause_triggered`、`clause_breached`、`hours_checked`、`offset_charged` |
| tick | 每天：邀約過期、條款發作；每月：時數、保底、墊付扣款 |
| 收集 | `contractInsight(party)` |
| 貢獻 | `shiftTerms`（分成） |
| 面板 | 「合約」（分頁 contracts）：邀約（細讀、簽字、拒絕）、生效中（細讀、解約）；隱藏條款摺疊 |

### 3.3 `organization`（08 §3–7；工單 `M5-organization`）

| 項目 | 內容 |
|---|---|
| 資料 `world.modules.organization` | `archetypes`、`functionTitles`、`orgs: [{ id, name, type, location, scale, archetype?, culture?, vibe?, presentedVibe, description, facade?, trueBusiness?, positions, hire? }]`、`events`、`decline`、`revealAt`、`cultureJitter` |
| 文化 | 原型的四個數值＋穩定偏移（`stableUnit`，±`cultureJitter`）；`pressure = clamp(0.7 × 剝削 + 0.3 × (100 − 透明))` |
| 工作人員 | `packFunctions(scale)` 打包職能，名稱照 `functionTitles`（原型 → `*` → 職能的預設名） |
| 指令 | L1 `apply_job`、`change_position`（重大）、`leave_job`（重大）；L2 `org_ask`（系統；重大：在玩家的操作裡變成確認請求）、`note_impression`、`note_insight` |
| 訂閱 | `contract_signed`（加入、換職位）、`contract_ended`（離開）、`shift_worked`（看穿）、`shift_interrupted`（自己的事件：機會與升級→`org_ask`；暗流→嚴重度） |
| 事件 | `org_joined`、`position_changed`、`org_left`、`org_event`、`org_accepted`、`org_declined`、`impression_noted`、`insight_gained` |
| 貢獻 | `jobs`、`shiftRisks`、`shiftTerms`（冷處理）、`hoursPass`、`contractInsight`、`placeNote` |
| 按鈕 | 「應徵」（`organization.apply`，在招人的組織所在地） |
| prompt | 組織的描述、氛圍（看穿前是表層，之後加真實的與實際業務）、工作人員、主角的職位與印象；**不寫文化數值** |
| 面板 | 「工作」（分頁 work）：組織、職位、印象（不顯示數值）、離職 |

### 3.4 `housing`（04 §9；工單 `M5-housing`）

| 項目 | 內容 |
|---|---|
| 資料 `world.modules.housing` | `places: { 地點 id: { lease, landlord?, quality?, card?, containers? } }` |
| 開局 `world.start.modules.housing` | `homes: [地點 id]` |
| 指令 | L1 `ask_lease { place? }`（看房：送 `offer_contract`） |
| 訂閱 | `contract_signed`（租約 → 搬入：容器、卡）、`contract_ended`（租約 → 搬出：東西併到另一個住處、收卡） |
| 規則 | `housing.last_home`（合理性，適用 `terminate_contract`）：最後一個住處不能自己退租 |
| 貢獻 | `staminaRecovery`（在住處睡：`quality`）、`placeNote`、`placeFeatures`（`residence`） |
| 按鈕 | 「看房」（`housing.rent`，在出租的地點） |
| 面板 | 「住處」（分頁 contracts） |

### 3.5 既有模組的修改（工單 `M5-support`）

| 模組 | 加什麼 | 誰用 |
|---|---|---|
| `economy` | L2 `charge`（只限系統：付得出就扣、付不出就是逾期帳單）、L2 `end_expense { ref }`（只限系統）、`add_expense` 的 `locked`、`ref`、`start`（只有系統送的才收）、`Expense.ref`／`start` | `contract`（押金、預付、違約金、墊付、月租） |
| `inventory` | L2 `grant_item`、`revoke_item`、`add_container`、`remove_container`（都只限系統）、`ItemInstance.ref` | `housing`（住戶卡、收納、搬家） |
| `hours` | 收集 `hoursPass`：有人給通行就不擋、地圖註記改說「營業時間外（原因）」 | `organization` |

---

## 4. 模組之間怎麼互相用到

不直接 import。箭頭是「用到」：

| 誰 | 用誰 | 怎麼用 |
|---|---|---|
| `occupation` | `organization`（不認得它） | 收集 `jobs`、`shiftRisks`、`shiftTerms` |
| `occupation` | `economy`、`body`（可選） | 後續指令 `earn`、`modify_stamina`；查 `body.stamina` |
| `contract` | `economy`（可選） | 後續指令 `charge`、`earn`、`add_expense`、`end_expense`；查 `economy.balance`、`economy.format` |
| `contract` | `body`（可選） | 條款發作的壓力 `modify_stress`、細讀的精力 `modify_stamina` |
| `contract` | `occupation`（不認得它） | 訂閱 `shift_worked`（時數、保底）；貢獻 `shiftTerms` |
| `organization` | `contract`（可選） | 後續指令 `offer_contract`（帶 `terms`）；訂閱 `contract_signed`、`contract_ended` |
| `organization` | `occupation`（不認得它） | 訂閱 `shift_worked`、`shift_interrupted`；貢獻 `jobs`、`shiftRisks`、`shiftTerms` |
| `organization` | `hours`、`contract`（不認得它們） | 貢獻 `hoursPass`、`contractInsight` |
| `organization` | `body`（可選） | 拒絕與暗流的壓力 `modify_stress` |
| `housing` | `contract`（依賴） | 後續指令 `offer_contract`；訂閱 `contract_signed`、`contract_ended`；查 `contract.get` |
| `housing` | `inventory`（可選） | 後續指令 `add_container`、`remove_container`、`grant_item`、`revoke_item`；查 `containers` |
| `housing` | `body`（不認得它） | 貢獻 `staminaRecovery` |

- 每個模組的測試只載自己和需要的既有模組；要另一個新模組的事件時，測試自己寫一個**同名的替身模組**（例：`organization` 的測試用替身 `contract` 收 `offer_contract`、發 `contract_signed`）。
- 事件的 payload 是模組之間的約定，寫在發事件那一張工單的「事件」表；訂閱的那一張照抄（重點：`contract_signed.contract` 的 `party`、`kind`、`subject`、`position`；`shift_worked` 與 `shift_interrupted` 的 `job`、`org`、`position`、`contract`）。 `shift_worked` 另帶 `period`（開始上班那個月的 `periodIndex`，由 resolve 算好；M5-occupation 實作）。

---

## 5. 世界資料與題材模組分開

- 題材模組只寫規則與資料的解析；**原型、組織、職位、職業、範本、條文、事件文字、租約、住處全部在世界包**（`engine/src/worlds/lustincity/data/base.json`）。模組的預設資料是空的：沒有資料時沒有組織、沒有工作、沒有範本。
- 每個模組的工單寫清楚自己的資料格式；`M5-stage-data`（lic-data）照格式寫，用各模組的 `checkData` 檢查。
- 模組的測試自己帶測試資料（`testSession` 的 `world` 參數），不依賴魔都迷途的資料。

| 誰 | `world.modules.<id>` | `world.start.modules.<id>` |
|---|---|---|
| `occupation` | 職業、類別的預設班長與精力 | （沒有） |
| `contract` | 範本 | 開局的合約（老小區的租約 `lease_home`） |
| `organization` | 原型、職能名稱、組織（含職位）、組織事件、拒絕的後果、看穿門檻 | （沒有：開局沒有工作） |
| `housing` | 住處與出租的地方 | `homes: ["old_compound"]` |
| `economy`（已有） | — | 房租 `rent` 加 `ref: "lease_home"` |
| `inventory`（已有） | 住戶卡 `card_resident`（已有） | （不變） |
| `access`（已有） | `holders.manager_gu`：酒店＋居住層 | — |

---

## 6. 設計書裡寫成程式上限的故事性限制

原則：意圖解析與萃取的限制用提示詞，程式只做結構檢查；世界規則（合理性）在寫正文之前檢查，萃取照記；**結果由引擎決定**。M5 範圍內：

| 出處 | 原文 | 屬於 | 改法 |
|---|---|---|---|
| 08 §2.2 | 「`pay` 超出同類別合理範圍時夾回範圍內」 | 故事 | M5 不做新建職業；做時寫在提示詞 |
| 08 §5.1 | 「引擎不檢查資格」 | 故事 | 照做：`change_position` 只檢查主角在那個組織（結構） |
| 08 §5.3 | 「外貌屬性達標＋與老闆有接觸」 | 故事 | 機會事件只看職位與機率（資料）；正文寫緣由 |
| 08 §2.6、§6.4 | 「拒絕有後果，但不強迫」 | **引擎的判定** | 後果三檔依文化（工單）；任何後果都不改職位、不送重大決定 |
| 08 §7 | 嚴重度 light／medium／heavy | **引擎的判定** | 擲骰；文字交給正文 |
| 06 §6.4 | 「細讀消耗精力與時間」 | **引擎** | 範本的 `readMinutes`（預設 20）、精力 −5 |
| 06 §6.4 | 「沒看合約的代價，幾十天後才發作」 | **引擎** | 條款的 `trigger.afterDays`（資料）；簽約時定下日子 |
| 06 §6.6 | 「無力支付者轉為債務」 | **引擎** | 付不出的變逾期帳單（`charge`）；不自動借貸 |
| 04 §9 | 押一付三、入門價位 | 資料 | 範本的 `rent`、`deposit` |
| 04 §9 | 室友、隱私、房況 | 故事 | 地點與住處的描述 |
| 01 §3.6 | 大額交易是重大決定 | 結構 | `charge` 不是重大決定：只能由系統送，而且只出現在玩家已經下令的事的後果裡（簽約、解約、條款） |

---

## 7. 執行順序與並行

同時最多 4 個子代理；`kernel/` 與 `ui/src/stores/game.ts` 一次只能有一張單在改。每一步做完由總指揮 commit。

```
第 0 步  M5-core（lic-architect，單獨：kernel、pipeline、testing、測試的改名）
第 1 步  M5-support ‖ M5-occupation                      （各改自己的資料夾）
第 2 步  M5-contract ‖ M5-organization                    （contract 用到 support 的 charge；organization 的測試用替身 contract）
第 3 步  M5-housing ‖ M5-stage-data                       （stage-data 的 housing 檢查要等 housing 提交才會過）
第 4 步  M5-wiring（lic-feature）
第 5 步  M5-work-ui（lic-ui）
第 6 步  M5-whitebox（lic-tester-whitebox）＋ lic-review（M5 收尾審查）
```

- 模組單只改 `engine/src/modules/common/<自己>/` 與自己的測試；**都不改** `modules/common/index.ts` 與 `worlds/lustincity/index.ts`（登錄由 M5-wiring 一次做）。`M5-support` 改三個既有模組，和其他單不碰同一個檔案。
- `M5-organization` 的測試用 `M5-occupation` 的真模組（第 1 步已提交）與替身 `contract`。
- 關鍵路徑：core → support → contract → housing → wiring → work-ui → whitebox。

---

## 8. 要使用者決定的事

每一項都寫了建議；照建議做就不用回覆。

| # | 事情 | 前因後果 | 建議 |
|---|---|---|---|
| D1 | **模組切分：四個題材模組＋世界包資料** | plan 寫 `organization`、`occupation`、`contract`；居住選項（M4 決定 D3 延到 M5）要有住處、搬家、睡眠品質，放進合約或組織都會讓那個模組知道「房子」。工作室、範本、事件都是資料，換一座城照樣用 | `modules/common` 的 `occupation`、`contract`、`organization`、`housing`；星橋等工作室只寫資料。M5 不建世界觀模組 |
| D2 | **第一份工作是工作室助理；資料有兩間同原型的工作室** | 附錄 C 階段 6 待確認「工作室助理 vs 正規公司」；驗證一要「同一原型的兩間工作室」。15F 現在只有星橋一間工作室 | 從星橋的助理開始；15F 加一間同原型（糖衣大家庭）、規模不同的工作室（lic-data 取名，不用真實名稱）。正規公司之後再加 |
| D3 | **上班預設不寫正文（安靜的一輪）** | 02 §5「機械化批次沒有 narrativeLine」；每班都寫正文：慢、花錢、重複。中斷時一定要寫（01 §3 中斷交棒） | 「上班」按鈕預設由引擎寫一段系統紀錄；有中斷、要回答、被拒絕時自動寫正文。設定加「上班時寫正文」（預設關）。打字說去上班的照常寫正文 |
| D4 | **中斷後這一班就結束；不做跨天的批次** | 02 §2.2.2 寫「中斷前、中斷事件、中斷後」三筆。自動續班要在正文之後再模擬一次，時機難定；「連上五天」要通勤與睡眠的模擬 | 中斷那一小時算完就停；「上班」按鈕留著今天剩下的時數（再按一次就是「中斷後的班次」，各自一筆紀要，不用 `parentRecordId` 串）。跨天的批次之後再做 |
| D5 | **組織的要求（頂班、升級）用確認請求** | 08 §6.4 有接受、拒絕、周旋三種回應；01 §3.6 的確認請求只活一輪，拒絕時有 `declined` 的後果（設計書舉的例子就是「工作室調冷門時段」） | 上班中發生的機會與升級，引擎提出一個確認請求：確認＝接受、拒絕、沒回答（作廢）＝周旋（沒有後果）。**只有升級的拒絕有後果**，依文化三檔：沒事／之後 7 天收入 ×0.85、壓力 +5／之後 14 天收入 ×0.7、壓力 +10（數值在資料）；機會（頂班、意外入鏡）的拒絕沒有後果，確認卡寫「拒絕的話：這次就算了」。**任何後果都不改職位、不替主角做事**（2026-12-18 修正：使用者決定 3，原文寫成機會與升級的拒絕都有後果） |
| D6 | **所有合約都從邀約來；邀約有期限** | 06 待確認 8：有期限的邀約是合約系統自己的狀態。簽約前要能細讀（花時間），所以不能是只活一輪的確認請求 | 組織（應徵、頂班、換職位）與看房都送 `offer_contract`；邀約預設 3 天（資料可改），在「合約」分頁細讀、簽字、拒絕。拒絕與過期沒有引擎的後果（對方的反應交給正文） |
| D7 | **合約做哪些條款** | 06 §6.2 列了 13 種條款。很多沒有讀者（帳號歸屬要 M9、維護要 M8） | 引擎執行：分成、每月時數、保底、墊付扣款、違約金、一次付清、預付租金、押金；其他都是敘事條款（照樣顯示、可以設幾天後發作）。不做議約、合約期限（都不定期）、附件（附件的內容寫進條文） |
| D8 | **時數不足的後果** | 06 §6.5「min_hours → 行事曆排入，缺席觸發罰則」。罰則多少、算不算違約，設計書沒有寫 | 每月結算：時數不足時保底不發，寫事實與鉤子（運營的反應交給正文）；不自動罰款、不自動解約、不排行事曆。簽約當月不算 |
| D9 | **解約** | 06 §6.6：違約金依條款，付不起轉為債務；組織單方解約由事件觸發 | 主角自己解約（重大決定）：付違約金與還沒扣完的墊付款（付不起變逾期帳單）、押金不退。對方終止（萃取記下、系統、導演）：不罰、押金退 |
| D10 | **居住選項做多少** | 04 §9 的住處有租金、押金、房東、室友、隱私、房況、租約。附錄 C 的驗證都不需要室友與隱私 | 老小區的租約變成開局的合約；在 2307 按「看房」→ 邀約 → 簽約：押一付三、月租（固定支出，扣到解約）、住戶卡、兩個收納、睡眠品質。可以同時有兩個住處；最後一個住處不能自己退租；退租時東西自動搬到另一個住處、卡收回。室友、隱私、房況交給描述 |
| D11 | 場所設備欄（05 §3.3）延到 M9 | M4 決定移到 M5；它的讀者是直播設備（M9）與之後的料理、洗衣。M5 的住處只要容器與睡眠品質 | M5 不做，只修 05 §3.3 的文字（不再引用已經沒有的 `Unit.actions`）；M9 和直播一起做 |
| D12 | 顧明遠持卡 | 物業經理管門禁授權，但 M4 的持卡人只有許曼青 | 世界包 `access.holders.manager_gu = ["hotel_guest", "resident"]`（不含高區）：他能帶主角上居住層與酒店層 |
| D13 | 不做的 08 章內容 | AI 新建組織與職業、客人系統、試探分級、排行榜、組織關係、底薪月結，都沒有讀者或屬於之後的里程碑 | 照 §1.2 延後；之後做時再開單 |
| D14 | 職場暗流（08 §7）做成組織事件的一種 | 08 §7 有基本機率 0.05 與保護力、曝光、吸引力三個係數 | 事件表的 `incident`：機率 × (100 − 保護力) / 50；嚴重度擲三檔（壓力 +3／+8／+15）；曝光與吸引力之後（M7） |
| D15 | 應徵一定拿到邀約 | 08 §5.3「依關係與技能檢定，可能被拒絕」；但 08 §5.1 又說引擎不檢查資格，M5 也沒有技能檢定 | 組織資料的 `hire`（開放應徵的職位）有寫就給邀約；沒有寫就是「現在沒有在招人」。被拒絕的戲交給正文 |
| D16 | 營業時段的例外：員工與熟識的人 | 使用者問過「營業時段要不要考慮員工或熟識的人」。M4 已經做了「和人一起去」不擋（`with`） | 員工：在那裡工作（`organization` 的成員，工作地點或它的下層）不擋，地圖註記寫「營業時間外（主角在〈組織〉工作）」。熟識的人：維持 M4 的同行；不做「認識老闆就能自己進去」 |

---

## 9. 衝突

### 9.1 設計書之間（含設計書與這份設計）

| # | 衝突 | 以哪個為準 | 要改的 |
|---|---|---|---|
| C1 | plan M5、architecture §3 只列 `organization`、`occupation`、`contract` | 決定 D1（加 `housing`） | architecture §3 由 M5-core 改；plan.md 由總指揮改 |
| C2 | 08 §2.1 `Occupation.pay`：`baseSalary`（月）、`commissionRate`、`tips: boolean`；沒有「業績／流水」 | 工單 `M5-occupation`：`hourly`、`revenue`（每小時的流水）、`commission`、`tips`（每小時的金額）；底薪不做（D13） | 08 §2.1 改 |
| C3 | 08 §2.2 `create_occupation`、§3.1「AI 可以 L3 新建組織」 | 決定 D13 | 08 §2.2、§3.1 標「之後」 |
| C4 | 08 §2.3 `Employment { notes, pay }` | 雇用存在 `organization`（`members`）；`notes` 交給記憶；`pay` 是職位資料的覆寫 | 08 §2.3 改 |
| C5 | 08 §3.1 組織欄位 `occupations`、`contractTemplates`、`ranking`、`affiliations`、`escalationPressure`、`venueHeat` | 職位帶職業與範本 id；`pressure` 是算的不存；其他不做（D13、13 章） | 08 §3.1 改 |
| C6 | 08 §4.1 職能清單沒有「主播」這種台前職能 | 主角能擔任的職位是資料的 `positions`（帶職業）；NPC 的工作人員是職能打包的結果 | 08 §4.1 補一句 |
| C7 | 08 §5.1 `PositionDef.actions`、`visibility`、`exposure` | 一個 `backstage` 旗標（能見過合約）；動作只有「上班」（職業）；曝光之後 | 08 §5.1 改 |
| C8 | 08 §5.1 `ChangePositionCommand { employment, to, initiatedBy, contractChange }` | 工單：`{ org, position?, title? }`；職位有範本時變成邀約 | 08 §5.1 改 |
| C9 | 08 §5.3 機會事件的觸發條件（外貌、與老闆接觸）；「試播，數據決定」 | 資料的事件表（職位＋每小時機率）；試播由正文寫，答應後給主播合約的邀約 | 08 §5.3 補 |
| C10 | 08 §6.4 `EscalationChoiceEvent`（accept／decline／deflect、`onDecline`） | 決定 D5（確認請求） | 08 §6.4 改 |
| C11 | 08 §7 `WorkplaceRiskModel` 的 exposure、attractiveness | 決定 D14 | 08 §7 補 |
| C12 | 06 §6.2 `Contract.parties`、`duration`、`attachments`、狀態 `breached`／`expired` | 工單：一個 `party`、不定期、沒有附件；狀態 `active`／`ended`＋理由 | 06 §6.2 改 |
| C13 | 06 §6.2 `ClauseType` 與 §6.7 的 `guarantee` 寫成範本的欄位 | 決定 D7：`guarantee` 是條款；加 `fee`、`rent`、`deposit` | 06 §6.2、§6.7 改 |
| C14 | 06 §6.5「debt_offset → 經濟系統中產生一筆持續扣款的債務」、「每筆收入自動分帳」 | 墊付是每月扣款（`charge`）到扣完；分帳只在上班的收入（`shiftTerms`） | 06 §6.5 改 |
| C15 | 06 §6.5「min_hours → 行事曆自動排入，缺席觸發罰則」 | 決定 D8 | 06 §6.5 改 |
| C16 | 06 §6.7 `revenue_share { platform, studio, streamer }` | 只有主角拿的 `share`；平台與工作室的比例寫在條文 | 06 §6.7 改 |
| C17 | 06 §6.4 議約 | 決定 D7（不做；06 待確認 4 未定） | 06 §6.4 標「之後」 |
| C18 | 01 §7 `SceneMode = "work_shift"`；01 §7「正文長度規範適用 work_shift 中斷場景」 | 不註冊模式；中斷用鉤子交棒給正文（一般篇幅） | 01 §7 的列舉改成「例：」 |
| C19 | 02 §2.2.2、§5「中斷前、中斷事件、中斷後三筆，以 parentRecordId 相連」 | 決定 D4：中斷的那一輪是一筆（含班次與中斷）；之後再上班是另一筆 | 02 §5 補 |
| C20 | 04 §9 `Residence` 的 `roommates`、`privacy`、`condition`、`lease` | 決定 D10 | 04 §9 改 |
| C21 | 05 §3.3 設備欄「單位或模組的動作……按鈕才出現」引用 M4 已取消的 `Unit.actions` | 決定 D11 | 05 §3.3 改文字，標 M9 |
| C22 | 附錄 C 階段 6 待確認（工作室助理 vs 正規公司）；交付物「居住選項」（M4 移來） | 決定 D2、D10 | 附錄 C 改 |
| C23 | 04 §5「員工身分的例外待 M5」 | 決定 D16 | 04 §5 補 |
| C24 | 06 §6.6 `TerminationResult.relationEffects`、`lostAssets` | 情感代價交給正文；失去的東西＝住處與卡（`housing`） | 06 §6.6 改 |

### 9.2 和現有實作

| # | 衝突 | 處理 |
|---|---|---|
| I1 | `testing/fixtures.ts` 的 `energyFixture` 有指令 `sign_contract`、事件 `contract_signed`、`contract_declined`；e2e 的測試模式同時載世界模組與測試模組，名稱重複時 kernel 丟錯 | M5-core 改成 `test_sign_contract`、`test_contract_signed`、`test_contract_declined`，同步改既有測試與 e2e 的字串 |
| I2 | `runAction` 不支援安靜的一輪 | M5-core |
| I3 | 開局的房租 `rent` 沒有 `ref`，解約時找不到 | M5-stage-data 加 `ref: "lease_home"`；M5-support 讓開局資料收 `ref` |
| I4 | `inventory` 的 `item_removed` 摘要一律「丟掉了」 | M5-support：`reason: 'revoked'` 時「交還了」 |
| I5 | `hours` 的檔頭與 INV-54「員工身分的例外待 M5」 | M5-support 改檔頭；INV-54 加一句例外（INV-68） |
| I6 | `fsic_2307` 的描述寫「還不能租下」 | M5-stage-data 改 |
| I7 | `old_compound` 的靜態標籤「住處」：搬走後還在 | M5-stage-data 拿掉靜態標籤（`housing` 的功能標籤補上）；M5-work-ui 檢查 e2e |
| I8 | 測試模組的「上班」按鈕（`test.work`）和 `occupation.work` 同字 | 不改（測試模式才有）；e2e 用按鈕 id 找 |
| I9 | `remove_expense` 對 `locked` 的拒絕理由「要等相關的事結束才會停」 | 不改；房租現在真的會在解約時停（`end_expense`） |

---

## 10. 不變式（各工單完成時從「待實作」移到上表）

已寫進 `dev/invariants.md` 的「待實作」：INV-61～70。

| 編號 | 一句話 | 由誰實作 |
|---|---|---|
| INV-61 | 簽約、解約、換職位、離職、答應組織的要求都是主角的重大決定；萃取只記成待決定、系統與導演被拒絕 | contract、organization |
| INV-62 | 條款的參數與觸發的日子在提出邀約、簽約時定下，存在合約裡；之後資料或文化改變不影響已簽的合約 | contract |
| INV-63 | 沒細讀、沒見過、還沒發作的隱藏條款不進介面的條文、不進 prompt | contract |
| INV-64 | 上班的結果（收入、中斷、精力、時間）由引擎擲；一班最多一個中斷；萃取不能記上班 | occupation |
| INV-65 | 拒絕組織的要求有後果但不改職位、不替主角做事；沒回答不算拒絕 | organization |
| INV-66 | 組織文化的數值不進介面、不進 prompt；介面只顯示印象 | organization |
| INV-67 | 穩定雜湊：同一個存檔的組織文化、工資的落點、發作的日子固定，重播與讀檔不變；同原型的不同組織不同 | M5-core、organization、occupation |
| INV-68 | 營業時段的例外：在那裡工作的人不擋（INV-54 的例外） | M5-support、organization |
| INV-69 | 最後一個住處不能由主角自己退租；租約結束時那裡的容器併到另一個住處、租約發的卡收回 | housing |
| INV-70 | 系統給的物品與系統開的固定支出只能由系統收回；敘事不能發卡、不能停掉鎖住的支出 | M5-support |

---

## 11. 附錄 C 階段 6 的驗收對照

| 附錄 C | 在哪裡驗 |
|---|---|
| 組織、職能、職位生成器 | `M5-organization.test.ts`（打包、名稱）、`M5-stage-data.test.ts` |
| 文化原型與偏移、表層與真實 | `M5-organization.test.ts`、`M5-stage.test.ts` |
| 職業與批次上班、中斷交棒 | `M5-occupation.test.ts`（安靜的一輪、中斷時寫正文）、`M5-core.test.ts` |
| 合約、條款、隱藏條款、換約 | `M5-contract.test.ts` |
| 居住選項 | `M5-housing.test.ts`、`M5-stage.test.ts` |
| **驗證一**：同一原型的兩間工作室表現不同 | `M5-organization.test.ts`（測試資料）、`M5-stage.test.ts`（文化、工作人員、合約條件不同）、`M5-whitebox` |
| **驗證二**：從助理經頂班轉為主播並換約 | `M5-organization.test.ts`（替身合約）、`M5-stage.test.ts`（應徵 → 簽助理約 → 上班被頂班打斷 → 答應 → 細讀 → 簽主播約 → 助理約被取代 → 以主播上班、分成照合約）、`M5-work-ui` e2e、`M5-whitebox` |
| **驗證三**：隱藏條款在數十天後發作 | `M5-contract.test.ts`、`M5-stage.test.ts`（簽主播約後等 60 天：第 6.3 條生效的事實與鉤子、條文展開） |
| **驗證四**：拒絕升級有後果但不被強迫 | `M5-organization.test.ts`、`M5-stage.test.ts`（拒絕 → 之後的班收入倍率 < 1、壓力上升；職位與合約不變、沒有接受的事件；不回答沒有後果） |
