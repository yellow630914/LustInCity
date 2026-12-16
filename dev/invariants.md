# 不變式

測試引用時寫編號（例：`it('INV-3：…')`）。新增時編號接續，不重用。

| 編號 | 不變式 | 設計書 | 目前的測試 |
|---|---|---|---|
| INV-1 | 所有角色（主角、世界書角色、敘事生成的 NPC）年滿 18 歲：存進狀態的年齡一律通過 `checkAge`。世界包的角色與開局的主角不合格就不載入；敘事生成的新人物（含人物標籤裡的未知角色）年齡缺少、看不懂或未滿 18 時照 18 歲建立（`adultAge`，ADR 0015） | 16 §1、CLAUDE.md；ADR 0009、0015 | tests/turn.test.ts、tests/world.test.ts、tests/entities.test.ts |
| INV-2 | 狀態只經由事件改變：寫入點是 `Kernel.apply`，每個事件型別只有一個擁有者 | 01 §5 | tests/kernel.test.ts |
| INV-3 | 事件日誌可以重播：從開局狀態重播目前分支的全部事件，得到相同的輪次、時間、地點、事實、人物、正文、紀要、待確認請求、場景模式、種子與模組狀態（LLM 的輸出以事件 payload 保存，重播不呼叫 LLM）；每個分支都能從根重播 | 01 §5、§5.3 | tests/kernel.test.ts、tests/confirm.test.ts、tests/swipe.test.ts、tests/subscribe.test.ts、tests/scene.test.ts、tests/smoke |
| INV-4 | 時間只由引擎推進，而且只會前進（`time_advanced` 的分鐘數 > 0）；推進後的時間是安全整數、不超過 `GAME_TIME_MAX`（結構上的上限，不是故事上的上限；超過時拒絕「時間超出遊戲能記錄的範圍」） | 01 §4.2；ADR 0018 | tests/kernel.test.ts、tests/boundary/m1-bugs.test.ts、tests/boundary/m1-core.test.ts |
| INV-5 | AI 不能改變判定結果：判定摘要的事實由引擎產生，正文規則 N1 鎖定 | 01 §4 | tests/prompts.test.ts |
| INV-6 | 指令只能由允許的來源發出：L2 / L3 不開放給介面；判定類的行動（`judged`，例：擲骰、移動、等待）不開放給萃取（萃取送來時改用記錄用的指令或拒絕）；萃取的同步指令（`arrive`、`advance_time`）只開放給萃取；回答確認（answer）只開放給介面與意圖解析；撤銷（undo）只開放給介面；新實體（`create_npc`、`create_location`，L3）不開放給介面；結束場景（end_scene）不開放給萃取；地點動作的按鈕只能送開放給介面的指令（建立 kernel 時檢查） | 01 §3.3；ADR 0007、0008、0011、0013、0014 | tests/kernel.test.ts、tests/changes.test.ts、tests/confirm.test.ts、tests/entities.test.ts、tests/actions.test.ts、tests/scene.test.ts |
| INV-7 | 主角的重大決定（模組的 `confirm`、驗證規則的 `ask_player`）只聽玩家的：介面與意圖解析（玩家自己的話）直接執行；意圖解析標 `ask` 時只存成確認請求；萃取寫到的不執行（記成 `decision_unrecorded`）；系統與導演提出的拒絕；模組的後續指令（ADR 0012）要做重大決定時，連鎖的起點是玩家（介面、意圖解析）才存成確認請求，否則拒絕。回答確認時重新驗證；請求存讀檔後仍在 | 01 §3.6；ADR 0008、0012 | tests/kernel.test.ts、tests/confirm.test.ts、tests/subscribe.test.ts、tests/smoke |
| INV-8 | 一輪失敗時（含重生成正文、重新判定），狀態與分支都還原到這一輪開始前（萃取失敗例外：保留正文，紀要只放引擎事實）；確認請求的回答隨那一輪一起還原 | 01 §4 | tests/turn.test.ts、tests/swipe.test.ts |
| INV-9 | prompt 不出現反面年齡字眼（`未成年`、`幼態`、`兒童`、`蘿莉`、`未滿`）：預設提示詞組，以及管線實際送給 AI 的每一個請求（判定摘要與 `MAJOR_DECISION_NOTE`、沒有發生的行動、等玩家回答的事、萃取三段、模組與場景模式的片段）；`checkAge` 的理由只用正面寫法（它可能被模組當成拒絕理由送進 prompt）。玩家匯入的世界書照原樣用，不在此限 | 16 §1.2、D19 | tests/age-words.test.ts、tests/prompts.test.ts |
| INV-10 | 框架不依賴任何世界觀：core / infra / kernel / pipeline / modules 不 import `worlds/`，程式碼不出現世界觀名詞 | dev/architecture.md | tests/layers.test.ts |
| INV-11 | 模組之間不直接 import | dev/architecture.md | tests/layers.test.ts |
| INV-12 | 事件 payload 建立後不可變：kernel 凍結 payload；reducer 不改 payload，也不把 payload 的物件直接放進狀態（要複製）；一輪失敗還原後、讀檔後照樣凍結 | 01 §5；ADR 0018 | tests/kernel.test.ts、tests/boundary/m1-core.test.ts、tests/boundary/m1-bugs.test.ts |
| INV-13 | 撤銷只對「最新一輪、由 AI（意圖解析、萃取）提出、模組有提供反向事件、還沒撤銷過」的變化有效；撤銷寫成反向事件（`causedBy: undo:<事件 id>`）與 `undone`，重播一致；引擎判定、tick、介面送出與在確認卡上確認的結果不能撤銷（玩家打字直接執行的重大決定記在意圖解析的帳上，由模組決定能不能撤銷，ADR 0008）；時間推進不能撤銷 | 01 §4.4、02 §2.2.1 | tests/changes.test.ts、tests/extract-relax.test.ts |
| INV-14 | 重生成正文不改變判定：新版本沿用原本 `turn_resolved` 以前的同一批事件與判定摘要，不重跑意圖解析、不重擲骰 | 01 §3.5、§5.2 | tests/swipe.test.ts、tests/smoke |
| INV-15 | 分支不遺失：Swipe 與切換版本只增加分支，不刪事件；事件的 seq 與 id 在所有分支間唯一；存讀檔保留所有分支 | 01 §5.2 | tests/swipe.test.ts |
| INV-16 | 亂數由「存檔種子 + 事件序號」決定：同一個存檔狀態、同樣的指令擲出同樣的結果；擲骰的結果寫進事件 payload，重播不擲骰；重生成正文沿用判定事件（不重擲），重新判定在新的序號上重擲，一輪失敗後重試用同樣的序號；只能在判定（指令的 resolve、declined、tick 的 run、事件訂閱的 run、場景模式的 turn）中擲骰，萃取記錄的指令與只讀的地方（查詢、狀態欄、prompt 片段、按鈕清單）不能擲；種子開局後不變、存讀檔不變、不進 prompt | 01 §3.5、§5.2；03 §5；ADR 0005、0012 | tests/rng.test.ts、tests/subscribe.test.ts、tests/scene.test.ts、tests/smoke |
| INV-17 | 重播確定性：引擎的程式碼不使用未種子化的亂數與系統時間（`Math.random`、`Date.now`、`new Date()`、`performance.now`、`crypto`），只有 `core/rng.ts` 開新局產生種子時例外 | 01 §5.2、§12 | tests/layers.test.ts |
| INV-18 | 日期、星期、週與月的界線由「遊戲時間 + 世界包的曆法」推導，不存進狀態；換曆法不必改核心；沒有曆法的世界只用「第 N 天」（tick 的週 = 7 天、月 = 30 天） | 01 §3.1、06 §7.1 | tests/calendar.test.ts |
| INV-19 | 行事曆項目只經由事件增減；開始時間不得早於加入時的遊戲時間；同一時間的同一件事不重複加入；每個項目只提醒一次，提醒由 tick 在時間推進時發出（引擎判定，不能撤銷）；行事曆的事件重播一致 | 06 §7、02 §2.2 原則五 | tests/calendar.test.ts、tests/smoke |
| INV-20 | 萃取不做合理性審查，只做結構檢查：萃取的指令略過 `plausibility` 與標了 `plausibility` 的驗證規則，照跑 `validate` 與其他驗證規則（格式、對象存在或照正文新建、時間不倒退、夾值）與年齡檢查；萃取記錄的指令不擲骰（擲骰的那一個指令拒絕，它在擲骰之前造成的變化一起退回，INV-29）；地點不檢查到不到得了、時間不設上限 | 01 §3.3、§3.4；ADR 0007、0016 | tests/kernel.test.ts、tests/extract-relax.test.ts |
| INV-21 | 拒絕的理由、本輪變化與判定摘要裡給人看的文字是完整的句子，不出現指令 id、來源名稱或程式用的英文（指令 id 與來源只留在事件 payload）；被拒絕的一行一律是「行動名稱：理由」（遊戲裡沒有的指令是「這個行動」）；回顯 AI 原文的地方截到 `ECHO_MAX`（20 字），整行不超過 `REASON_MAX`（160 字） | 01 §3.4、§4.4；ADR 0007、0018 | tests/extract-relax.test.ts、tests/kernel.test.ts、tests/boundary/m1-systems.test.ts |
| INV-22 | 確認請求只活一輪：玩家下一次輸入判定完之後，之前輪次沒有回答的請求作廢（`confirmation_expired`），作廢不是拒絕（不呼叫 `declined`、沒有摘要、不進判定摘要）；同一輪同一件事不重複建立請求 | 01 §3.6；ADR 0008 | tests/confirm.test.ts |
| INV-23 | L3 實體的辨識：名字與別名比對前先正規化（全形、大小寫、空白與間隔號、零寬字元、簡繁），比對鍵只用來比對、顯示的名字照正文的寫法；萃取寫了名單上的 id 就是那一個；名字或別名相同的地點是同一個（合併、新的叫法記成別名），同名的人物以 id 區分（萃取標 `new` 才另外建立，只寫名字時取最近出現的那一位並警告）；主角的名字與稱呼不會建成人物，別人的名字不會變成主角的稱呼；別名的增減都是事件，可以撤銷、重播一致 | 01 §3.3、02 §2.4；ADR 0009 | tests/entities.test.ts、tests/boundary/m1-systems.test.ts、tests/smoke |
| INV-24 | L3 實體的新建一律經過 `ctx.entities.check` 的結構檢查（名字必填、文字截斷、數字夾值、選項、參照的實體存在、年齡由 `checkAge` 把關），所有來源都做（萃取也做）；一種實體只有一個擁有者；合不合理（例：這個世界有沒有這種地方）只在寫正文之前判斷（意圖解析、合理性規則），萃取照正文記錄 | 01 §3.3、§3.4；ADR 0007、0009、0011 | tests/entities.test.ts |
| INV-25 | 事件訂閱與後續指令只在判定裡執行：判定的每一步（一個指令、一個 tick、場景模式的一輪、管線直接寫入的一批事件）之後，依事件發生的順序執行（同一個事件依模組載入順序），後續指令走同一條指令匯流排與驗證；重播只套用事件、不執行訂閱；訂閱的事件與後續指令記在 system 帳上（不能撤銷，被拒絕的照樣記 `command_rejected`）；連鎖超過 `SUBSCRIPTION_DEPTH_MAX`（4）代就停，記一筆隱藏的 `subscription_halted`，不會無限連鎖；只讀的地方不能送後續指令 | 01 §3.5、§6；ADR 0012 | tests/subscribe.test.ts、tests/smoke |
| INV-26 | 地點動作的按鈕：清單由引擎算（依 order；地點、顯示條件、場景模式過濾），算清單只讀狀態；灰掉的理由（`ActionView.disabled`）是給人看的句子：模組的 `blocked`，或指令驗證試算的理由——試算和真的送出用同一個驗證，理由和真的送出時被拒絕的那一行（「指令的名稱：理由」）的理由部分相同；按下灰掉的按鈕時的錯誤就是那一行（行動名稱用指令的名稱，不是按鈕上的字）；灰掉的、不在清單上的按鈕按下去不開始這一輪；按下去送那個 L1 指令（來源 ui）、不做意圖解析（重新判定也不做），結果和送同一個指令一樣 | 01 §3.2、§6；04 §3.1；ADR 0013 | tests/actions.test.ts、tests/smoke |
| INV-27 | 場景模式：一次最多一個；`GameState.scene` 只經由 `scene_started` / `scene_ended` 改變（重播一致，兩者都不能撤銷）；萃取不能開始或結束模式；要玩家開口的模式（`enter: 'player'`）只有介面與意圖解析的指令能進入，系統、導演、訂閱與後續指令都不行；模式中玩家隨時可以結束（`end_scene` 與結束按鈕一律可用）；模式中玩家只能用模式允許的指令（回答確認、撤銷、結束場景除外；萃取照正文同步時空的指令 `sync`——`arrive`、`advance_time`——不受模式的清單限制），只在模式中能用的指令模式外拒絕；模式的 prompt 片段與篇幅只在模式中生效（篇幅寫在正文的 user，正文的 system 在進出模式時不變）；判定摘要帶判定完之後的模式 | 01 §7；17 §5.1；ADR 0008、0014、0018 | tests/scene.test.ts、tests/m1-fixes.test.ts、tests/smoke |
| INV-28 | 新人物和既有人物（名字或別名，含世界包還沒登場的角色）或主角同名時照樣建立，本輪變化多一行提示（`npc_name_shared`，不擋、不能撤銷）；同名的規則在提示詞（正文 N9、萃取 E6，可以關掉，正面寫法） | 01 §3.3；ADR 0009、0015 | tests/entities.test.ts |
| INV-29 | 被拒絕＝沒有發生：指令的 `resolve` 進行到一半才被拒絕（萃取的指令擲骰、不能進出場景模式）時，這個指令已經造成的一切都退回——狀態（含模組狀態、事實、事件日誌與序號）、寫進判定結果的事實與鉤子、排進佇列的訂閱與後續指令——只留下 `command_rejected`；本輪變化只有「沒有記錄／沒有發生」那一行；物件參照不變；重播一致 | 01 §3.4；ADR 0007、0014、0016 | tests/kernel.test.ts |
| INV-30 | kernel 不認得具體的模組：core / infra / kernel / pipeline 的程式碼不寫死模組 id 與「模組 id.查詢名」，core / infra / kernel 也不寫死模組登記的實體種類；kernel 與管線要用模組的東西時走 `GameModule.services`（`KernelServices`：地點的定義、人物的名稱），一項能力最多一個提供者，沒有提供者時有退路 | dev/architecture.md §2；ADR 0017 | tests/layers.test.ts、tests/kernel.test.ts |
| INV-31 | 萃取之後的判定不會消失：萃取推進時間之後 tick 與它引起的訂閱寫的事實（`NarrativeBrief.carried`），以及記帳時產生的劇情鉤子（例：行事曆提醒），在下一輪的判定摘要出現一次（存在 `record_written` 的 `carry`）；重生成沿用、重新判定再讀一次、存讀檔與重播一致；那一輪的紀要記下全部的事實 | 01 §4.2；ADR 0007、0012、0018 | tests/m1-fixes.test.ts |
