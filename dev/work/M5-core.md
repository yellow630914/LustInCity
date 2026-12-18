# M5-core

- 交給：lic-architect（核心框架）
- 目標：M5 的題材模組與介面要用到、框架還沒有的掛點：安靜的地點動作、穩定雜湊；讓出合約的指令與事件名稱（測試模組改名）；architecture 與不變式。
- 設計書出處：01 章 §3（批次動作、中斷交棒）、§3.6；02 章 §5；08 章 §4.4（±10 偏移）；06 章 §6.4（幾十天後發作）；`dev/adr/0041-M5新掛點（安靜的地點動作、穩定雜湊）.md`；`dev/work/M5-overview.md` §2
- 層：核心框架（kernel、pipeline、core、testing）
- 前置：M4 全部提交。
- 可以改的路徑：
  - `engine/src/kernel/types.ts`、`engine/src/kernel/kernel.ts`、`engine/src/kernel/index.ts`
  - `engine/src/core/rng.ts`
  - `engine/src/pipeline/actions.ts`
  - `engine/src/testing/fixtures.ts`
  - `engine/tests/`（把 `engine/tests/pending/M5-core.test.ts` 移到 `engine/tests/M5-core.test.ts`；既有測試裡測試模組的 `sign_contract`、`contract_signed`、`contract_declined` 改名）
  - `ui/tests/e2e/*.spec.ts`：**只改**上面三個名稱的字串（不改邏輯）
  - `dev/architecture.md`、`dev/invariants.md`、`dev/adr/0041-…md`（狀態改成採用、補實作）
- 不可以做的事：
  - 不寫題材模組（`modules/common/*`）與世界包資料；不改 `ui/src/`（新欄位都是可選的）。
  - 不加 kernel 的「同意繼承」（ADR 0042 §2）；不註冊 `work_shift` 場景模式。
  - 框架不寫死模組 id、查詢名稱、貢獻點名稱以外的世界觀名詞（`tests/layers.test.ts`）。
- 驗收測試：`engine/tests/pending/M5-core.test.ts` 全部通過；`npm test`、`npm run typecheck` 不變紅；`cd ui && npm run build` 通過。
- 完成時回報：改了哪些檔、測試結果、改名動到的既有測試與 e2e（檔名）、和這張單不一樣的地方（寫進 ADR 0041 的「實作」）。

## 要做的事

### 1. 安靜的地點動作（`kernel/types.ts`、`kernel.ts`、`pipeline/actions.ts`）

```typescript
export interface ActionDef {
  // …既有欄位
  /**
   * 按下去是安靜的一輪（INV-59、ADR 0041）：判定照走；沒有場景、被拒絕、待確認、鉤子時不呼叫正文與萃取，
   * 正文由引擎照判定摘要寫成系統紀錄。例：上班（02 章 §5：機械化批次沒有 narrativeLine）
   */
  quiet?: boolean
}
export interface ActionView {
  // …既有欄位
  /** 這個按鈕是安靜的一輪（介面的設定可以改成寫正文：runAction 的 describe） */
  quiet?: true
}
```

- `Kernel.actions` 把 `quiet: true` 抄到 `ActionView`（`false` 或省略時不寫這個欄位）。
- `runAction(s, actionId, opts: TurnCallbacks & { describe?: boolean } = {})`：`describe` 拿掉之後其餘照舊傳給 `runTurn`；`quiet: a.quiet === true && !opts.describe`。和 `runTravel` 的 `describe` 同一套（介面的設定「上班時寫正文」傳 `describe: true`）。
- 安靜的一輪的其餘規則不變（`turn.ts`：有場景、被拒絕、待確認、鉤子、沒有事實時改寫正文；重新判定沿用、重生成寫真正文）。

### 2. 穩定雜湊（`core/rng.ts`，從 `kernel/index.ts` 匯出）

```typescript
/**
 * 同一個存檔裡固定、和 key 有關的 [0, 1) 值（ADR 0041 §2）。不是擲骰：不消耗序號，唯讀階段（查詢、貢獻、prompt、initState）也能用。
 * 用途：組織文化的偏移、工資在範圍內的落點、條款幾天後發作。不得用在「這一次會不會發生」（那是擲骰）。
 */
export function stableUnit(seed: number, key: string): number
```

- 實作：字串用 FNV-1a 32 位元雜湊（照 UTF-16 code unit），和 `seed` 混合後用 `fmix32` 收尾，除以 2³²。同樣的 `(seed, key)` 永遠同樣的值；`seed` 或 `key` 不同時值不同（雜湊碰撞除外）。
- 不讀環境（INV-17）；`layers.test.ts` 不用改。

### 3. 測試模組改名（`testing/fixtures.ts`）

`energyFixture` 的指令 `sign_contract` → `test_sign_contract`，事件 `contract_signed` → `test_contract_signed`、`contract_declined` → `test_contract_declined`；`scheduleFixture` 訂閱的事件跟著改。行為、標籤、說明不變。

- 用到這三個名稱的既有測試（`grep -rln "sign_contract\|contract_signed\|contract_declined" engine/tests`）與 e2e（`ui/tests/e2e/confirm.spec.ts`、`changes.spec.ts`、`whitebox-m1.spec.ts`）只改字串。`ui/tests/e2e/.out/` 是輸出，不改。
- 改完 `engine/tests` 全部通過；e2e 由總指揮跑（`npm run e2e:ui`），失敗時回報。

### 4. 文件

- `dev/architecture.md`：
  - §3 系統的歸屬表：06 合約 → `contract`；08 → `organization`、`occupation`；04 §9 居住 → `housing`（題材，M5）；05 §3.3 設備欄 → M9。
  - §24 貢獻點表加五列（`jobs`、`shiftRisks`、`shiftTerms`、`hoursPass`、`contractInsight`；照 `dev/work/M5-overview.md` §2 的表），`staminaRecovery` 的「之後：住處品質」改成 `housing`，`placeFeatures` 的「住處（M5）」改成 `housing`。
  - 新增 §27「M5 的掛點」：安靜的地點動作、`stableUnit`、「後果的付款不是重大決定」（ADR 0042 §2 的規則：`charge` 只限系統）、模組測試用同名替身模組的慣例。
- `dev/invariants.md`：INV-67 的「穩定雜湊」部分完成時把這一條的實作位置寫上（整條等 organization、occupation 完成才移到上表）。

## 驗收（`engine/tests/pending/M5-core.test.ts`）

- `stableUnit`：在 [0, 1)；同樣的輸入同樣的值；換 key 或 seed 值不同；1000 個 key 的平均在 0.45–0.55；從 `kernel` 匯出。
- 安靜的地點動作：`ActionView.quiet`；`runAction` 不呼叫正文與萃取、正文是系統紀錄；`describe: true` 時照常寫正文；有鉤子時自動寫正文；沒有 `quiet` 的按鈕照舊。
- 測試模組：`energyFixture` 的指令有 `test_sign_contract`、沒有 `sign_contract`；事件沒有 `contract_signed`、`contract_declined`。
