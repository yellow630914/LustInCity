# ADR 0036：kernel 常駐指令不套用驗證規則

- 日期：2026-12-17
- 狀態：採用（已實作）
- 來源：審查報告 `dev/reviews/review-2026-12-17-M3.md` 的 M-1 (b)
- 相關：ADR 0007（萃取不做合理性審查）、0008（確認簡化）、0014（場景模式）、0031 §9（狀態標籤的 `blocks`）；01 章 §3.4、§3.6、§4.4、§7；17 章 §5.1；INV-7、INV-13、INV-27
- 測試：`engine/tests/always-commands.test.ts`

## 背景

kernel 內建三個玩家永遠要能用的指令：回答確認（`answer`）、撤銷（`undo`）、結束場景（`end_scene`）。原本的 `ALWAYS_COMMANDS` 只讓它們繞過場景模式的指令清單（`sceneBlock`），驗證時仍然套用所有模組的驗證規則（`GameModule.validators`，`appliesTo` 省略＝全部指令）。

審查 M-1 用探針重現：body 模組的 `body.blocks` 是一條「套用到全部指令」的合理性規則，AI 設定的狀態標籤把 `undo`、`answer`、`end_scene` 列進 `blocks` 後：

- AI 自己造成的變化，玩家撤銷不了（違反 INV-13）。
- 場景中結束不了（違反 INV-27），結束按鈕也跟著灰掉（試算和送出用同一個驗證）。
- 確認卡回答不了，重大決定卡住（INV-7）。

body 模組會自己修（M-1 的 (a)、(c)：只擋玩家送的指令、加標籤時濾掉內建指令與不存在的指令）。但只要 kernel 讓模組的規則碰得到這三個指令，下一個模組寫一條「套用到全部指令」的規則就會再犯一次。本 ADR 決定 kernel 這一側怎麼擋。

## 選項

| 選項 | 說明 | 缺點 |
|---|---|---|
| A. 常駐指令只略過合理性規則 | 改動最小；M-1 的那一條（`plausibility: true`）就擋不到 | 不變式要靠每個模組把規則的種類標對。結構規則照樣能擋；結構規則回傳 `ask_player` 時，系統送的 `end_scene`（引擎中斷場景）會變成「要等玩家開口」而被拒絕，介面送的撤銷也會被當成重大決定 |
| B. **常駐指令不套用任何模組的驗證規則（結構、合理性、`ask_player` 都不套用）；指令自己的檢查照做** | 不變式由 kernel 一處保證，和模組怎麼寫規則無關 | 模組不能用驗證規則限制這三個指令（見「後果」：本來就不該用這個方式限制） |
| C. 略過 `appliesTo` 省略的規則，套用明確指名常駐指令的規則 | 留一個出口給「真的要擋撤銷」的模組 | INV-13、INV-27 寫的是「一律可用」，留出口等於讓模組可以違反不變式 |
| D. kernel 不改，只靠各模組自己過濾 | 不動核心 | 就是 M-1 的成因：每個新模組都要記得 |

## 決定

**B。**

- `ALWAYS_COMMANDS: ReadonlySet<string>`（`answer`、`undo`、`end_scene`）從 `engine/src/kernel/kernel.ts` 匯出，`engine/src/kernel/index.ts` 轉出，模組從 kernel 的公開入口 import。名稱沿用原本的 `ALWAYS_COMMANDS`。
- `Kernel.rulesFor(type)`：常駐指令回傳空清單。`check()` 由送出（`runOne`）與試算（`dryRun`：地點動作、面板按鈕）共用，所以按鈕灰掉的理由和送出時一致（INV-26、INV-44），結束按鈕不會被模組的規則灰掉。
- 常駐指令照做的檢查（都是 kernel 自己的規則，不是模組的）：
  - 來源（`sources`）：撤銷只開放給介面；回答確認只開放給介面與意圖解析；結束場景不開放給萃取（INV-6）。
  - 指令自己的 `validate`：撤銷的 `undoBlocker`（最新一輪、AI 提出、有反向事件、沒撤銷過，加上事件定義的 `canUndo`）；回答確認的「請求還在、回答只能是確認或拒絕」。
  - 只在模式中可用（`end_scene` 的 `scenes: true`）、場景模式能不能結束（`sceneBlocked`：萃取不能結束）。
- 回答「確認」之後執行的那個指令照樣走完整的驗證（`runOne` → `check`，含模組的全部規則）：確認時重新驗證（ADR 0008）不變。被擋時確認卡照樣結束（`confirmed`），那個行動記成被拒絕的一行。
- 驗證規則的 `appliesTo` 列了常駐指令：建立 kernel 時 `KernelError`（「驗證規則「id」（模組）不能用在 kernel 內建的指令：undo」）。那條規則不會生效，悄悄忽略會讓寫規則的人以為擋住了。`appliesTo` 省略的規則照常登記，只是不套用到常駐指令。

結構規則也不套用的理由：

1. 模組的結構規則保護的是模組自己的資料（格式、值域、年齡、資料一致）。三個常駐指令的參數由 kernel 定義、由 kernel 自己的 `validate` 檢查，不寫入任何模組的資料；「套用到全部指令」的結構規則碰到它們，都是意外。
2. 撤銷產生的反向事件由事件擁有者的 `undo` 發出，本來就不經過指令的驗證；回答確認執行的指令照樣套用全部規則。所以略過結構規則不會讓不合格的資料進到狀態（年齡等硬性檢查不受影響）。
3. 只略過合理性規則（選項 A）時，`ask_player` 仍然能把撤銷、結束場景變成重大決定，系統的中斷場景會被拒絕。

## 後果

- 任何模組都擋不住符合條件的撤銷、確認卡的回答與結束場景；body 的 (a)、(c) 修好之前，M-1 對這三個指令的影響已經解除。`body.blocks` 擋住系統、tick、後續指令的問題仍要由 body 模組自己修（審查 M-1 (a)）。
- 模組想限制撤銷，改用事件定義的 `undo`（不提供就不能撤銷）與 `canUndo`；想在場景結束時做事，訂閱 `scene_ended`。場景模式不能被模組阻止結束（17 章 §5.1：主角的叫停一律被尊重）。
- 模組可以用 `ALWAYS_COMMANDS` 過濾自己的清單（例：狀態標籤的 `blocks` 不收這三個）。它是唯讀型別；不要在執行時改它。
- 之後再加 kernel 內建、永遠要能用的指令時，加進 `ALWAYS_COMMANDS`，並更新本 ADR 與 INV-13、INV-27。
- 不變式：INV-7、INV-13、INV-27 的敘述補上這一條（`dev/invariants.md`）。

## 實作

- `engine/src/kernel/kernel.ts`：`ALWAYS_COMMANDS` 改為匯出並加註；建構子檢查驗證規則的 `appliesTo`；`rulesFor` 對常駐指令回傳空清單；檔頭與 `check` 的註解。
- `engine/src/kernel/index.ts`：轉出 `ALWAYS_COMMANDS`。
- `engine/src/kernel/types.ts`：`ValidationRule` 與 `appliesTo` 的說明。
- `engine/tests/always-commands.test.ts`：測試模組登記「擋住所有指令」的規則，合理性規則、結構規則、`ask_player` 規則各測一次：AI 提出的變化照樣能撤銷、撤銷不變成重大決定；場景中介面、意圖解析與系統都能結束場景，結束按鈕不灰掉；確認卡能拒絕、能確認，確認後的指令照樣被規則擋；`appliesTo` 指名常駐指令時 `KernelError`。
