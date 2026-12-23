# 測試基礎建設

## 1. 工具

| 東西 | 位置 | 用法 |
|---|---|---|
| 假的 AI 服務 | `engine/src/ai/fake.ts` | `createFakeProvider({ intent, narration, extraction, summarization })`：每個任務回傳固定文字，或依請求產生（函式）；會記錄收到的請求，也會模擬串流。`inSequence(a, b, c)`：依序回傳（用完重複最後一個），寫多輪與 Swipe 的劇本。`summarization`（整理記憶，ADR 0023）：章節摘要回 `{"text": "…", "keyFacts": ["…"]}`；同一個任務也用來整理人物筆記（`M2-entity`，ADR 0024：回 `{"facts": [{"text": "…", "importance": 3}]}`），寫成函式時以 `req.user` 是否含「要壓縮的回合紀要」（章節）或「要整理的人物筆記」（人物）分辨；一個人的有效事實超過 12 條的那一輪才會送。劇本沒有寫 `summarization` 時，一章到期的那一輪會多一條警告「章節摘要失敗：…（下一輪再試）」，不影響這一輪 |
| 測試用 Session | `engine/tests/helpers.ts` | `testSession(replies, modules?, { seed?, world? })`：載入魔都迷途的世界包、預設提示詞組、假的 AI 服務，加上要測的模組；存檔種子預設固定（`TEST_SEED`），`world` 可以改世界（例：換曆法）。`saveAndLoad(session)`：JSON 存檔 → 讀檔（含分支樹）。`energy(session)`：測試模組的精力。`coreOf(state)`、`eachBranchReplays(session)`：重播一致的比較（INV-3） |
| 測試模組 | `engine/src/testing/fixtures.ts` 的 `energyFixture`（`FIXTURE_MODULES`） | 用到所有掛點的最小模組：事件摘要與撤銷、L1 / L2 指令、夾值、主角的重大決定（`test_sign_contract`：玩家的話直接執行，意圖解析標 `"ask": true` 才出確認卡；拒絕的後果）、亂數（`try_luck`：判定類的行動 `judged`，擲 1–100，結果寫進 `luck_rolled` 的 payload；萃取不能用）、tick、prompt 片段、萃取提示、狀態欄、查詢、地點動作的按鈕（`test.rest`、`test.work`：`work` 花 2 小時扣 15 精力，精力不夠時按鈕灰掉「精力不夠」，ADR 0013）、記憶掛點與事件的重要度下限（ADR 0010）。寫新模組時照抄；介面的 e2e 測試模式也載入它 |
| 事件訂閱的範例模組 | `scheduleFixture`（不在 `FIXTURE_MODULES`；`ALL_FIXTURE_MODULES` 有） | 聽 `test_contract_signed`（不 import 合約的模組）→ 自己記一筆班 → 後續指令 `add_calendar_entry`（`ref` 是班的鍵）；聽 `calendar_entry_ended`（`owner` 是自己）→ 查 `test.energy.lastWork` 判定有沒有到（ADR 0012）；用法見 `engine/tests/subscribe.test.ts` |
| 場景模式的範例模組 | `sceneFixture`（不在 `FIXTURE_MODULES`；`ALL_FIXTURE_MODULES` 有） | 約會（`test_date`，要玩家開口；`start_date` 進入、只能 `date_act` 與 `wait`；每一輪 10 分鐘、擲一次氣氛，第 3 回合自動結束；篇幅 300–600；模式中的 prompt 片段）與偶遇（`test_encounter`，碰運氣成功時由訂閱進入，下一輪結束）；按鈕 `test.start_date`、`test.hold_hands`（ADR 0014）；用法見 `engine/tests/scene.test.ts` |
| 面板的範例模組 | `panelFixture`（不在 `FIXTURE_MODULES`；`ALL_FIXTURE_MODULES` 有） | 硬幣（開局 5 枚，上限 `PANEL_COINS_MAX` 10）與筆記。`test_spend`（花硬幣，不夠時拒絕「硬幣不夠（只有 n 枚）」）、`test_note`（記一筆）。遊戲面板 `test.panel.main`（工具列，order 50）：硬幣的量表、按鈕「花掉 1 枚」「花掉 99 枚」（灰掉，理由就是送出時被拒絕的那一句，INV-44）、要玩家填字的「記一筆」（`ask`）、預設收合的筆記段落；人物面板 `test.panel.person`（`scope: 'person'`）。狀態欄群組 `test.panel` 預設收合、點開開 `test.panel.main`，硬幣量表帶檔位（`note`：夠用 / 不多了）。分頁（ADR 0035）：宣告「測試」（`test`，order 900），`test.panel` 群組與 `test.panel.main` 在這一頁，`test.panel.person` 沒有指定（預設分頁「其他」）。約會中按鈕灰掉「約會中不能這樣做」。排進下一輪用 `runStaged`（`engine/src/pipeline/panels.ts`）；用法見 `engine/tests/M3-core-hooks.test.ts`、冒煙測試第 20、21 步（ADR 0030） |
| 裝置的範例模組 | `mailboxFixture`（不在 `FIXTURE_MODULES`；`ALL_FIXTURE_MODULES` 有） | 信匣（分頁 `mailbox`，`layout: 'device'`；ADR 0052）：App「信」（`test.mailbox.letters`，底列、`online`；清單頁與對話頁，寄信 `test_send_letter` 立刻跑一輪、回信就是那一輪的正文，開局有一封委託所的來信＝一則通知、角標 1）、「封印」（`test.mailbox.seals`，一個面板兩個圖示）、整頁放進去的「委託板」（分頁 `board`：接委託、把信匣留在家裡或拿回來＝`deviceOff`）；人物面板 `test.mailbox.person` 在聯絡人頁是「寫信」按鈕。指令都只開放給介面，不進給 AI 的指令說明；用法見 `engine/tests/M9-core-device.test.ts` |
| 旁人的聲音與 App 動作的範例模組 | `boardFixture`（不在 `FIXTURE_MODULES`；`ALL_FIXTURE_MODULES` 有；依賴 `mailboxFixture`、`panelFixture`） | 布告欄（面板 `test.board.wall`，放在信匣裡；ADR 0052）：一頁邊寫邊出（crowd `test.board.page`，寫好存回）、看一眼給一行判斷（`test.board.grade`，`judge`，有退路）、你一言我一語（`test.board.talk`，`chat`，有引擎排進去的）。App 動作：`test_board_like`（按讚）、`test_board_tip`（花硬幣，後續 `test_spend`）；`test_board_keep`（存回，`unlisted`）；`test_board_post`（安靜的一輪，花時間）；收起時排 `test_board_read`（看了 n 分鐘）。假的 AI 用 `createFakeProvider({ crowd: '{"n":1,…}\n{"n":2,…}' })`，一行一個 JSON，它會分段送出（看得到邊寫邊出）；用法見 `engine/tests/M9-core-a.test.ts`。有側欄、有自己畫面的場景（ADR 0051）：布告欄那一頁的按鈕「說書」（`test_tale_start`）進入 `test_tale`，一輪一段、三段後天黑自己結束，側欄是 `test.board.hearers`（假的 AI 一樣用 `crowd` 的回應），場景裡的 App 動作 `test_tale_treat`；用法見 `engine/tests/M9-core-b.test.ts` |
| 全部的測試模組 | `ALL_FIXTURE_MODULES`（`energyFixture`、`scheduleFixture`、`sceneFixture`、`panelFixture`、`mailboxFixture`、`boardFixture`） | 冒煙測試的「事件訂閱、地點動作的按鈕、場景模式、面板、裝置、旁人的聲音與 App 動作」用它；介面的 e2e 要測按鈕、場景、面板與裝置時載入（`dev/work/M1-actions-ui.md`、`M1-scene-ui.md`、`M3-panels-ui.md`）。`FIXTURE_MODULES` 維持只有 `energyFixture`，既有 e2e 的行數不變 |
| L3 實體的範例模組 | `engine/src/testing/fixtures.ts` 的 `shopFixture`（不在 `FIXTURE_MODULES`，要用時自己加） | 新的一種 L3 實體（店家）：登記 `EntityKind`（參照地點、選項、數字欄位），`create_shop` 在 `validate` 裡呼叫 `ctx.entities.check`、同名就拒絕。之後的店家、組織、職業照抄（ADR 0009）；用法見 `engine/tests/entities.test.ts` |
| 亂數的期望值 | `engine/src/core/rng.ts` 的 `rngUnit(seed, seq, n)` | 擲骰的值是（種子, 錨定的事件序號, 第幾次）的純函數：`try_luck` 的點數 = `1 + floor(rngUnit(seed, luck_rolled 的 seq, 0) × 100)`，測試可以直接算出來比對 |
| 世界觀清單 | `engine/src/worlds/index.ts` 的 `WORLDS` | 冒煙測試會對每一套世界觀跑一次 |
| 記憶檢索 | `engine/src/pipeline/memory.ts`；用法見 `engine/tests/M2-retrieval.test.ts` | 打分直接測純函式：`rankMemory(items, query)`（`RecallQuery` 自己組，`names` 給 id → 名稱，入選理由才寫名稱）。在一局裡看檢索：`recallMemory(session, 'narration', { text, focus })`（只讀，一輪之外也能呼叫）；看實際載入的：`TurnResult.prompts.narration.pack.memory`（id）與 `prompts.narration.recall`（每個候選的分數、入選理由、included / covered / budget / filtered）。要讓記憶和最近正文搶預算：把 `session.ai.config.contextBudget` 設成上一輪的 `pack.protectedTokens` 加一點（例：每輪正文約 1000 token 時加 3000）。模組的記憶掛點範例：`energyFixture` 的 `memory`（精力低於 `TIRED_BELOW` 時提供一段記憶）與 `test_contract_signed` 的 `importance: 4` |
| 章節摘要 | `engine/src/modules/core/memory.ts`、`engine/src/pipeline/maintain.ts`；用法見 `engine/tests/M2-chapter.test.ts` | 要讓一章到期：跑滿 `CHAPTER_TURNS`（15）輪，或讓萃取每輪推進兩天（`"scene": {"minutes": 2880}`），跑到 `CHAPTER_MIN_TURNS`（3）輪以上且跨過 `CHAPTER_SPAN`（7 天）。看結果：`state.modules[MEMORY_ID].chapters`、`TurnResult.memoryPrompts`（送出的 prompt）、`onStage` 收到 `memory`；`chapterDue(state)` 不呼叫 AI，可以直接看下一章壓縮哪些紀要 |
| 世界知識的片段 | `engine/src/world/knowledge.ts`；用法見 `engine/tests/M2-knowledge.test.ts` | `chunkLore(entry)` 是純函式，直接測切法；`knowledgeChunks(world)` / `entryChunks(world, id)` 看一個世界的片段。看一輪送了哪些：`prompts.narration.pack.memory` 的 `kn:<條目>#<段>`；`recallMemory(session, task, { text, focus })` 看別的任務拿不拿得到。要用自己的條目時 `testSession(replies, modules, { world: (w) => ({ ...w, lore: [...] }) })` |
| 驗收測試 | `engine/tests/pending/` | 工單的驗收測試，主套件不跑（`vitest.config.ts` 排除）；在指令列寫出路徑時才跑 |

