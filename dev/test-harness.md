# 測試基礎建設

## 1. 工具

| 東西 | 位置 | 用法 |
|---|---|---|
| 假的 AI 服務 | `engine/src/ai/fake.ts` | `createFakeProvider({ intent, narration, extraction })`：每個任務回傳固定文字，或依請求產生（函式）；會記錄收到的請求，也會模擬串流 |
| 測試用 Session | `engine/tests/helpers.ts` | `testSession(replies, modules?)`：載入魔都迷途的世界包、預設提示詞組、假的 AI 服務，加上要測的模組 |
| 測試模組範例 | `engine/tests/kernel.test.ts` 的 `energyModule` | 用到所有掛點的最小模組，寫新模組的測試時可以照抄 |
| 世界觀清單 | `engine/src/worlds/index.ts` 的 `WORLDS` | 冒煙測試會對每一套世界觀跑一次 |

測試不打真的 AI。需要特定的 AI 回應（壞掉的 JSON、超出上限的數值）就寫在 `createFakeProvider` 的回應裡。

## 2. 冒煙

`engine/tests/smoke/`。每一套世界觀跑主幹流程：

1. 世界觀定義載入，世界包沒有問題。
2. 開局。
3. 三輪輸入（其中一輪移動）：輪數、正文、紀要、地點、時間都對。
4. 存檔（JSON）→ 讀檔 → 再一輪。
5. 事件日誌從開局狀態重播，得到一樣的時間、地點、事實、模組狀態（INV-3）。

新的系統做完時，在冒煙裡加一步：用假的 AI 回應觸發它的一個 L1 指令與一個萃取指令，確認狀態有變、重播一致。

## 3. 探針

`engine/tests/probe/<模組>.test.ts`。用 `testSession` 建立情境，執行目標動作，把下面這些寫進 `dev/probes/<模組>-<日期>.md`：

- `TurnResult.prompts`：每個任務實際送出的 system 與 user（看模組的 prompt 片段有沒有出現在對的任務）。
- `session.state.events`：事件的順序與 payload。
- `session.kernel.status(moduleCtx(session))`：狀態欄的輸出。
- `TurnResult.rejected`、`TurnResult.pending`。

最後列出和設計書不一致的地方（附章節）。

## 4. 白箱

`npx vitest run --coverage <相關測試>`。重點：沒覆蓋的分支、驗證的每一種結果（reject / clamp / ask_player）、tick 的邊界（剛好整點、跨日）、模組狀態不存在時（舊存檔）的退路、`ctx.query` 在相依模組沒載入時的退化。

## 5. 邊界

- 數值：設計書寫的下限、上限、夾值；下限−1、上限+1、零、空、極大。
- 時間：跨整點、跨日、一次等待的上限（720 分鐘）。
- 對抗性的 AI 回應：壞掉的 JSON、少欄位、型別錯、不存在的 id、超出上限、未滿 18 歲的新角色、自行快轉時間、萃取送 L1 指令、意圖送不存在的指令、空白正文、拒絕（stop reason `refusal`）。
- 性質測試：隨機的指令序列下，INV-2、3、4、6、7 永遠成立。
