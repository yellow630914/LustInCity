# M3-core 完成後給下游工單的注意事項

> 由 M3-core 的架構師整理（2026-12-17）。下游工單（body、economy、inventory、relations、wardrobe、panels-ui、wiring）開工前先讀。和工單衝突時以這份與 `dev/architecture.md` §24 為準。

## 共通
- 冒煙測試第 2 步要求每套內建世界觀的 `kernel.dataProblems(world)` 為空。`checkData` **只回報格式錯的資料**；缺資料用模組自己的預設值，免得 wiring 與 life-data 之間冒煙變紅。
- 面板按鈕送的指令必須開放給 ui，否則 `availablePanels` 會丟 KernelError；這在呼叫 `availablePanels` 時才檢查，模組測試要實際呼叫一次。
- 貢獻函式、面板的 `title`、`when`、`render` 在唯讀範圍執行：不能擲骰、不能 dispatch、不能進出場景。收集貢獻的一方遇到形狀不對的值要略過、不丟錯。
- 萃取引起的後續指令略過 `plausibility`（含 `plausibility: true` 的規則），`validate` 照樣執行。「不在身邊」「不在隨身容器」這類檢查寫在 `plausibility`，不能寫在 `validate`。
- 新不變式預留編號：economy INV-46、51；body 與 relations INV-47；wardrobe INV-48、49；inventory INV-50。完成時補測試、把那一列從「待實作」移到主表，測試名稱用這些編號。
- 模組之間不直接 import；只經由指令、事件、`ctx.gather` 貢獻點、查詢。

## body
- `ctx.gather('staminaRecovery', hours)` 收集精力恢復的貢獻；外觀標籤用 `contributes.appearance` 交出；狀態欄數值條用 `note` 顯示檔位。
- 開局值在 `initState` 從 `world.start?.modules?.[id]` 讀。
- `body.person` 是 `scope:'person'` 的面板，subject 為 `'pc'` 時才有內容。architecture §4 的範例照 body 寫，可照抄結構。

## economy
- 貢獻 `leverage`（給 relations）與 `staminaRecovery`（給 body，生活檔次倍率）。
- 狀態欄群組 `panel:'economy.finance'` 必須指向自己有的 game 面板，否則建立 kernel 時丟錯。
- 要玩家填金額的按鈕（`ask`）不預先試算，參數不對時送出那一輪才被拒絕。

## inventory
- `gather('itemStatus', itemId)` 收集物品狀態（wardrobe 會貢獻「穿著中」）；面板 `inventory.items`。
- 萃取引起的搬移是後續指令，不做合理性檢查（見共通最後一點）。

## relations
- 貢獻 `personProfile(npcId)`，值必須是**單行字串**，出現在人物檔案標題之後；空白或非字串會被略過。
- `gather('leverage', npcId)` 收集籌碼；`relations.person` 是 person 面板；群組可 `collapsed: true` 不設 panel。

## panels-ui
- 從 `@engine/pipeline/panels` 用 `availablePanels(s, scope, subject)`、`runStaged(s, input, staged)`、`StagedCommand`。
- `kernel.status` 回傳 `StatusGroupView[]`：`panel`、`collapsed` 只在有設定時出現，`collapsed` 只會是 true。
- `PanelButtonView.disabled` 是理由字串，顯示用 `rejectionText(type, disabled)`（和送出被拒時同一行）。
- 場景模式中面板按鈕是灰掉，不是藏起來（地點動作是藏起來）。
- 排程的指令依序判定，但每個按鈕的 `disabled` 用「現在」的狀態算；介面要顯示這一輪結果裡的拒絕訊息。
- 沒有輸入、只按按鈕時不做意圖解析，這一輪的行動是按鈕標籤用「；」接起來。
- e2e 可用 `panelFixture`（`fixtures:'all'`）：群組 `test.panel` 預設收合，點開打開 `test.panel.main`；「花掉 99 枚」一定是灰的；「記一筆」要填字（ask）；人物頁 `test.panel.person`。

---

# 各模組完成後的注意事項

## relations（完成）
- wiring：`COMMON_MODULES` 登錄 `[RELATIONS_ID]: relationsModule`，世界觀模組清單也要加；沒有 `dependencies`，靠 `core.people` 的查詢與 `ctx.entities`。只有 `world.start.modules.relations`，沒有 `world.modules.relations`。
- life-data：開局關係寫在 `start.modules.relations`，格式 `{ 人物id: { affinity?, trust?, attitude? } }`；id 必須是 `world.characters` 的角色（否則 `checkData` 回報、冒煙會紅）；值 −100–100；態度一句 60 字內。籌碼不能寫在資料，只能由別的模組貢獻。
- panels-ui：面板 `relations.person`（scope person，subject 為 pc 時不出現）：好感、信任（−100–100）、籌碼（0–100，`sub` 是理由用「；」接）三條數值條；「對方怎麼看你」一列文字，沒有態度時 muted「還不清楚」；沒有按鈕。狀態欄群組 `relations`（「人際」、order 40、collapsed、icon users）沒有 panel；每列 `{ label: 名字, text: '好感 20｜信任 15' }`，沒有紀錄時不顯示。
- economy（D8）：查詢 `relations.get(npcId)` → `{ affinity, trust, leverage, attitude? }`（沒紀錄 0/0）；`relations.leverage(npcId)` → `{ value, why[] }`；`relations.all()`。貢獻籌碼：`contributes.leverage: (ctx, npcId) => ({ value, why })`，加總後四捨五入、夾 0–100。
- INV-47：relations 部分的測試在 `tests/M3-relations.test.ts`；body 完成後一起移到主表。