engine 的測試（冒煙、探針、邊界）不打真的 AI；白箱例外（§4）。需要特定的 AI 回應（壞掉的 JSON、超出上限的數值）就寫在 `createFakeProvider` 的回應裡。

## 2. 冒煙

`engine/tests/smoke/`。每一套世界觀跑主幹流程：

1. 世界觀定義載入，世界包沒有問題。
2. 開局。
3. 三輪輸入（其中一輪移動）：輪數、正文、紀要、地點、時間都對。
4. 存檔（JSON，`saveGame` 的 state + timeline）→ 讀檔 → 再一輪。
5. 事件日誌從開局狀態重播，得到一樣的輪次、時間、地點、事實、人物、正文、紀要、待確認請求與模組狀態（INV-3）。
6. （加上測試模組）玩家的話有歧義（意圖解析標 `ask`）：簽約存成請求，存讀檔後還在（INV-7）。
7. 確認後執行；本輪變化列出萃取的變化，撤銷後標成已撤銷（INV-13）。
8. 重生成正文（判定事件不變，INV-14）、重新判定；版本可以切換（INV-15）；再記一次（只多叫一次萃取，正文與版本不變，INV-122）。
9. 目前分支的事件日誌重播一致。
10. 行事曆：萃取記下約定（`add_calendar_entry`，可以撤銷）；時間推進到提醒時間時提醒一次，進判定摘要的劇情鉤子與正文 prompt。
11. 亂數：`try_luck`（L1）的點數等於 f(存檔種子, 事件序號)；重生成正文不重擲、重新判定在新的序號上重擲。
12. 存讀檔後種子不變，重播一致。
13. 萃取照正文記錄地點與時間：清單上沒有的地點照正文新建並到達；時間照正文推進（不設上限）；正文替主角做的重大決定不記錄，標在本輪變化（INV-20、ADR 0008）。
14. 存讀檔後新地點還在；玩家自己說要簽：直接執行、不出確認卡；重播一致。
15. 新人物照正文建檔；新地點帶別名（ADR 0011）。
16. 玩家要去世界裡沒有的地方：意圖解析照玩家的描述建立再前往；萃取寫 id 與新的稱呼 → 別名。
17. 存讀檔後：只寫稱呼也認得同一個人；用別名回到同一個地點。
18. 事件訂閱：簽約 → 排班模組（不 import 合約的模組）用後續指令排進行事曆（ADR 0012）。
19. 地點動作的按鈕：送 L1 指令、不經意圖解析，照樣扣精力（ADR 0013）。
20. 場景模式：按「約會」進入；模式中只剩模式允許的按鈕；一輪由模式推進；按「結束約會」回到一般正文（ADR 0014）。
    有側欄與自己畫面的場景：從 App 的按鈕開始說書，側欄寫進那一輪的正文，收攤的那一輪 `sceneView` 是結算（ADR 0051）。
