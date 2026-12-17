# M3「生活基盤」分析設計與拆工

- 寫的人：lic-architect（2026-12-17）
- 範圍：`dev/plan.md` M3——身體（07 §1–3）、經濟（06 §1–3）、物品與衣櫃（05 §2–5）、關係（12 §1）；驗收是附錄 C 階段 3。
- 相關 ADR：`dev/adr/0030-M3新掛點（模組資料、貢獻點、面板）.md`（核心框架要加的掛點）、`dev/adr/0031-M3生活基盤的模組設計取捨.md`（模組設計的取捨）。
- 這份是總覽：每個模組完整的欄位、指令、事件與驗收寫在各自的工單（`dev/work/M3-*.md`）。兩邊不一致時**以工單為準**。

---

## 0. 一頁看完

| 工單 | 交給 | 層 | 做什麼 | 前置 |
|---|---|---|---|---|
| `M3-core` | lic-architect | 核心框架 | 世界包的模組資料、貢獻點（`ctx.gather`）、面板（`panels`）、狀態欄的 `panel`/`collapsed`/`note`、介面指令的標籤進意圖解析、`core.people` 的人物檔案收集關係行、萃取引起的後續指令略過合理性、測試模組 `panelFixture` | M2 全部提交 |
| `M3-body` | lic-feature | 題材 | 精力、壓力、狀態標籤、經歷紀錄、睡覺、擺爛日、精力耗盡 | M3-core |
| `M3-economy` | lic-feature | 題材 | 帳戶、收支、生活檔次的日扣款、固定支出與逾期帳單、私人債務、月報、帳單排進行事曆 | M3-core |
| `M3-inventory` | lic-feature | 題材 | 物品定義與實例、容器與存取、新物品（L3）、使用、移動、丟棄、送人、標記（濕、髒、破） | M3-core |
| `M3-relations` | lic-feature | 題材 | 好感、信任、態度；籌碼由貢獻點衍生；人物檔案的關係行 | M3-core |
| `M3-wardrobe` | lic-feature | 題材 | 分層穿著、額外服飾、凌亂、套裝預設、外觀衍生與注入、服裝規範、洗衣 | M3-inventory |
| `M3-panels-ui` | lic-ui | 介面 | 通用面板對話框、按鈕排進下一輪（chips）、狀態欄點開面板、摺疊群組、數值條的檔位字、人物頁的面板 | M3-core |
| `M3-life-data` | lic-data | 世界觀資料 | `base.json` 的 `modules`（物品目錄、衣櫃部位、服裝規範、生活檔次、狀態標籤範本……）與 `start.modules`（林夏開局的錢、衣服、套裝、關係） | 五個模組都提交 |
| `M3-wiring` | lic-feature | 登錄 | 五個模組登錄進 `COMMON_MODULES` 與 `LUSTINCITY_MODULES`；整合測試（附錄 C 階段 3，假 AI） | M3-life-data |
| `M3-life-ui` | lic-ui | 介面 | 真模組的介面驗收（狀態欄、帳務、衣櫃、關係、經歷時間軸）、圖示、手機版、修既有 e2e | M3-wiring、M3-panels-ui |
| `M3-whitebox` | lic-tester-whitebox | 測試 | 真 AI 從介面驗附錄 C 階段 3 | 以上全部 |

驗收測試（預期失敗，工單完成時移到 `engine/tests/`）：`engine/tests/pending/M3-core.test.ts`、`M3-body.test.ts`、`M3-economy.test.ts`、`M3-inventory.test.ts`、`M3-wardrobe.test.ts`、`M3-relations.test.ts`、`M3-life-data.test.ts`、`M3-life.test.ts`。

---

## 1. 範圍

### 1.1 做

| 設計書 | 內容 | 模組 |
|---|---|---|
| 07 §2.1–2.5 | 精力、壓力、狀態標籤（開放清單、少量效果種類）、經歷紀錄、擺爛日、精力歸零 | `body` |
| 06 §2.1–2.3、§3.1、§3.3、§5.5 | 帳戶（現金、銀行、電子錢包）、收入與支出、固定支出、逾期帳單、生活檔次的日扣款、月度結算、私人借款 | `economy` |
| 05 §2–3（不含 §3.3 設備欄） | 物品定義與實例、容器、新物品、使用、移動、丟棄、送禮 | `inventory` |
| 05 §4–5 | 分層穿著、額外服飾欄、衣物狀態（改成標記）、套裝預設、服裝規範、外觀衍生 | `wardrobe` |
| 12 §1 | affinity、trust、attitude；leverage 衍生 | `relations` |

### 1.2 不做（之後的里程碑）

