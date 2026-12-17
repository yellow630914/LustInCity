# M2-cache-ui

- 交給：lic-ui
- 目標：OpenAI 相容路徑（OpenRouter 上的 Claude、Gemini，百煉的千問）也送 user 的快取斷點；檢視畫面看得到窗的狀態（選做）。
- 設計書出處：01 §10.2；ADR 0034（`dev/adr/0034-提示快取的章節窗與重排.md`）決定 2、4；`dev/architecture.md` §23
- 層：介面
- 前置：ADR 0034 的引擎改動已提交（`@engine/ai/openai` 有 `openAIUserContent`，`@engine/ai/cache` 有 `USER_CACHE_MARKS_MAX`）。
- 可以改的路徑：
  - `ui/src/services/ai/providers.ts`（`openAIMessages`）、`ui/src/services/ai/providerInfo.ts`（只加判斷 Gemini 的小函式，不改 `cacheMarkFor` 的回傳）
  - `ui/tests/e2e/openai-cache.pending.ts` → 改名成 `ui/tests/e2e/openai-cache.spec.ts`（內容不改；看不懂的失敗寫進回報）
  - 選做：檢視畫面（`ui/src/components/**` 裡顯示 `pack` 的地方）
- 可以用的介面：
  - `openAIUserContent(req: { user; userBlocks? }, mark: { ttl?: '1h' } | null, maxMarks = USER_CACHE_MARKS_MAX): string | OpenAITextPart[]`（`engine/src/ai/openai.ts`）
  - `cacheMarkFor(provider, config)`（`ui/src/services/ai/providerInfo.ts`，已有）
  - `PackResult.window?: { cap; dropped }`（`engine/src/prompts/packer.ts`；正文的 `prompts.narration.pack.window`）
- 不可以做的事：
  - 不改 `engine/`、不 commit。
  - 不改 Anthropic 那條路（`streamAnthropic` 已經用 `anthropicUserContent`，ADR 0034 起自動送最多兩個 user 斷點）。
  - 不做 1 小時 TTL 的新選項（已有的 `on_1h` 照舊）。

## 要做的事

1. `openAIMessages`：user 的 content 改成 `openAIUserContent(prompt, mark, maxMarks)`。
   - `mark` 就是現在算好的 `cacheMarkFor(provider, config)`（`null` 時函式自己回傳字串，行為和現在一樣）。
   - `maxMarks`：模型名稱有 `gemini` 時 1（OpenRouter 上的 Gemini 只認最後一個斷點，ElondiaRPG `docs/PROMPTS.md` §2），其他（Claude、千問）用預設值。
   - system 的標記照舊。型別：SDK 的型別沒有 `cache_control`，照現在的寫法整個訊息陣列轉型。
2. 改名 `openai-cache.pending.ts` → `openai-cache.spec.ts`，跑過。
3. （選做）檢視畫面的敘事正文分頁：有 `pack.window` 時多一行「最近正文：第 a–b 輪（讓出 n 段）」；`pack.recent` 的輪次可以從 `id`（`nar:<versionId>`）對回正文。

## 驗收測試

- `cd ui && npm run build` 通過。
- `npx playwright test -c tests/e2e/playwright.config.ts --project=desktop --grep-invert @ai openai-cache.spec.ts anthropic-cache.spec.ts` 全部通過（假的 AI，不花錢；**不要跑 @ai**）。
- `npm run e2e:ui` 沒有新的失敗。

## 完成時回報

改了哪些檔、測試結果；百煉（DashScope）的千問顯式快取一個請求最多幾個斷點（查得到再寫，查不到寫「未確認」；超過時要把千問也改成 maxMarks 1）。