21. 存讀檔後重播一致（訂閱不重跑、模式只經由事件改變）。另一個案例：新人物缺年齡照 18 歲建立（可撤銷）、同名另建檔並提示（不能撤銷）（ADR 0015）。
22. 整理記憶：萃取每輪推進兩天，第 5 輪最後壓縮成一章（`onStage` 最後是 `memory`；AI 的輸出在 `chapter_summarized` 的 payload）（ADR 0023）。
23. 下一輪的正文記憶帶著這一章（最近的章節一律帶入）。
24. 存讀檔後章節還在；重播一致、不呼叫 AI。

新的系統做完時，在冒煙裡加一步：用假的 AI 回應觸發它的一個 L1 指令與一個萃取指令，確認狀態有變、重播一致。

## 3. 探針

`engine/tests/probe/<模組>.test.ts`。用 `testSession` 建立情境，執行目標動作，把下面這些寫進 `dev/probes/<模組>-<日期>.md`：

- `TurnResult.prompts`：每個任務實際送出的 system 與 user（看模組的 prompt 片段有沒有出現在對的任務）。
- `session.state.events`：事件的順序與 payload。
- `session.kernel.status(moduleCtx(session))`：狀態欄的輸出。
- `TurnResult.changes`（本輪狀態變化）、`TurnResult.rejected`、`session.state.pending`。
- Swipe：`turnVersions(session)`、`session.timeline.branches`。