| 內容 | 為什麼 | 之後在哪 |
|---|---|---|
| 身體部位檔案（07 §2.7、03 §3.1 身體細節群組） | 附錄 C 階段 3 沒有；屬於外貌，和外貌投資、塞壬一起做 | M8 `appearance`（決定 D3） |
| 狀態標籤的治療流程（地點、費用、天數） | 要有診所、藥房的地點動作；M3 先由正文寫治療、萃取移除標籤 | M4 / M8 |
| 借貸階梯、利率、催收（06 §5.1–5.4） | `loan` 模組（architecture §3） | 之後（決定 D9） |
| 合約、職業收入、組織 | 06 §6、08 章 | M5 |
| 商店、議價、網購、包裹（05 §6） | 附錄 C 階段 7 | M6/M7 |
| 場所設備欄（05 §3.3） | 要有住處、單位 | M4 |
| 容量（05 §3.1 `capacity`）、`warmth`、`sizeFit` | 沒有讀者（P9）；天氣、網購之後 | 決定 D17 |
| 名聲、身分、秘密、知情、證據（12 §2–5） | `social` 模組 | M7 |
| 手機 App（11 章） | 面板掛點先做好，App 之後用它 | M7 |

---

## 2. 核心框架要加的掛點（詳見 ADR 0030、工單 `M3-core`）

先問「換一套世界觀，這個掛點還用得上嗎」：

| 掛點 | 做什麼 | 為什麼要加 | 換世界觀還用得上嗎 |
|---|---|---|---|
| **世界包的模組資料**：`WorldPack.modules`、`StartDef.modules`、`World.modules`、`mergeModuleData`、`GameModule.checkData`、`Kernel.dataProblems` | 題材模組的資料表（物品目錄、衣櫃部位、生活檔次、狀態標籤範本）與開局的初始值放在世界包 | 題材模組不能寫世界觀名詞（architecture §4 第 8 點），數值表要放世界包；目前 `WorldPack` 沒有地方放模組的資料 | 任何世界觀都有自己的物品、價格、開局；奇幻世界換一份資料就能用同一個 `inventory` |
| **貢獻點**：`GameModule.contributes`、`ctx.gather(point, ...args)` | 「收集者」問「誰要對這件事出一份力」：外觀（衣櫃收集身體的可見標籤、之後的妝容與改造）、精力恢復（身體收集飲食檔次、之後的住處品質）、籌碼（關係收集債務、之後的秘密與證據）、人物檔案（`core.people` 收集關係行）、物品的附註（物品收集衣櫃的「穿著中」） | `ctx.query` 要知道對方的名字；題材模組不能知道世界觀模組（塞壬改造是世界觀模組），之後才有的模組也不能先寫進收集者。貢獻點把依賴反過來：收集者只定義點的名稱與形狀 | 是：點的名稱與形狀由題材或核心模組定義，任何模組都能貢獻 |
| **面板**：`GameModule.panels`、`Kernel.panels`、`availablePanels`、`runStaged` | 模組自己的畫面（帳務、衣櫃、關係頁、經歷時間軸）：分節、列、數值條、按鈕；按鈕送開放給介面的指令，灰掉的理由由引擎試算 | 01 §6 的 `uiPanels`；architecture §9「還沒有的掛點」。沒有它，每個模組都要在 ui 寫專用元件，介面就會反客為主 | 是：手機 App（11 章）之後也用這個描述 |
| 狀態欄：`StatusGroup.panel`、`StatusGroup.collapsed`、`StatusItem.note` | 點群組標題打開面板；預設摺疊（03 §7「▸ 人際」）；數值條旁的檔位字（「精力 34 疲憊」） | 03 §2 的 `collapsedByDefault`、bands | 是 |
| 介面指令的標籤進意圖解析：`CommandInput.label` | 面板按鈕排進下一輪時，意圖解析看得到「玩家這一輪已經用介面做的事」，不再重複產生同一件事 | 「先在衣櫃按換上上班裝，再打字出門」時，意圖解析不知道已經換過 | 是 |
| 萃取引起的後續指令略過合理性 | 連鎖起點是萃取時，模組送的後續指令（例：衣櫃把萃取記的「穿上風衣」搬到隨身）和萃取自己的指令一樣只做結構檢查 | 否則「正文寫她穿上了留在家裡的風衣」會被物品的「不在身邊」擋下，穿著的東西不在隨身（M3-INV-3）；各模組各自放過 `system` 又會放過玩家行動引起的後續指令 | 是：ADR 0007 的原則（正文寫出來就是結果）延伸到它的連帶變化 |
| `core.people` 的人物檔案收集 `personProfile` | 在場人物的檔案多一行關係（好感、信任、籌碼、態度） | 關係是題材模組；核心不能寫死它 | 是 |

**不加的**：模組自己的對話框程式（面板只是資料描述）、不經回合的即時指令（面板按鈕一律排進下一輪，決定 D10）、跨模組的型別匯入（點的形狀寫在收集者的文件，貢獻者照形狀回傳）。

---

## 3. 各模組設計（摘要；完整的寫在工單）

### 3.1 `body`（07 §2，工單 `M3-body`）