## body（完成）
- wiring：登錄 `'body'`（`BODY_ID`），依賴 `core.time`，從 `./body` 匯出 `bodyModule`。economy 的 `bill_overdue` 可送 `modify_stress`（來源 system）。
- life-data：資料放 `base.json` 的 `modules.body`（可省略，用預設），開局 `start.modules.body`；格式見 `engine/src/modules/common/body/data.ts` 的 `BodyData`、`BodyStart`（bands、sleep、slump、exhausted.tag、defaultHours、statusTemplates）。statusTemplates 每項要 `id`、`name`，id 不重複；開局 `statuses[].template` 填範本 id。資料裡不要寫「；」，名稱與描述要短。
- panels-ui：面板 `body.person`（scope person，subject 為 pc 才有內容）沒有按鈕，兩節：`status`（標籤）與 `experiences`（經歷時間軸）。狀態欄群組 `body`（「身體」、order 10）兩條 meter（`note` 是檔位字）＋ tags 列，沒有 panel。精力 meter 的 `max` 會隨標籤降低，不要寫死 100。沒有「睡覺」按鈕；介面要放可送 `sleep`（ui 來源，`hours` 或 `until`）。
- INV-47：body 部分測試在 `tests/M3-body.test.ts`；與 relations 一起移到主表（總指揮做）。

## inventory（完成）
- 總指揮裁決：萃取來源的 `use_item` 照樣套效果（引擎算），萃取提示寫明「use_item 的精力、壓力效果由遊戲算，不要另外再記一次」（提示詞，不用程式）。萃取 prompt 裡 L3 名單與 `inventory.ids` 片段重疊，先保留，白箱看 token 再決定。
- 面板按鈕（ui 來源）做的丟掉、移動**不能撤銷**（kernel 的 `UNDOABLE_SOURCES` 只有 intent、extraction）。
- wardrobe：貢獻 `itemStatus` `{ text: '穿著中', hideInCarried: true }`（參數 itemId）。穿著搬移走 `move_item { item, to: 'carried' | 容器id }`；已在目標容器會被拒，先看 `inventory.item(id).container`；非萃取起點會做合理性（物品與目標要可存取），換上前自己確認 `inventory.accessible(id)`。查詢：`inventory.item/accessible/containerAccessible/components/marks/find/here/containers`；`wearable` 形狀 `{ slot: string | string[]; style?; exposure?; formality?; identifying? }`，敘事衣物 `slot` 是原文（可能 ''），自己對應部位。洗衣清標記送 `clear_item_mark { item, mark: kind }`（ui 不行）。可訂閱 `item_moved/item_removed/item_given/item_used/item_restored/item_created/item_marked/item_mark_cleared/item_mark_expired`；數量減到 0 才移除；`item_restored` 視同回到快照容器。衣櫃容器是開局資料（kind 例 'wardrobe'），隨身容器 id `carried`。
- wiring：`import { inventoryModule } from './inventory'`，id `inventory`，依賴 `core.time`、`core.space`、`core.people`；對 body 是可選依賴；wardrobe 要排在它之後。
- life-data：目錄 `world.modules.inventory = { items: ItemDef[], marks?: MarkDef[] }`（寫了 marks 就整份取代預設三種）；開局 `world.start.modules.inventory = { containers?, items? }`；開局容器 `location` 要是存在的地點、id 不可用 `carried`；開局物品 `def` 要在目錄。目錄裡有 access、evidence、fixture、device 組件的物品敘事不能建立。
- panels-ui：面板 `inventory.items`（toolbar、order 40、icon backpack），節 `carried`、`box:<容器id>`、`away`（collapsed、muted）；按鈕 use_item、discard_item、move_item（不帶 ask），「放進〈容器〉」最多 3 個；沒有狀態欄群組。

## panels-ui（完成）
- 工具列的面板入口在 GameView 的 `.tools` 列；灰掉的按鈕用 `aria-disabled`＋`.off`（測試要 `click({ force: true })`）。
- store：`staged`（shallowRef）、`stage/unstage/clearStaged/panels/toolbarPanels/rejectionOf`；有排程時 `send` 走 `runStaged`；新遊戲、讀檔、切換版本、重生成、重新判定都清空排程。
- 「人際」群組還沒用真 relations 驗過（世界還沒掛 relations）；wiring 後由 life-ui 補 e2e。
- 確認卡的回答（answer）不帶上排程，之後再決定要不要一起送。

