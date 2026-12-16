# 進度

> 總指揮每次開工先讀這份、`dev/plan.md` 與 `dev/project.md`。

## 目前：M1 完成（2026-12-16），下一步 M2

### M1 裁決批（2026-12-16）

- 使用者裁決：正文篇幅回到 1500–2000；主角稱呼不與別人重疊（BND-9）；年齡上限、每輪等待合計、8 位數 day 都不加限制；在場以時段判定（WB-3，ADR 0020）；萃取暫不拆。
- 使用者原則（ADR 0019）：意圖解析與萃取的限制寫在提示詞，不寫在程式；程式只做結構檢查。事實過多改用提示詞處理。
- engine 463 過、typecheck 過、ui build 過、e2e:ui 68 過 2 略過、紅 0。設計書 00–04 已更新。
- 待使用者裁決：程式裡現存的故事性限制（WAIT_MAX 720、新地點路程 1–240、行程長度、精力 ±30 範本、每輪 +5 分、稱呼數）是否移到提示詞；文字截斷是否放寬；01 §3.4 合理性表三項與原則衝突。

## 先前：M1 收尾

### M1 收尾（2026-12-16）

- 工單全部完成（含 names-ages-ui、actions-ui、scene-ui）。
- 冒煙過；審查（dev/reviews/2026-12-16-M1.md）可合併，M-1、L-1～6 已修（ADR 0016、0017）。
- 探針（…-M1-probe.md）、邊界（…-M1-boundary.md、dev/bugs/BND-1～9）、白箱真 AI 27 輪（…-M1-whitebox.md、dev/bugs/WB-1～3）。
- 修正批：BND-1～8、P-1/2/6/7/8/10/11/12/14、WB-1、WB-2、N3 路人成年、世界書 st12/st26 覆寫（ADR 0018）。engine 444 過、typecheck 過、ui build 過、e2e:ui 68 過 2 略過（WB-3 為預期失敗）。
- 萃取錯誤統計（白箱 26 次）：人物 0、時間 3、在場 2、地點別名 1 → 暫不拆萃取。
- 等使用者裁決：P-4 正文篇幅、BND-9 主角稱呼、年齡上限、每輪等待上限、萃取條數上限、8 位數 day、WB-3 在場規則、萃取拆分。
- 未排：P-5、P-9（併 M2-retrieval）、P-10 記憶相關、P-13、P-15。


### M1 第一批（2026-12-16）

- 使用者確認 `dev/architecture.md` §3 的系統歸屬表（定稿）。
- lic-architect 完成 M1-confirm、M1-changes、M1-swipe 的核心：
  - 玩家確認：`state.pending`、`answerCommand`。
  - 本輪變化與撤銷：`TurnResult.changes`、`undoChange`。
  - 分支快照：`regenerateTurn`、`rejudgeTurn`、`switchVersion`、`saveGame` 帶分支樹。
  - ADR 0002–0004，INV-12～15。
  - engine 70 個測試全過，typecheck 過。紅 0。
- ui 工單：`dev/work/M1-e2e-mode-ui.md`（前置）→ `M1-confirm-ui` → `M1-changes-ui` → `M1-swipe-ui`，依序交給 lic-ui。
- 白箱改為「Playwright 從 UI 操作＋真 AI」（`ui/tests/e2e`，`npm run e2e:ui` / `e2e:ai`）。
  - e2e:ui 6 個過，e2e:ai 2 個過（正文 Sonnet、意圖與萃取 Haiku）。
  - 小問題：手機版只剩圖示的按鈕，無障礙名稱是 title 的長句（例如「離開」變成「結束這局回到首頁…」）。之後的 ui 工單順手補 aria-label。

### M1 第一批的決定（使用者 2026-12-16）

1. Q11：保留「重新判定」。
2. 撤銷：只能撤銷最新一輪、由 AI 提出的變化。
3. 萃取不做合理性審查（合理性在敘事前判定）：萃取照正文記錄移動、時間與狀態變化，只做結構檢查（格式、對象存在或照正文新建、時間不倒退、數值夾在範圍內、年齡）。取消「某指令不能由 extraction 發出」的來源限制；唯一例外是主角的重大決定（玩家自主權）。01 §3.3、§3.4、§4.2 要改寫。
4. 被拒絕的 AI 嘗試：預設顯示；拒絕原因之後改成給人看的文字，判定摘要一起改。
5. 確認大幅簡化：玩家自己的輸入就是確認；確認卡只在輸入有歧義時出現，只活一輪（不按就當沒同意），拿掉「稍後」；有效期屬於合約模組（06 章），通用確認不管期限。正文仍寫了主角的重大決定時萃取不記錄，標在本輪變化。
6. 人物辨識（使用者提問）：目前新角色會自動建立，但只用名字完全比對，暱稱、稱呼不同會重複建檔。排進 M1-entities：別名、萃取回報已知角色的 id、在人物標籤裡出現的未知角色照正文建立。

### M1-rng、M1-calendar（2026-12-16）

- 亂數：種子 + 事件序號，結果寫進事件，重播一致；重新判定自然換結果（ADR 0005，INV-16、17）。
- 曆法放世界包，行事曆核心模組 `core.calendar`（ADR 0006，INV-18、19）。
- engine 105 過、typecheck 過，ui build 過，e2e:ui 22 過。紅 0（pending 的 M1-calendar-data 2 個紅是預期，等 lic-data）。
- 使用者決定（2026-12-16）：開局日期 2025-09-01（週一）；行程只留標題、時間、提醒、地點；缺席後果由排行程的模組判；重試只在指令不同時才換骰；提醒預設提前 30 分鐘。