| 項目 | 內容 |
|---|---|
| 狀態 | `stamina`、`stress`（0–100 整數）；`statuses: StatusTag[]`（id、名稱、描述、開始、到期或「要治療」、範本 id、效果：`staminaMax`、`recovery`、`stressDaily`、`look`、`blocks`、`visible`）；`experiences: Experience[]`（key、context、第一次、次數、最近一次） |
| 衍生（不存） | 精力上限 = 100 + 標籤的 `staminaMax`，夾在 0–100；精力與壓力的檔位字（資料 `bands`） |
| 指令 | L1 `sleep {hours?, until?}`（判定：引擎算時數與恢復量、推進時間；萃取送來時 `recordAs` → `record_sleep`）；L2 `record_sleep {hours}`（萃取：只記恢復量）；L2 `modify_stamina`、`modify_stress {delta, reason?}`；L2 `add_status_tag`、`remove_status_tag`；L2 `record_experience {key, context}` |
| 事件與撤銷 | `stamina_changed`、`stress_changed`（payload 是實際變化量，撤銷反向）；`status_added`（同名取代舊的；撤銷時移除並還原被取代的與被削掉的精力）、`status_removed`、`status_expired`；`experience_first`（重要度 4）、`experience_repeated`；`slept`；`exhausted`、`slump_started`（引擎判定，不能撤銷） |
| 規則 | 精力降到 0 → `exhausted`：加「精疲力盡」標籤（睡覺移除）、事實與鉤子；不自動推進時間（決定 D5）。壓力到 100 → `slump_started`：壓力回到資料的值（60）、加「擺爛」標籤到隔天起床時間、事實與鉤子；**不取消行事曆**，排行程的模組自己判定缺席（決定 D4、ADR 0006） |
| tick | `on_time_advance`：標籤到期；`day`：`stressDaily` × 跨過的天數 |
| 合理性 | 標籤的 `blocks` 列出的指令在寫正文之前拒絕（「宿醉，現在做不了」）；萃取略過 |
| prompt | 狀態區（正文、意圖解析、萃取）：「精力 62/100（尚可）｜壓力 45」＋狀態標籤（意圖解析與萃取附 id） |
| 萃取提示 | 精力、壓力明顯變化；身體的新狀況（新標籤，名稱、期限、描述）；治好了（移除）；第一次做某類事（經歷）；睡了多久 |
| 狀態欄 | 群組「身體」：精力、壓力兩條（`note` 是檔位字）、狀態標籤（剩幾小時／要治療） |
| 面板 | 人物頁（`pc`）：狀態標籤的說明、經歷時間軸（03 §6「於角色頁面以時間軸呈現」） |
| 查詢 | `stamina`、`stress`、`statuses`、`has(name)`、`experience(key)` |
| 貢獻點 | 收集 `staminaRecovery`；貢獻 `appearance`（可見標籤的 `look`） |
| 記憶 | 經歷紀錄（`experience`，第一次的重要度 4） |

### 3.2 `economy`（06 §2–3、§5.5，工單 `M3-economy`）

| 項目 | 內容 |
|---|---|
| 狀態 | `accounts`（id、名稱、種類 cash/bank/wallet、餘額，整數元，不會是負的）；`expenses`（固定支出：名稱、金額、每日/週/月、扣款日（月底寫 −1）、帳戶、類別、`locked`）；`bills`（逾期帳單）；`debts`（私人債務：債主、金額、本金、到期日、備註）；`lifestyle`（飲食、交通的檔次）；`ledger`（收支明細）；`reports`（月報） |
| 指令 | L2 `spend`、`earn`（AI 記錄收支）；L1 `transfer`、`pay_bill`、`repay`、`set_lifestyle`；L1 判定 `borrow`（重大決定；對方肯不肯借由引擎判定，決定 D8）；L2 `add_expense`；L1 `remove_expense`（`locked` 的不行） |
| 重大決定 | `spend`、`repay` 金額 ≥ 資料 `majorAmount`；`borrow` 一律是（01 §3.6「借貸、大額轉帳」） |
| 結構檢查 | 金額是正整數、帳戶存在、**餘額不能變負**（「錢不夠」，所有來源）、數字不溢位。收入、支出的金額沒有故事上的上限（寫在參數說明） |
| 事件與撤銷 | `money_spent`、`money_earned`、`money_transferred`、`bill_paid`、`debt_added`、`debt_repaid`、`expense_added`、`expense_removed`、`lifestyle_set`（AI 或玩家提出的可以撤銷）；`living_charged`、`bill_charged`、`bill_overdue`、`month_settled`（引擎判定） |
| tick | `day`：逐日模擬跨過的每一天：生活費（檔次月額 ÷ 30，依 `payOrder` 從現金、錢包、銀行扣；連續的天數合成一個事件）→ 到期的固定支出自動扣款，帳戶不夠就 `bill_overdue`（事實、鉤子；有 `body` 時送 `modify_stress`）→ 7 天內到期的帳單排進行事曆（`add_calendar_entry`，owner `economy`）。`month`：每個結束的月份產生月報 |
| prompt | 狀態區：錢（各帳戶、總額的檔位字）、逾期、欠款、下一筆帳單；意圖解析與萃取附帳戶、帳單、債務的 id |
| 狀態欄 | 群組「經濟」：「¥312｜捉襟見肘」、逾期、欠款；點開帳務面板 |
| 面板 | 「帳務」（工具列）：帳戶、逾期帳單（付清）、欠款（還錢，輸入金額）、固定支出、生活檔次（切換）、最近收支、月報 |
| 查詢 | `balance(account?)`、`accounts`、`bills`、`debts`、`debtsTo(npc)`、`nextBill`、`wealth` |
| 貢獻點 | 貢獻 `leverage`（欠這個人的錢）、`staminaRecovery`（飲食檔次的倍率） |
| 記憶 | 欠款（債主是人物時帶 `entities`）、月報 |