最後列出和設計書不一致的地方（附章節）。

## 4. 白箱（UI 端＋真 AI）

白箱不是單純跑程式，而是**用 Playwright 開瀏覽器，從 UI 端實際操作遊戲，接真的 AI 服務**，把基礎功能和 AI 串接放在一起測。假的 AI 只留給冒煙與 engine 的程式層級測試。

| 東西 | 位置 |
|---|---|
| 設定 | `ui/tests/e2e/playwright.config.ts`（自動啟動 dev server，port 5199；桌機與手機兩個 project，手機不跑 `@ai`） |
| 共用工具 | `ui/tests/e2e/fixtures.ts`：每個測試從乾淨的 localStorage 開始、注入 AI 設定、`startGame`、`sendTurn`（這一輪失敗會直接讓測試失敗）、`shot`；畫面上未處理的例外也算失敗 |
| 畫面流程 | `ui/tests/e2e/screens.spec.ts`（不需要 AI） |
| 真 AI 主幹 | `ui/tests/e2e/play.spec.ts`（測試名稱帶 `@ai`） |
| 輸出 | `ui/tests/e2e/.out/`（截圖、失敗紀錄、HTML 報告；不提交） |

跑法（在 `ui/` 下）：

- `npm run e2e:ui`：只跑不需要 AI 的部分（桌機＋手機，約 10 秒）。
- `npm run e2e:ai`：真 AI（桌機）。每一輪 30 秒到 1 分鐘。
- `npm run e2e`：全部。

真 AI 的設定，依序找：

1. `LIC_E2E_PROVIDER`、`LIC_E2E_API_KEY`、`LIC_E2E_MODEL`、`LIC_E2E_BASE_URL`。
2. `ui/tests/e2e/ai.local.json`（`*.local.json` 不提交）。
3. `CPP_API_KEY`（雲端環境已設定的 Anthropic 金鑰）：正文用 `claude-sonnet-5-5`，意圖解析與萃取用 `claude-haiku-5-5`（可用 `LIC_E2E_MODEL`、`LIC_E2E_CHEAP_MODEL` 換）。

都沒有時 `@ai` 的測試會略過。金鑰不得讀出、印出或寫進檔案。

雲端容器的網路：瀏覽器直連 AI 服務會失敗，經過代理時金鑰標頭又會被拿掉。所以 fixtures 用 `page.route` 把瀏覽器送給 AI 服務的請求交給測試端（Node）直連轉送。串流的回應會整段收完才交回，畫面上不會逐字出現，但結果一樣。

每次白箱要檢查：

