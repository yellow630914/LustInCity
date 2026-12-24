# 魔都迷途 — 開發計畫

> 原則：**先核心、後邊緣**。先把任何世界觀都用得上的核心框架做完整，再做題材模組（現代都市生活），最後做魔都迷途獨有的系統。每個里程碑結束時都能玩，都有可驗證的目標。
> 依據：設計書附錄 C（開發路線圖）。層的劃分見 `dev/architecture.md`；派工方式見 `.claude/skills/lic-workflow/SKILL.md`。

## 總覽

| 里程碑 | 內容 | 層 | 對應附錄 C |
|---|---|---|---|
| **M0** | 工作流與架構切分：lic- 子代理、kernel 模組系統、核心模組、分層檢查、冒煙測試；ui 頁籤 | 核心框架 | 階段 0 |
| **M1** | 核心框架補完：Swipe 與重生成、本輪狀態變化面板、玩家確認、行事曆、亂數、場景模式、地點動作、事件訂閱、L3 實體 | 核心框架 | 階段 1–2 |
| **M2** ✅ 2026-12-17 | 記憶：實體記憶、章節摘要、混合檢索、世界書知識入庫 | 核心框架 | 階段 5 |
| **M3** ✅ 2026-12-18 | 生活基盤（工單見 `dev/work/M3-overview.md`）：身體、經濟、物品與衣櫃、關係 | 題材模組 | 階段 3 |
| **M4** ✅ 2026-12-18 | 舞台：四季國際中心（垂直地圖、門禁、時段、電梯偶遇、居住）、城市節點 | 世界觀 | 階段 4 |
| **M5** ✅ 2026-12-18 | 第一個完整玩法：組織、職業、合約、住處；工作室（助理 → 主播）；批次上班與中斷交棒；租下 2307 | 題材模組 + 世界資料 | 階段 6 |
| **M6** ✅ 2026-12-22 | 手機、訊息、商店 | 題材模組 | 階段 7 |
| **M7** ✅ 2026-12-22 | 玩家直接改資料（社會網絡改由事實與筆記承擔） | 核心＋題材模組 | 階段 8 |
| **M8** ✅ 2026-12-23 | 身體部位與療程、課程（比照上班）、B3 塞壬與校園的世界資料 | 核心 + 題材模組 + 世界資料 | 階段 9 |
| **M9** | 自媒體、平台、直播；場所風聲與掃黃；技能（AI 生成的文字資料＋表列加成清單，黑話系統取消） | 題材模組 + 世界觀 | 階段 10 |
| **M10** | 開局系統、AI 導演、親密場景、打磨 | 核心框架 + 題材模組 | 階段 11–12 |

M1、M2 做完，核心框架就定型；之後的里程碑只在 `modules/common` 與 `worlds/lustincity` 增加東西，核心只因為「新掛點」而擴充（由 lic-architect 負責，並檢查新掛點換世界觀也用得上）。

---

## M0 工作流與架構切分（已完成）

- `.claude/`：lic- 子代理（模型分派）、lic-workflow skill、測試 skill、寫入守門。
- `engine/src/kernel`：GameModule、Kernel（指令匯流排、來源檢查、驗證與夾值、玩家確認的擱置、事件 reducer、重播、tick、prompt 片段、萃取提示與萃取指令、狀態欄、查詢）。
- `engine/src/modules/core`：時間、空間、人物、事實（原本寫死在 pipeline 與 applyEvent 的邏輯改成模組）。
- `engine/src/worlds/lustincity`：WorldDefinition，內建世界包移到這裡。
- 測試：`tests/kernel.test.ts`、`tests/layers.test.ts`、`tests/smoke/main.test.ts`。
- ui：新遊戲、世界書、提示詞改為獨立畫面＋頂部頁籤；狀態欄會畫出模組的 status 群組。

## M1 核心框架補完（2026-12-16 完成）

| 工單 | 內容 | 設計書 | 交給 |
|---|---|---|---|
| M1-swipe | 每一輪保存開始前的快照；重生成正文（不重擲骰）與「重新判定」；分支 id | 01 §3.5、§5 | architect → ui |
| M1-changes | 本輪狀態變化面板：事件摘要（`GameEvent.summary`）、被拒絕的指令灰色顯示、撤銷 | 01 §3.4、§4.4 | architect → ui |
| M1-confirm | 玩家確認：`pending` 存進狀態、介面的確認卡、確認後以 `confirmed` 執行、拒絕產生 `declined` 事件 | 01 §3.6 | architect → ui |
| M1-calendar | `core.calendar`：星期與日期、行事曆項目（`add_calendar_entry`）、到時提醒 | 01、06 | architect（核心模組） |
| M1-rng | 存檔種子 + 事件序號的亂數；重播一致 | 01 §3.5 | architect |
| M1-scene | 場景模式登錄：模組註冊模式的 prompt 片段與流程；判定摘要帶模式 | 01 §7 | architect |
| M1-actions | 地點動作：模組註冊按鈕（條件、灰掉的理由），介面按下送 L1 指令（不經意圖解析） | 01 §3.2、§6 | architect → ui |
| M1-subscribe | 事件訂閱掛點 | 01 §6 | architect |
| M1-entities | L3 實體建立：新地點、新角色的 schema 與驗證；`create_location` | 01 §3.3、03 | architect |