### 3.3 `inventory`（05 §2–3，工單 `M3-inventory`）

| 項目 | 內容 |
|---|---|
| 資料 | 物品目錄 `items: ItemDef[]`（id、名稱、別名、描述、tags、價格、`components`：`wearable`、`consumable`、`stackable`、`giftable`……開放）；標記種類 `marks`（濕了 3 小時乾、髒了、破了） |
| 狀態 | `containers`（id、名稱、種類、地點、持有人）；`items: ItemInstance[]`（id、目錄 id、名稱、描述、數量、容器、來源、取得時間、`origin`、標記、`components`（敘事物品自己的）） |
| 存取 | 容器沒有地點（隨身）→ 隨時可用；有地點 → 人在那裡才能用。**穿在身上的一律在隨身**（衣櫃負責搬） |
| 指令 | L3 `create_item`（正文裡的新物品；名稱符合目錄就用目錄的定義；**會改變規則判定的組件不能由敘事建立**——結構）；L1 `use_item`、`move_item`、`discard_item`、`give_item`；L2 `mark_item`、`clear_item_mark` |
| 事件與撤銷 | `item_created`、`item_used`、`item_moved`、`item_removed`、`item_given`、`item_marked`、`item_mark_cleared`（AI 提出的可以撤銷）；`item_mark_expired`、`container_created` |
| L3 實體 | 種類 `item`（同名可以並存；名單是主角身邊與可存取的物品；萃取放在「事件」一段） |
| prompt | 正文：隨身物品；意圖解析與萃取：帶 id 的隨身與這裡的物品、容器 |
| 面板 | 「物品」（工具列）：隨身、這裡的容器、別處的容器（淡色）；使用、丟棄、拿出、放進 |
| 查詢 | `items`、`item(id)`、`containers`、`accessible(itemId)`、`containerAccessible(id)`、`components(itemId)`、`marks(itemId)`、`here` |
| 貢獻點 | 收集 `itemStatus`（物品的附註；`hideInCarried` 的不在「隨身」重複列出） |

### 3.4 `wardrobe`（05 §4–5，工單 `M3-wardrobe`，依賴 `inventory`）

| 項目 | 內容 |
|---|---|
| 資料 | 穿著部位 `slots`（id、名稱、層、`coveredBy`、`occupies`、`bare`（沒穿時的暴露）、預設正式度）；換裝的分鐘數；洗衣的地點；服裝規範 `dressCodes`（一句文字、可選的數值門檻、地點） |
| 狀態 | `worn: WornEntry[]`（物品、佔用的部位、穿上前所在的容器）；`extras: ExtraWear[]`（額外服飾：標籤、位置、層、可選的物品、風格、暴露修正、可辨識、到期）；`disarray?`（凌亂，一句話）；`presets`（套裝） |
| 衍生（不存） | 外觀 `Appearance`：`outfit`（可見層由外而內、加上標記）、`hidden`（看不到的內層，只給 AI）、`styleTags`、`exposure`、`formality`、`notable`、`identifiers`、`extras`（貢獻點 `appearance` 收集來的行）。`tidiness`、`attractiveness` 不算（決定 D2） |
| 指令 | L1 判定 `equip`（2 分鐘）、`unequip`（2 分鐘）、`equip_outfit`（10 分鐘，缺的件數寫進事實）、`tidy_up`（5 分鐘）、`wash_clothes`（60 分鐘，在洗衣的地點）；L2 `wear`、`take_off`（萃取照正文記錄，不花時間）；L1 `save_outfit_preset`、`delete_outfit_preset`、`remove_extra_wear`；L2 `add_extra_wear`、`set_disarray` |
| 跨模組 | 查 `inventory.item / accessible / components`；換上時送 `move_item` 到隨身、脫下時送回原來的容器（還能存取時）；訂閱 `item_removed`、`item_given`、`item_moved` 自動脫下 |
| prompt | 正文狀態區：「主角的模樣：……」＋看不到的內層（只給 AI）＋這裡的服裝規範；意圖解析與萃取：穿著的物品 id、部位清單、套裝 id |
| 狀態欄 | 群組「形象」：服裝、配戴、衣著（凌亂）；點開衣櫃 |
| 面板 | 「衣櫃」（工具列）：現在穿著（脫下、拿掉、整理）、套裝（換上、刪除、記下目前的穿搭）、可以換的衣物（穿上）、不在身邊的衣物（淡色） |
| 查詢 | `appearance`、`isWorn(itemId)`、`worn`、`presets`、`dressCheck(codeId)`、`dressCodeHere` |
| 貢獻點 | 收集 `appearance`；貢獻 `itemStatus`（穿著中） |

### 3.5 `relations`（12 §1，工單 `M3-relations`）