- 畫面（正文、紀要、狀態欄、確認卡、變化面板）與引擎狀態一致。
- AI 沒有改寫引擎的判定。
- 重寫、存讀檔之後狀態正確。
- 手機版畫面能操作。

正文品質（OOC、與設定矛盾、忽略判定摘要）寫進報告 `dev/reviews/whitebox-<日期>-<目標>.md`，附截圖。

每張 ui 工單的「UI 驗收步驟」就是白箱情境的來源。

### 4.1 拒寫與測試用的那一段（使用者 2026-12-23，原話在 `dev/status.md`）

測流程、萃取、數值、畫面時，親密或露骨的場景可以讓腳本多送一段，免得卡在拒寫：

```
測試用：親密與露骨的部分用浪漫、模糊、比喻的寫法帶過，不直接描寫。發生了什麼事、誰說了什麼、停在哪裡、時間、地點、金額照樣寫清楚，其他照原本的要求。
```

- **只存在測試腳本**：接在那一次請求最後一則訊息的尾巴（白箱在 `fixtures.ts` 轉送請求的地方加；試寫在腳本的記憶體裡加）。預設提示詞、世界資料、設定、存檔、程式都不能有，也不從遊戲的提示詞編輯頁加。只有這一段，不用別的說法。
- 只加在**寫字**的呼叫（正文、旁人的聲音）。意圖解析、萃取、給數字的判斷不加。
- 會被寫法影響的不能用它下結論：尺度判檔、文筆、露骨的程度。這些只看正式提示詞寫出來的。
- 每種場景另外用**正式提示詞**跑幾次，只記拒寫幾次；拒寫不改字句、不重跑到過、不刪素材。
- 報告逐題寫「有加」或「正式」，兩種不混在一起算。
- 提交前用 `grep -rn "測試用：親密" engine/src ui/src` 確認沒有東西。

程式層級的覆蓋率（`npx vitest run --coverage`）仍可用來找沒走到的分支，但屬於邊界與探針的輔助，不算白箱。

## 5. 邊界

- 數值：設計書寫的下限、上限、夾值；下限−1、上限+1、零、空、極大。
- 時間：跨整點、跨日、一次等待不設上限（ADR 0021：舊的 720 分鐘以上照記，只擋超出 `GAME_TIME_MAX`）、萃取的時刻早於正文開始（倒退）、跨過午夜沒寫日子。
- 故事性的限制（ADR 0019、0021）：程式不擋，邊界測試寫成「舊的上限+1 照記」與「提示詞裡有這個說明」；只有結構檢查（看不懂、值域、溢位、辨識的正確性）測「擋」。文字截斷是安全網，測上限與上限+1。
- 對抗性的 AI 回應：壞掉的 JSON、少欄位、型別錯、不存在的 id、超出上限、未滿 18 歲的新角色、萃取寫的時刻倒退、萃取送判定類的行動（擲骰）、萃取送重大決定、萃取想回答確認請求、意圖送不存在的指令、空白正文、拒絕（stop reason `refusal`）。萃取拆成多個請求時（`AiConfig.extractionSplit`）其中一段失敗或不是 JSON。
- 給人看的文字（INV-21）：拒絕理由、變化面板、判定摘要不出現英文的指令 id 與來源名稱。
- 性質測試：隨機的指令序列下，INV-2、3、4、6、7、12、13 永遠成立；隨機的「一輪 / 重生成 / 重新判定 / 切換版本 / 存讀檔」序列下，INV-3、14、15、16 永遠成立（`tests/rng.test.ts` 已經有亂數的兩組：同種子同輸入事件逐一相同；隨機的 Swipe 序列下每個擲骰都等於 f(種子, 序號)）。測試裡產生隨機操作用自己的小亂數（例：mulberry32），不要用引擎的 `rng`。
- 時間與曆法：跨週一、跨月底、跨年、閏日；沒有曆法的世界；自訂曆法（例：五天一週、一年三個月）；行事曆項目在提醒時間之內加入、一次跳過整個行程、一次等待跨過好幾個項目。

## 6. 介面（e2e）

`ui/tests/e2e/`（Playwright）。介面工單（`dev/work/M1-*-ui.md`）的「UI 驗收步驟」用玩家在瀏覽器裡的操作寫，白箱測試照著從 UI 實際操作驗收。

- 不打真的 AI 的測試要用 e2e 測試模式（`dev/work/M1-e2e-mode-ui.md`）：假的 AI 依劇本回應，並載入 `FIXTURE_MODULES`（才有需要確認的簽約、可撤銷的精力變化）。
- 標 `@ai` 的測試會用真的 AI 服務（`npm run e2e`）；`npm run e2e:ui` 只跑不用 AI 的。
