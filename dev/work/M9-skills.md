# M9-skills

> 已決定（使用者 2026-12-23）。提示詞以試寫後的定稿為準。

- 交給：lic-feature
- 目標：題材模組 `skills`：技能是文字卡，附一到三級的加成；別的模組用一個查詢讀。
- 設計書出處：13 章 §2（以使用者 2026-12-21 的決定與 ADR 0053 為準）；`dev/work/M9-overview.md` §7
- 層：題材（`engine/src/modules/common/skills/`，新）
- 前置：驗收測試
- 可以改的路徑：`engine/src/modules/common/skills/**`、`engine/tests/`
- 不可以做的事：不 import 其他模組；不改 `modules/common/index.ts`；沒有檢定、經驗值、擲骰、`ticks`；不因為技能擋下任何行動；不 commit。
- 驗收測試：`engine/tests/pending/M9-skills.test.ts`

## 資料

```typescript
// world.modules.skills
interface SkillsData {
  /** waits：要有模組用貢獻點 skillReads 說它在讀這個代號，才列出來 */
  kinds: { id: string; name: string; hint: string; waits?: true }[]
  perLevel?: number   // 預設 0.1
}
// world.start.modules.skills
interface SkillsStart { items?: { name: string; note?: string; bonus?: Bonus[] }[] }

interface Bonus { to: string; level: 1 | 2 | 3 }
interface Skill { id: string; name: string; note?: string; bonus: Bonus[]; at: GameTime }
```

## 哪些加成會列出來

原則不變：**有程式在讀的才列**，否則 AI 會記下沒有用的加成。做法：

- 沒有標 `waits` 的一律列（直播、貼文、服務、議價、應對；M9 自己就在讀）。
- 標 `waits` 的，貢獻點 `skillReads(ctx) → string[]` 裡有它的代號才列。第一版只有 `intimacy`「性愛」：資料在 M9 先寫好，**`M10-intimacy` 加一行 `skillReads: () => ['intimacy']` 就自動打開**，這個模組與世界資料都不用再改。每級規則和其他項相同（每級 10%、同一項取最高、上限 30%）。
- 沒有列出來的：不進萃取的清單，AI 寫了就略過；面板與編輯時看不到；`skills.bonus` 照存檔裡的值回答（沒有就是 0）。

## 指令

| 指令 | 來源 | 規則 |
|---|---|---|
| `record_skill { id?, name?, note?, bonus? }` | `extraction` | `id` → 名稱相同（`nameKey`）→ 都沒有就新增（要有 `name`）。省略的欄位不動。`bonus` 有寫就整份換掉；代號不在目前列出的清單的略過，`level` 夾在 1–3，最多兩項。和現在一樣就不發事件。可撤銷 |
| `add_skill { name }`、`edit_skill { id, name?, note?, bonus? }`、`delete_skill { id }` | `ui`、`instant` | 照 `CommandHandler.instant` 的規則寫整條；`edit_skill` 的 `bonus` 是文字「直播 2、應對 1」，用名稱或代號都可以 |

## 查詢

- `skills.bonus(代號)` → 這一項最高的等級 × `perLevel`，夾在 0–0.3；沒有就是 0。
- `skills.items` → 複本。

## 提示詞

- 狀態區（正文、意圖解析、萃取）：「會的本事：」一行一項，名稱與一句話；萃取另帶 id 與「直播 1」。沒有技能時沒有這一段。
- 萃取的說明用定稿的 S1，清單由 `kinds` 組出來。世界資料沒有 `kinds` 時不送。

## 畫面

分頁 `condition` 一個面板「技能」：一項一列，名稱、一句話、標籤「直播・熟練」。編輯時有「改」「刪」，最下面「新增」。沒有技能時，只有編輯模式才看得到。

## 要測的

- 同名、`id` 不認得、只寫 `bonus`、清單外的代號、`level` 是 0／9／「2」。
- 三個技能都有 `stream`（1、3、2）→ 0.3，不是 0.6。
- 玩家改過之後重生成、切換版本都還在（INV-79 的規則）；撤銷萃取的那一筆。再記一次又記到同一項（`reextractTurn`，ADR 0060）：只有一項、是玩家改的；刪掉的不再出現（改與刪的事件帶改之前的名稱）。
- 開局資料；舊存檔；沒有 `kinds`。
- `waits`：沒有人讀時不在提示詞、AI 寫了略過、面板沒有；測試模組貢獻 `skillReads` 之後三處都有，`skills.bonus('intimacy')` 是 0.1／0.2／0.3。
- 沒有技能時，正文與意圖解析的提示詞和沒載入時一字不差。