### 萃取放寬與確認簡化（2026-12-16）

- ADR 0007：萃取只做結構檢查。新增 `arrive`、`advance_time` 同步指令，正文去了沒有的地點就新建；萃取分成時空、角色、事件三段，`extractionSplit` 打開時並行送出。
- ADR 0008：玩家說得明確就直接執行；有歧義才出確認卡，只活一輪；萃取寫的重大決定不生效，標在變化面板。
- 01 章 §3.3、§3.4、§3.6、§4.2、§4.4 已改寫。
- engine 140 過、typecheck 過，ui build 過。
- M1-confirm-simplify-ui 完成：拿掉「稍後」與「待確認 N」，變化面板顯示新的句子，「重大決定未記錄」旁有重生成，地點名稱改用 `locationName`。ui build 過，e2e:ui 35 過、1 略過。紅 0。
- 待使用者決定：萃取的時間推進不能撤銷，要不要做「只重新萃取」；玩家直接下的重大決定，只在模組提供反向事件時能撤銷，否則靠重新判定。

- M2（使用者 2026-12-16）：先不做向量化；檢索用關鍵詞、新近度、在場人物、地點的混合打分。檢索以系統自動挑選為主；意圖解析順便提出「回想線索」（recall）當查詢；AI 的工具呼叫為選用、預設關，M2 不做。架構師正在把 M2 細化成工單，並評估儲存方式（ADR 0010）。

### M1-entities 的決定（使用者 2026-12-16）

1. 人物可以同名，但盡量避免：prompt 規則請 AI 不取已知人物的名字；萃取仍建出同名者時，變化面板出提醒，但不擋。
2. 新人物的年齡：萃取強制依描述填寫；沒填或低於 18 時自動填 18 並建立，不再出「缺少年齡」的拒絕行。
3. 意圖解析新建地點（I5）預設開。
（以上排在 M1-subscribe/actions/scene 之後，由同一位架構師做。）

### M2 的決定（使用者 2026-12-16）

1. 存檔搬到 IndexedDB（M2-save-store-ui），M2 一起做。
2. 設定裡新增「章節摘要」的 AI 路由（`summarization`）。
3. 設計書照 ADR 0010 改：00、02、附錄 C 已改（2026-12-16）；01 章等 M1 最後三項的架構師改完 01 再改，屆時一併：核對 03 章 NpcState 的 facts／notes、02 章引用的 01 章節號、術語表補 `summarization` 與記憶掛點（MemoryHook）。

### M1-subscribe、actions、scene ＋ 同名與年齡（2026-12-16）

- ADR 0012 事件訂閱與後續指令（深度上限 4）、0013 地點動作（按鈕，不經意圖解析）、0014 場景模式（一次一個，玩家隨時能結束）、0015 新人物的名字與年齡（同名提醒、年齡自動 18）。
- 設計書 01 §4.2、04 §6.4、16 §1.2、01 §3.4 已修。
- engine 216 過、typecheck 過，ui build 過。
- 紅（預期）：ui 的 entities.spec D（「缺少年齡」那一行不再出現），等 M1-names-ages-ui。
- 介面工單：M1-actions-ui → M1-scene-ui，M1-names-ages-ui。

### 下一步

- lic-ui 依序做四張 ui 工單。
- 備案（使用者 2026-12-16）：萃取若常出錯，可拆成多個請求（時空、角色、事件與狀態……各一個），可以並行送出。萃取放寬與 M1-entities 設計時，讓萃取的介面能分段（各段各自的提示與解析），之後要拆不必改動流程。白箱報告要記下萃取的錯誤類型與次數，作為要不要拆的依據。
- 架構師做完 M1-calendar、M1-rng 後，接著做「萃取放寬＋確認簡化」（決定 3、5），再做 M1-entities（含決定 6）；介面的部分交給 lic-ui。

### M0（2026-12-16）

- 工作流：`.claude/agents/lic-*.md`（10 個子代理）、`.claude/skills/lic-workflow`（模型與子代理的分派）、`lic-smoke`、`lic-probe`、`lic-whitebox`、`lic-boundary`、`lic-review`；寫入守門 `.claude/lic/hooks/guard.mjs`。
- 架構：kernel 模組系統、核心模組（時間、空間、人物、事實）、WorldDefinition、分層檢查、冒煙測試。見 `dev/architecture.md`、`dev/adr/0001`。
- ui：新遊戲、世界書、提示詞改為獨立畫面＋頂部頁籤；狀態欄畫出模組的 status 群組。
- 測試：engine 45 個全過、typecheck 過；ui build 過。紅 0。
- 備註：M0 是在建立子代理的同一個 session 做的（新的代理定義要下一個 session 才載入），核心框架由主 session 直接寫，ui 頁籤派給 general-purpose（sonnet）。從 M1 起照 lic-workflow 派工。

### M1 第一批（建議）

1. lic-architect：M1-confirm、M1-changes、M1-swipe 的介面與工單（三張都碰 `TurnResult` 與 ui 的 game store，依序做）。
2. lic-architect：M1-calendar、M1-rng（核心模組與 kernel，可與上一項分開派）。
3. 上面的工單出來後，ui 的部分交給 lic-ui。

## 待使用者決定（舊）

- ~~系統歸屬表~~：已確認（2026-12-16）。
- 親密場景（17 章）排在 M10；若要提早，可以在 M3 之後插入（依賴 body、relations）。