## economy（完成）
- wiring：依賴 `core.time`、`core.calendar`、`core.people`；登錄進 `COMMON_MODULES` 與世界觀模組清單，順序不限。有 body 才送 `modify_stress`；有 relations 才查 `relations.get`。貢獻 `leverage { value, why }`、`staminaRecovery { factor, why }`。
- life-data：`world.modules.economy`（`EconomyData`，全部選填；`currency`、`lifestyle[類別]` 檔次清單 `id/name/monthly/recovery?`、`lifestyleNames`、`wealthBands`、`majorAmount`、`overdueStress` 等）；`start.modules.economy`：`accounts`（id、name、kind cash/wallet/bank、balance）、`expenses`（id、name、amount、every、dueDay 1–31 或 -1 月底、account、category、locked）、`lifestyle`（類別→檔次 id）、`debts`（creditor 人物 id、due）。房租 `locked: true`、`dueDay: -1`、帳戶銀行卡；水電每月 15 日。完成後 `kernel.dataProblems(world)` 必須為空。
- 萃取方向：借出用 `spend`（what「借給〈名字〉」）；主角還錢用 `repay`，別人還主角用 `earn`；贈與 spend／earn；借入萃取不記（要玩家開口）。
- panels-ui／life-ui：帳務面板 `economy.finance`（toolbar、wallet、order 20），節 accounts、bills、debts、expenses、lifestyle、recent（收起）、reports（收起）；「付清」送 `pay_bill`（錢不夠灰掉）、「還錢」送 `repay`（ask 金額，超過剩餘夾到還清）、「取消」送 `remove_expense`（locked 沒按鈕）、生活檔次「改成〈檔次〉」送 `set_lifestyle`。沒有「借錢」按鈕（`borrow` 開放給 ui，要接在人物頁的話由 life-ui 決定）。狀態欄群組 `economy`（「經濟」、panel economy.finance）：「錢」（`¥3,100｜捉襟見肘`）、逾期、欠款。
- 逐日結算一次最多 3660 天（結構安全網）。INV-46、51 測試在 `tests/M3-economy.test.ts`（總指揮移到主表）。

## wardrobe（完成）
- wiring：`COMMON_MODULES` 登錄 `[WARDROBE_ID]: wardrobeModule`（id `wardrobe`），世界觀清單也要加；依賴 `core.time`、`inventory`，排在 inventory 之後。
- life-data：`world.modules.wardrobe = { slots?, minutes?, laundry?, dressCodes? }`（slots 寫了就整份取代預設 15 部位；laundry 是地點 id；dressCodes `{ id, text, check?: { formalityMin?, exposureMax? }, locations? }`）。開局 `start.modules.wardrobe = { worn?: [物品id], presets?: [{ id?, name, items }], extras? }`；穿著的物品必須在 `start.modules.inventory.items`、在隨身（不寫 container）、目錄有 `wearable` 且 slot 對得到部位，否則 checkData 回報、冒煙紅。衣物 slot 寫部位 id 或標準名稱。不寫保暖、尺寸（D17）。
- life-ui：面板 `wardrobe.closet`（toolbar、order 30、shirt）：節 worn（脫下、拿掉、凌亂時「整理衣著」）、presets（換上、刪除、缺件 sub、「記下目前的穿搭」ask name）、available（穿上）、away（collapsed）；節可能不存在。狀態欄群組 `wardrobe`「形象」（panel wardrobe.closet）：服裝、配戴、衣著、氣質。地點動作 `wardrobe.tidy`、`wardrobe.wash`。介面做的穿脫不能撤銷。外觀讀 `wardrobe.appearance`，不要自己算。
- 05 章落差（總指揮處理）：§4.4「檢查衣物是否乾淨」不做（D1 標記不擋穿衣）；§4.2 包包內換裝只靠 inventory 存取判斷。

## life-data（完成）
- base.json 加了 `modules`（body、economy、inventory、wardrobe）與 `start.modules`（加 relations）。物品目錄 44 件（價格照 06 §3 估）、標記 4 種、狀態標籤範本 10 個、服裝規範 3 條（office_formal 限 riverside_office、hotel_lobby 限 fsic_1f、nightclub 限 fsic_mixed）、洗衣地點 old_compound、fsic_b1。
- 開局：精力 75、壓力 35；錢 3,100；容器 carried、home_closet、home_room；開局物品 25 件（id `it_`＋目錄 id）；套裝 pre_work（6 件，不含米色風衣）、pre_casual、pre_sleep；身上穿日常五件；周以寧 20/15。
- wiring：登錄五個模組（inventory 在 wardrobe 前）；之後不傳模組的冒煙也要 `dataProblems` 為空（目前只驗了傳五個模組）；斷言空 inventory、空 economy 的舊測試會失敗（M3-inventory 那項已改成清掉資料）。