驗證（附錄 C 階段 1–2）：用測試模組時，**介面按鈕和正文都能扣精力**；Swipe 後狀態恢復；AI 無法改寫判定結果；簽約類指令沒有玩家開口不會執行。

## M2 記憶（2026-12-17 完成：三次真 AI 白箱，見 `dev/reports/M2-whitebox.md` §8；ADR 0022–0034）

決定與取捨：`dev/adr/0010-記憶的儲存與向量檢索.md`（使用者 2026-12-16：先不做向量；系統自動檢索為主，意圖解析提出回想線索；工具呼叫之後再說）。記憶的內容都經由事件寫進狀態，分支、Swipe、重播、存讀檔自動一致；檢索是純函式，不用向量。

| 工單 | 內容 | 設計書 | 交給 | 前置 |
|---|---|---|---|---|
| M2-retrieval | 記憶段與記憶掛點（`GameModule.memory`）；混合打分（關鍵詞 IDF、重要度、新近度、人物與地點）；裝填去重（`covers` / `coveredBy`）；紀要重要度；意圖解析的回想線索（`recall`，舊提示詞組退化）；檢索紀錄（`ComposedPrompt.recall`） | 02 §2.2、§3；01 §4、§10 | architect | M1-entities |
| M2-recall-ui | 「檢視」顯示每一輪送了哪些記憶、分數、各項分數、入選理由與沒送出的原因 | 02 §3 | ui | M2-retrieval |
| M2-knowledge | 世界書知識條目切成片段，觸發時只送相關的片段；`audience: narrator`（主角不知道）；換世界觀也能用 | 02 §2.5；附錄 B | architect | M2-retrieval |
| M2-knowledge-data | 魔都迷途世界書：st28 標 narrator；檢查每條的切法與觸發 | 02 §2.5；附錄 B | data | M2-knowledge |
| M2-chapter | 新 AI 任務 `summarization`；`core.memory` 章節摘要（15 輪或一個遊戲週）；一輪最後的「整理記憶」階段；最近 3 章釘選；章節涵蓋的紀要去重 | 02 §2.3、§6；01 §9 | architect | M2-retrieval |
| M2-chapter-ui | 設定的「章節摘要」路由、提示詞與世界書畫面認得新任務、回合紀要的「章節」頁籤、檢視的章節摘要 prompt、e2e 劇本 | 02 §2.3 | ui | M2-chapter（**一起提交**：M2-chapter 會讓 ui build 失敗） |
| M2-entity | 人物事實（重要度、取代、撤銷、合併）取代 `notes`；人物檔案（重要度最高 8 條）；舊存檔轉換 | 02 §2.4 | architect | M1-entities、M2-retrieval、M2-chapter |
| M2-entity-ui | 人物對話框改顯示人物事實；形象圖的性格描述 | 02 §2.4 | ui | M2-entity（**一起提交**：M2-entity 會讓 ui build 失敗） |
| M2-save-store-ui | 存檔從 localStorage 搬到 IndexedDB、舊存檔自動搬家 | 01 §11 | ui | **等使用者同意**（ADR 0010 待決 1） |
| M2-whitebox | 真 AI 長局白箱（53 輪，`LIC_E2E_LONG=1` 才跑）：重遇阿Ken能不能提起借錢與漁村；錯誤分類報告 | 02 | tester-whitebox | 以上全部 |

順序：M1-entities → M2-retrieval →（M2-recall-ui、M2-knowledge、M2-chapter 可以並行）→ M2-knowledge-data、M2-chapter-ui（和 M2-chapter 一起提交）→ M2-entity + M2-entity-ui（一起提交）→ M2-longplay 驗收 → M2-whitebox。M2-save-store-ui 等使用者同意後隨時可做（在 M2-chapter-ui、M2-entity-ui 之後，免得同時改 `stores/game.ts`）。

驗收測試（`engine/tests/pending/`，工單完成後由總指揮搬到 `engine/tests/`）：

| 測試 | 工單 |
|---|---|
| `M2-retrieval.test.ts` | M2-retrieval |
| `M2-knowledge.test.ts` | M2-knowledge |
| `M2-knowledge-data.test.ts` | M2-knowledge-data |
| `M2-chapter.test.ts` | M2-chapter |
| `M2-entity.test.ts` | M2-entity |
| `M2-longplay.test.ts` | M2 總驗收（全部 engine 工單完成後） |