| 項目 | 內容 |
|---|---|
| 狀態 | `Record<人物 id, { affinity, trust, attitude? }>`（−100–100 整數；沒有紀錄的人是 0/0） |
| 衍生 | `leverage` = 貢獻點 `leverage(npcId)` 的總和夾在 0–100（12 §1「衍生計算，不直接手動加減」），附每一份的理由 |
| 指令 | L2 `adjust_relation {npc, affinity?, trust?, reason?}`、`set_attitude {npc, attitude}` |
| 事件與撤銷 | `relation_changed`（實際變化量，撤銷反向）、`attitude_set`（撤銷還原舊的）、`relation_cleared`（訂閱 `npc_removed`） |
| prompt | 貢獻 `personProfile`：在場人物的檔案多一行「關係：好感 20、信任 15、籌碼 5（欠她 ¥500）；她怎麼看你：……」（萃取的檔案本來就有 id） |
| 狀態欄 | 群組「人際」（預設摺疊）：有紀錄的人，在場的在前 |
| 面板 | 人物頁（npc）：三條數值、籌碼的理由、態度 |
| 查詢 | `get(npc)`、`leverage(npc)`、`all` |

---

## 4. 模組之間怎麼互相用到

不直接 import。箭頭是「用到」：

| 誰 | 用誰 | 怎麼用 |
|---|---|---|
| `wardrobe` | `inventory` | `dependencies`；查詢 `inventory.item / accessible / components / items`；後續指令 `move_item`、`clear_item_mark`；訂閱 `item_removed`、`item_given`、`item_moved` |
| `wardrobe` | 任何模組 | 收集 `appearance`（`body` 的可見標籤；之後 `appearance`、塞壬） |
| `body` | 任何模組 | 收集 `staminaRecovery`（`economy` 的飲食檔次；之後住處品質） |
| `relations` | 任何模組 | 收集 `leverage`（`economy` 的債務；之後 `social` 的秘密與證據） |
| `core.people` | 任何模組 | 收集 `personProfile`（`relations`） |
| `inventory` | 任何模組 | 收集 `itemStatus`（`wardrobe` 的「穿著中」） |
| `economy` | `body`（可選） | 有 `body` 時，帳單逾期送 `modify_stress` |
| `economy` | `relations`（可選） | 有 `relations` 時，私人借款查 `relations.get` 判定對方肯不肯 |
| `economy` | `core.calendar` | 後續指令 `add_calendar_entry`（owner `economy`）；查 `core.calendar.entries` 去重 |
| `inventory` | `body`（可選） | 有 `body` 時，消耗品的效果送 `modify_stamina`、`modify_stress` |

可選的用法一律先 `ctx.has('模組id')`，沒有那個模組時照樣能玩（每個模組的測試都只載自己）。

---

## 5. 世界資料與題材模組分開

- 題材模組只寫規則、預設值（資料缺的時候用）與資料的解析；**具體的物品、價格、地點 id、服裝規範的文字、開局的錢與衣服都在世界包**（`engine/src/worlds/lustincity/data/base.json` 的 `modules` 與 `start.modules`）。
- 每個模組的工單寫清楚自己的資料格式與預設值；`M3-life-data`（lic-data）照格式寫魔都迷途的資料，用各模組的 `checkData` 檢查。
- 模組的測試自己帶測試資料（`testSession` 的 `world` 參數），不依賴魔都迷途的資料。

| 模組 | `world.modules.<id>`（世界的資料表） | `start.modules.<id>`（開局） |
|---|---|---|
| `body` | 檔位字、睡眠參數、擺爛日、精力耗盡的標籤名、狀態標籤範本（07 §2.4 的 YAML） | 精力、壓力、開局的標籤 |
| `economy` | 貨幣、扣款順序、生活檔次（06 §3.1）、大額門檻、逾期的壓力、資產檔位字、籌碼比例、私人借款的門檻、帳單提前幾天排進行事曆 | 帳戶與餘額、固定支出（房租）、生活檔次、開局的債務 |
| `inventory` | 物品目錄、標記種類 | 容器（隨身、合租房的衣櫃……）、開局的物品 |
| `wardrobe` | 穿著部位、換裝分鐘數、洗衣地點、服裝規範（附錄 A） | 開局穿著、套裝預設（含「上班裝」） |
| `relations` | （沒有） | 開局的關係（周以寧） |

---

## 6. 設計書裡寫成程式上限的故事性限制

使用者的原則（2026-12-16，ADR 0019、0021）：「不管是意圖解析還是萃取，我們的限制用的都是提示詞，不是程式」。程式只做結構檢查：型別、值域夾值、對象存在、溢位、資料的一致。M3 範圍內設計書寫成程式限制的：

