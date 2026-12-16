# M1-e2e-mode-ui

- 交給：lic-ui（先和搭 `ui/tests/e2e` 骨架的人對一下：骨架目前只接真 AI（`@ai`，設定注入 + 請求轉送），沒有劇本模式；這張只做介面那一側的開關，`ui/tests/` 由骨架那邊改）
- 目標：介面有一個 e2e 測試模式，讓 M1-confirm-ui、M1-changes-ui、M1-swipe-ui 的「UI 驗收步驟」能從瀏覽器操作驗收：
  - **劇本模式**：假的 AI 依劇本回應，結果固定，用來驗畫面與流程；
  - **真 AI + 測試模組**：AI 照設定走（骨架注入的真 AI），只多載入引擎的測試模組，讓白箱測試（`@ai`）可以叫真的 AI 去觸發確認、萃取、撤銷、重生成。
- 設計書出處：無（測試基礎建設）；`dev/test-harness.md` §6
- 層：介面
- 可以改的路徑：`ui/src/stores/game.ts`、`ui/src/services/ai/e2e.ts`（新）、`ui/src/env.d.ts`（或 `ui/env.d.ts`，宣告 `window.__LIC_E2E__`）
- 可以用的介面：
  - `createFakeProvider(replies, id)`、`inSequence(...replies)`：`engine/src/ai/fake.ts`（`@engine/ai/fake`）
  - `AiRouter`、`defaultAiConfig()`：`engine/src/ai/router.ts`（`@engine/ai/router`）
  - `FIXTURE_MODULES`：`engine/src/testing/fixtures.ts`（`@engine/testing/fixtures`）。測試模組 `test.energy`：狀態欄多一組「身體／精力」（開局 80）；L1 指令 `sign_contract`（要玩家確認，標題「簽署：測試合約」、說明「簽了就不能反悔」、後果「每天要上工」）、L2 指令 `modify_energy`（萃取可用，±30 夾值，可撤銷）、L1 指令 `rest`（萃取不能用，會被拒絕）。
- 不可以做的事：
  - 正式遊玩不能進入這個模式：只有 `window.__LIC_E2E__` 存在時才啟用（Playwright 用 `page.addInitScript` 設定），不要用網址參數或設定畫面的開關。
  - 不改 `engine/`、不動 `ui/tests/`（e2e 骨架另有人在搭）、不 commit。

## 要做的事

1. 新檔 `ui/src/services/ai/e2e.ts`：

   ```typescript
   export interface E2eScript {
     /** 劇本模式：每個任務依序回傳的文字（用完之後一直回傳最後一個）。沒有 replies 時 AI 照設定走（真 AI） */
     replies?: Partial<Record<'intent' | 'narration' | 'extraction', string[]>>
     /** 是否載入引擎的測試模組（預設 true） */
     fixtures?: boolean
     /** 劇本模式下每次呼叫 AI 的紀錄（介面寫入，測試讀） */
     calls?: { task: string; user: string }[]
   }
   declare global { interface Window { __LIC_E2E__?: E2eScript } }
   export const e2eScript = (): E2eScript | null => (typeof window !== 'undefined' ? window.__LIC_E2E__ ?? null : null)
   ```

   以及 `e2eRouter(contextBudget)`：**整個頁面只建一次**（模組層級的變數快取），回傳 `new AiRouter({ ...defaultAiConfig(), contextBudget }, [createFakeProvider({ intent, narration, extraction }, 'anthropic')])`，三個任務各用 `inSequence(...replies[task])` 包一層，每次呼叫先把 `{ task, user: req.user }` 推進 `window.__LIC_E2E__.calls`（沒有就先建空陣列）。沒給的任務：intent 回 `'{"commands":[]}'`，其他回 `'{}'`。
   - 只建一次的原因：讀檔、`refresh()` 會重建 session，劇本要接著往下走，不能從頭開始。（重新整理頁面會從頭開始，這是預期的。）

2. `ui/src/stores/game.ts` 的 `makeSession`：
   - `e2eScript()?.replies` 有值時 AI 用 `e2eRouter(CONTEXT_BUDGET)`；否則照舊用 `createUiRouter(...)`。
   - `e2eScript()` 不是 null 且 `fixtures !== false` 時，模組用 `[...WORLD_DEF.modules, ...FIXTURE_MODULES]`；否則照舊。
3. `aiReady`：劇本模式下一律為 true（不跳「還沒設定 AI 服務」）；真 AI 模式照舊看設定。

## 驗收測試

- `cd ui && npm run build` 通過。
- 沒有 `window.__LIC_E2E__` 時行為完全不變（手動開 `npm run dev` 看首頁、新遊戲照舊要求設定 AI）。

## UI 驗收步驟（Playwright）

開局一律用 `ui/tests/e2e/fixtures.ts` 的 `startGame(page)`（會取消「開局後直接寫出第一段」；劇本模式下 `aiReady` 是 true，這個選項預設會打勾，打勾的話第一輪會用掉劇本的第一個回應）。送出用 `sendTurn(page, 文字)`。

1. `page.addInitScript(() => { window.__LIC_E2E__ = { replies: { narration: ['測試正文一。', '測試正文二。'] } } })`，然後 `startGame(page)`。看到遊戲畫面；右邊狀態欄有「身體」一組，精力 80。
2. 不必設定 AI：`sendTurn(page, '看看四周')` → 正文出現「測試正文一。」。再送一輪 → 「測試正文二。」；第三輪仍是「測試正文二。」（劇本用完重複最後一個）。
3. 點工具列「快速存檔」→「離開」→ 首頁「讀取存檔」→ 在「快速存檔」那一列點「讀取」→ 再送一輪，正文是「測試正文二。」（劇本沒有重來）。
4. `await page.evaluate(() => window.__LIC_E2E__!.calls!.map((c) => c.task))` 包含 `intent`、`narration`、`extraction`。
5. 不設定 `__LIC_E2E__` 重開頁面（新的 test）：新遊戲畫面的「開局後直接寫出第一段」是灰的；開局後送出時跳出「還沒設定 AI 服務」，狀態欄沒有「身體」。
6. 真 AI + 測試模組（標 `@ai`，用骨架注入的真 AI 設定）：`addInitScript(() => { window.__LIC_E2E__ = { fixtures: true } })` → `startGame(page)` → 狀態欄有「身體」；`sendTurn(page, '看看四周')` 有正文（走真 AI）。

## 完成時回報

改了哪些檔、build 結果、截圖（劇本模式的遊戲畫面）、和 e2e 骨架怎麼分工（例：`fixtures.ts` 要不要加一個 `useScript(page, replies)` 小工具，由骨架那邊決定）。