ui 工單的 UI 驗收步驟寫成 `ui/tests/e2e/{recall,chapter,people,saves}.spec.ts`（各工單自己寫）；白箱是 `ui/tests/e2e/memory.spec.ts`（`M2-whitebox` 工單裡已附全文）。

驗證：50 輪後重遇的 NPC 能正確提起舊事——
- 假 AI（`M2-longplay.test.ts`）：第 2 輪向阿Ken借兩百元、聊到漁村，第 4–50 輪在合租房過日子（3 章以上、周以寧的筆記合併過），第 51 輪回大堂酒吧（預算收緊）：在場人物的檔案帶著借錢與漁村，第 2 輪的紀要想得起來，預算守得住；第 52 輪問「上次借的錢」，回想線索命中；重播與存讀檔一致。
- 真 AI（`M2-whitebox`）：同樣的劇情接真的 AI，看正文會不會自己提起、金額有沒有說對，錯誤分類寫進白箱報告。

## M3 生活基盤（題材模組）

| 模組 | 內容 | 設計書 |
|---|---|---|
| `body` | 精力、壓力、狀態標籤（開放清單）、經歷紀錄 | 07 §1–3 |
| `economy` | 帳務、現金與帳戶、固定支出、帳單與逾期 | 06 §1–2 |
| `inventory` + `wardrobe` | 組件式物品（定義／實例）、容器、分層穿著、外觀描述注入 prompt、套裝預設 | 05 |
| `relations` | 關係三數值（affinity / trust / leverage）+ attitude 文字 | 12 §1 |

驗證（附錄 C 階段 3）：換上「上班裝」後外觀描述自動注入 prompt；月底扣房租，餘額不足觸發逾期事件。

## M4 舞台（世界觀）

三個題材模組 `access`（門禁）、`hours`（營業時段）、`encounters`（偶遇）＋四季國際中心寫成世界包資料（使用者決定 D1，2026-12-18；工單見 `dev/work/M4-overview.md`）。居住選項延到 M5（D3）。城市節點與通勤寫成世界包資料（只算分鐘數，D9）。

地點標籤（04 §6.5）：AI 可在建立／萃取地點時標標籤（只影響敘事與顯示）；會建立資料的功能由玩家按鈕開，開功能時自動補對應標籤（對應表放世界包）。

驗證（附錄 C 階段 4）：點擊 23F → 1F 可跳過移動並觸發偶遇；同一層白天與夜晚開放的單位不同；沒有門禁卡到不了 41F。

## M5 第一個完整玩法

`organization`、`occupation`、`contract`、`housing`（題材模組，ADR 0042；`housing` 是 M4 移來的居住選項，決定 D1）＋工作室原型、兩間同原型的工作室、合約範本、2307 與老小區的租約（世界資料）。職位清單與 `change_position`（要確認）、批次上班與中斷交棒、隱藏條款、看房與租約（押一付三、住戶卡、睡眠品質、最後一個住處不能自己退租）、員工的營業時段例外。工單見 `dev/work/M5-overview.md`。

驗證（附錄 C 階段 6）：同一原型的兩間工作室表現不同；從助理經頂班轉為主播並換約；隱藏條款在數十天後發作；拒絕升級有後果但不被強迫。

## M6–M10

依附錄 C 階段 7–12，到時由 lic-architect 拆成工單；每個里程碑開工前先更新這份計畫。

| 里程碑 | 題材模組 | 世界觀 |
|---|---|---|
| M6（已完成 2026-12-22） | `phone`、`shop`（地點標籤 AI 可標；商品清單只由玩家按鈕生成，上下層不互擋，05 §6.1.1） | 店家與商品資料 |
| M7 | 玩家直接改資料（事實、人物筆記、關係、人物增刪改；重生成不退回）、籌碼改文字。`social` 不做（使用者決定 2026-12-22） | 兩個大樓人物 |
| M8 | `treatment`、`courses`；十四部位在核心的主角資料（`dev/work/M8-overview.md`） | B3 前廳與會員區、校園與選修資料 |
| M9 | `platform`、`livestream`、`skills`（AI 依正文生成的文字資料，不和介面互動；固定的是表列的加成清單，AI 生成技能時依合適程度填加成，給直播、服務等系統連動） | `lustincity.venue_heat`、夜蝶等平台資料（黑話系統取消，使用者決定 2026-12-21） |
| M10 | `intimacy`、`core.director`、開局系統 | 六個預設開局、結局軸線（待定 Q03） |

## 每個里程碑的收尾

照 lic-workflow 第 3 節：全套測試 → 冒煙 → 審查 → 修正批 → 白箱、邊界、探針 → 更新 `dev/status.md` 並向使用者回報。