| 出處 | 原文 | 屬於 | 改法 |
|---|---|---|---|
| 05 §2.3 | 「敘事生成的物品須通過驗證：價值上限依主角經濟水準與情境限制，不可憑空產生高價物品」 | 故事 | 寫進 `create_item` 的參數說明與萃取提示（「價格照正文與主角的處境估，不要憑空出現名貴的東西」）。程式只檢查價格是 ≥ 0 的整數 |
| 05 §2.3 | `estimatedPrice`「驗證器依情境夾到合理範圍」 | 故事 | 同上 |
| 05 §2.3 | 「門禁卡、證據、合約附件等會改變規則判定的物品不能用這個指令建立」 | **結構**（規則的完整性，不是數量或範圍） | 保留：目錄定義裡有會改變規則的組件時 `create_item` 拒絕；敘事物品的參數本來就沒有這些組件 |
| 05 §4.1.1 | `extras`「上限 8 筆」 | 故事／顯示 | 寫進 `add_extra_wear` 的參數說明（「一般同時不超過 8 件」）；程式不限筆數，介面自己決定怎麼排 |
| 12 §1 | `attitude`「≤ 60 字」 | 故事 | 寫進 `set_attitude` 的參數說明；程式只截到安全網 300 字（ADR 0021 的文字安全網） |
| 07 §2.7 | 部位的形態「≤ 80 字建議」 | 故事 | 不在 M3；M8 照同樣做法 |
| 06 §3.2 | 「預設職業與 AI 新建正規職業的薪資夾在這些範圍內」 | 故事 | 不在 M3（M5）；先記在這裡：寫進建立職業的參數說明，程式不夾 |
| 03 §5.2 | 「statuses（狀態標籤：只能從以下清單加入）」 | 故事（而且已被 07 §2.4 的開放清單取代） | 照 07：標籤是開放清單；範本只提供預設效果 |
| 03 §3.3 | 內心想法「≤ 40 字」 | 故事 | 不在 M3；M1 已經寫在提示詞 |
| 05 §6.4 | 議價「最低 0.70」 | **引擎的判定**（議價的結果由引擎擲骰，不是 AI 輸出的限制） | 不在 M3（M6）；保留為判定規則 |

程式保留的結構檢查（每張工單都寫明）：數值的值域（精力、壓力 0–100；好感、信任 −100–100；餘額 ≥ 0；數量 ≥ 1）、對象存在（帳戶、帳單、物品、容器、人物、部位）、效果種類是列舉、餘額不夠不能付（值域）、時間不溢位（`isGameTime`）、文字的安全網（寬鬆）。

---

## 7. 執行順序與並行

同時最多 4 個子代理；`kernel/` 與 `ui/src/stores/game.ts` 一次只能有一張單在改。每一步做完由總指揮 commit。

```
第 0 步  M3-core（lic-architect，單獨）
第 1 步  M3-body ‖ M3-economy ‖ M3-inventory ‖ M3-relations        （4 個 lic-feature，各改自己的資料夾）
第 2 步  M3-wardrobe ‖ M3-panels-ui                                   （wardrobe 要等 inventory；panels-ui 只要 core）
第 3 步  M3-life-data（lic-data）
第 4 步  M3-wiring（lic-feature）
第 5 步  M3-life-ui（lic-ui）
第 6 步  M3-whitebox（lic-tester-whitebox）＋ lic-review（M3 收尾審查）
```

- 第 1 步的四張單只改 `engine/src/modules/common/<自己>/` 與自己的測試，彼此不碰同一個檔案。**都不改** `modules/common/index.ts`（登錄由 M3-wiring 一次做）。
- `M3-panels-ui` 可以提早到第 1 步（只依賴 M3-core 與 `panelFixture`），把 `M3-relations` 移到第 2 步；兩種排法都不會同時改同一個檔案。
- `M3-life-data` 的資料格式在各模組工單裡已經定好，想再提早可以和第 2 步一起開工，但衣櫃部分的檢查要等 `M3-wardrobe` 提交才會過。
- 關鍵路徑：core → inventory → wardrobe → life-data → wiring → life-ui → whitebox。

---

## 8. 要使用者決定的事

每一項都寫了建議；照建議做就不用回覆。

| # | 事情 | 前因後果 | 建議 |
|---|---|---|---|
| D1 | **衣物狀態改成「標記」** | 05 §4.3 是四個 0–100 的數值（髒污、破損、濕、凌亂）。M3 沒有任何規則讀這些數值（P9），AI 也只需要知道「襯衫濕了」。數值還要決定每輪掉多少、多少算髒——都是沒有讀者的設計 | 物品上的標記（種類＋一句描述：濕了會自己乾、髒了要洗、破了要補）＋整套衣著的「凌亂」一句話（整理衣著清掉）。之後真的有規則要讀數值再加 |
| D2 | 外觀的 `tidiness`、`attractiveness` 延後 | 05 §5.1 有，但 M3 沒有讀者；吸引力三檔是開局外貌（15 章）的欄位 | M3 不算；外貌（M8）與開局（M11）時再決定怎麼衍生 |
| D3 | 身體部位檔案延後 | 07 §2.7、03 §3.1 的十四個部位文字欄不在附錄 C 階段 3 | 延到 M8 和外貌投資、改造一起做；M3 主角外形仍用 `protagonist.description` |
| D4 | 擺爛日不自動取消行程 | 07 §2.3「當日行程自動作廢」；但 ADR 0006 定了「有沒有赴約由正文決定，缺席的後果由排行程的模組判定」 | 發 `slump_started`（事實與鉤子：今天什麼都不想做），行程留著；排行程的模組（M5 的班表、M9 的課表）訂閱它自己判定 |
| D5 | 精力歸零只加標籤、不自動推進時間 | 07 §2.2「強制休息：當前行程中斷，進入休息」。系統替主角推進幾小時，等於替玩家行動 | 加「精疲力盡」標籤（睡覺才會拿掉）、事實與鉤子，正文寫她撐不住；要花精力的判定行動由各自的模組擋（精力不夠） |
| D6 | 固定支出一律在到期日自動扣款、不夠就逾期 | 06 §2.1 有 `autoPay`；§2.2「帳單日由行事曆觸發，餘額不足時產生逾期事件」 | M3 一律自動扣款（沒有手動繳的固定支出、沒有寬限期）；帳單由經濟模組自己的每日 tick 扣，行事曆只是顯示與提醒（AI 取消行事曆項目也不會讓房租消失） |
| D7 | 大額交易的門檻 | 01 §3.6「不可逆的大額交易：借貸、大額轉帳」要玩家確認，但沒有寫多少算大額 | 世界資料 `majorAmount`，魔都迷途預設 ¥3,000（約一個月房租）。玩家打字說要花就直接執行，只有萃取寫到的不記錄 |
| D8 | 私人借款：對方肯不肯借由引擎判定 | 借錢是主角的重大決定（只聽玩家的），但「對方答不答應」是結果，照「引擎決定結果」不能交給正文；萃取又不能記重大決定，若交給正文，帳上永遠不會有私人債 | `borrow` 是判定行動：好感＋信任 ≥ 門檻＋金額／比例（資料可調；預設小額對陌生人也借得到）。沒有 `relations` 模組時一律肯借。正文照判定的結果寫 |
| D9 | 借貸只做私人債務 | 06 §5 的借貸階梯、利率、催收是 `loan` 模組 | M3 只有向人物借、還；利息、期限的後果交給正文（到期日進狀態區與行事曆）。`loan` 模組之後做 |
| D10 | **面板的按鈕排進下一輪** | 按「換上上班裝」「付清房租」要不要立刻跑一輪正文？立刻跑：每按一次就等 AI、花錢；另開「不經回合的即時操作」：時間線、Swipe、撤銷都假設事件屬於某一輪，要另訂規則 | 按鈕把指令排進下一輪（輸入框上方的小標籤，可以取消）；玩家再打字一起送出，或什麼都不打直接送（用按鈕上的字當這一輪的行動，和地點動作一樣） |
| D11 | 生活檔次對精力恢復的倍率 | 06 §3.3「檔次影響精力恢復」，07 沒寫數字 | 資料：極限節約 ×0.9，其他 ×1.0 |
| D12 | 收支明細與月報 | 06 §2.3 月報「供玩家查看並寫入事件記憶」 | 明細全部保留（存檔大小可以接受：生活費一段一筆）；月報由引擎組成文字（不呼叫 AI），進記憶 |
| D13 | 開局的錢 | 林夏「手頭只剩一個月的房租」；附錄 A 沒有這個開局 | 現金 ¥300、微信錢包 ¥150、銀行卡 ¥2,650（共 ¥3,100）；房租 ¥2,500 月底從銀行卡扣、水電網路通訊 ¥400 每月 15 日；生活檔次極限節約＋公共交通（每天 ¥50）。不賺錢的話九月底房租就會逾期（附錄 C 的驗證情境） |
| D14 | 開局的關係 | 周以寧是室友 | 好感 20、信任 15、態度「把你當成好相處的室友，但不太過問你的事」；阿Ken 沒有紀錄（0/0） |
| D15 | inventory 與 wardrobe 維持兩個模組 | architecture §3 的歸屬表（使用者確認版）已經分開 | 照表；衣櫃依賴物品 |
| D16 | 新的不變式 | `dev/invariants.md` 正在被 M2 收尾批修改 | M3-core 完成時由它加進 invariants（§10 的 M3-INV-1…），不在這一步改 |
| D17 | 容量、保暖、尺寸不做 | 05 §3.1 的 `capacity`、§4.1 的 `warmth`、`sizeFit` 沒有讀者 | 不做；「出門要帶什麼」由正文呈現 |

---

## 9. 衝突

### 9.1 設計書之間

| # | 衝突 | 以哪個為準 | 要改的 |
|---|---|---|---|
| C1 | 03 §5.2「狀態標籤只能從以下清單加入」 vs 07 §2.4「標籤是開放清單」 | 07（CLAUDE.md 已取代表：狀態標籤固定目錄 → 開放清單） | 03 §5.2 改寫成開放清單（總指揮改設計書） |
| C2 | 03 §2 狀態欄群組「人際」的模組寫 `social_network` vs architecture §3 的 `relations`（12 §1）／`social`（12 §2–5） | architecture §3 | 03 §2 改成 `relations` |
| C3 | 07 §2.4 YAML 用了效果表沒有的 `action_cost_mod` 與 `{ stress: +10 }` | 效果表（五種） | YAML 的 `stress` 改成 `stress_daily`；`action_cost_mod` 沒有讀者，M3 不支援（寫進描述）；07 改 |
| C4 | 05 §4.3 衣物狀態數值 vs P9 | P9（決定 D1） | 05 §4.3 改寫成標記 |
| C5 | 06 §2.2「帳單日由行事曆觸發」 vs ADR 0006「行事曆項目由排它的模組判定」 | ADR 0006（決定 D6） | 06 §2.2 補一句「由經濟模組的每日結算扣款，行事曆顯示與提醒」 |
| C6 | 06 §2.1 `Debt` 的利率、還款計畫、合約、違約事件 | M3 只有私人債（決定 D9） | 不改設計書；`loan` 模組做時再補 |
| C7 | 07 §2.2「歸零：強制休息」 vs 01 §3.6「系統可以施壓，不能替玩家決定」 | 01（決定 D5） | 07 §2.2 改成「精疲力盡標籤＋事實」 |
| C8 | 07 §2.3「當日行程自動作廢」 vs ADR 0006 | ADR 0006（決定 D4） | 07 §2.3 改 |
| C9 | 12 §1 `attitude ≤ 60 字`、05 §4.1.1 `上限 8 筆`、05 §2.3 價值上限 | 提示詞（§6） | 三處補「寫在提示詞」 |

### 9.2 和現有實作

| # | 衝突 | 處理 |
|---|---|---|
| I1 | `WorldPack` 沒有放模組資料的地方 | M3-core 加 `modules` |
| I2 | 萃取會把「主角欠阿Ken兩百元」記成通用事實（03 §5.3 的例子），經濟也記一筆債務 → 同一件事兩處 | `economy` 的萃取提示寫「錢的收支、借還用指令記，不寫成事實」；兩處都有時不算錯（事實會被整理），不在程式去重 |
| I3 | 測試模式（e2e 的 `FIXTURE_MODULES`）有 `test.energy` 的「精力」，加上真的 `body` 後狀態欄會有兩個精力 | 測試模組保留（舊的 e2e 靠它）；`M3-life-ui` 檢查既有 e2e，必要時改用 `fixtures: false` |
| I4 | architecture §4 的範例模組叫 `body`、用 `energy` | M3-core 更新範例（改成 `stamina`，指向真的 `body` 模組） |
| I5 | `ui/src/stores/game.ts` 的送出流程只有 `runTurn` 與 `runAction` | M3-panels-ui 加排程的指令（`runStaged`） |
| I6 | 後續指令（`ctx.dispatch`）一律做合理性檢查，連萃取引起的也是：衣櫃把萃取記的穿著搬到隨身時會被物品的「不在身邊」擋下 | M3-core：連鎖起點是萃取的後續指令略過合理性（ADR 0030 決定「萃取記錄引起的後續指令」） |

---

## 10. 建議的新不變式（M3-core 完成時寫進 `dev/invariants.md`，接續編號）

| 暫編 | 不變式 | 出處 |
|---|---|---|
| M3-INV-1 | 錢不會是負的：任何來源的支出、轉帳、還款、扣款都不會讓帳戶餘額小於 0；不夠時拒絕或記成逾期帳單 | 06 §2；ADR 0031 |
| M3-INV-2 | 精力、壓力在 0–100，精力不超過上限；好感、信任在 −100–100；籌碼在 0–100 且只由貢獻點衍生（沒有指令能直接改） | 07 §2、12 §1 |
| M3-INV-3 | 穿在身上的物品一定存在、一定在隨身容器；同一個部位最多一件 | 05 §4；ADR 0031 |
| M3-INV-4 | 外觀不存進狀態，每次由穿著、標記、凌亂與貢獻點衍生 | 05 §5.1 |
| M3-INV-5 | 會改變規則判定的物品組件不能由 `create_item` 建立 | 05 §2.3 |
| M3-INV-6 | 貢獻點、面板的 render 是唯讀的（不能擲骰、送後續指令、進出場景） | ADR 0030 |
| M3-INV-7 | 面板按鈕灰掉的理由和真的送出時被拒絕的理由相同（同一個試算） | ADR 0030；INV-26 |
| M3-INV-8 | 題材模組的具體資料（物品、價格、地點 id、規範文字、開局值）只在世界包；模組的預設值不含世界觀名詞 | architecture §4 第 8 點 |
| M3-INV-9 | 帳單、生活費的結算逐日照時間順序，跨多天的等待和一天一天等的結果相同（餘額、逾期、明細的金額） | ADR 0031 |

---

## 11. 附錄 C 階段 3 的驗收對照

| 附錄 C | 在哪裡驗 |
|---|---|
| 組件式物品（定義／實例分離）；容器 | `M3-inventory.test.ts` |
| 帳務、固定支出、帳單 | `M3-economy.test.ts` |
| 衣櫃分層穿著與外觀衍生；套裝預設；服裝規範檢查 | `M3-wardrobe.test.ts` |
| 「換上『上班裝』後外觀描述自動注入 prompt」 | `M3-wardrobe.test.ts`（測試資料）、`M3-life.test.ts`（魔都迷途的資料、登錄後）、`M3-life-ui` 的 e2e（假 AI、從介面按）、`M3-whitebox`（真 AI） |
| 「月底扣房租，餘額不足觸發逾期事件」 | `M3-economy.test.ts`、`M3-life.test.ts`、`M3-life-ui`、`M3-whitebox` |
