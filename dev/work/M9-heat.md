# M9-heat

> 草稿，等使用者決定。

- 交給：lic-feature
- 目標：組織有風聲；在有風聲的地方上班可能有人來查；被帶走時掛狀態，不自動跳時間。
- 設計書出處：13 章 §1（以 ADR 0054 為準）；08 章 §2.7、§7；`dev/work/M9-overview.md` §5
- 層：題材（`engine/src/modules/common/organization/`）
- 前置：`M9-support`
- 可以改的路徑：`engine/src/modules/common/organization/**`、`engine/tests/`
- 可以用的介面：後續指令 `charge { amount, what, to }`、`modify_stress`、`add_status_tag { name, hours, description, blocks }`、`record_experience { key, context }`；查詢 `body.has`、`body.statuses`、`skills.bonus`（都要能沒有）
- 不可以做的事：不改職位、不解約；不推進時間；不加新模組；程式裡不寫場所的名稱；文字來自世界資料，不寫規避的方法、不引用法條；不 commit。
- 驗收測試：`engine/tests/pending/M9-heat.test.ts`

## 資料

```typescript
type Heat = 'low' | 'medium' | 'high'
interface OrgDef { /* 既有 */ heat?: Heat }
interface OrganizationData {
  /* 既有 */
  raid?: {
    levels: Record<Heat, { label: string; chance: number /* 每小時 */; weights: [number, number, number]; fine: [number, number] }>
    text: string                                             // 「有人來查場子」
    hooks: { clear: string; fine: string; held: string }     // {amount}、{days} 會換掉
    stress: [number, number, number]
    held: { days: [number, number]; tag: string; description: string; blocks: string[]; experience: string }
    calmDays: number                                         // 查過之後降到低幾天
  }
}
// 存檔：heat?: Record<組織 id, { level: Heat; until: GameTime }>
```

## 規則

1. 目前的風聲：有沒到期的改動就用它，否則用資料的。沒有 `heat` 的組織永遠沒有風聲，`set_heat` 也不收。
2. 貢獻 `shiftRisks`：有風聲而且有 `raid` 資料時，**排在組織事件之後**多一項 `raid`。沒有時擲骰順序不變。
3. 訂閱 `shift_interrupted`，`entry` 是 `raid`：依 `weights` 抽結果；後勤職位（`backstage`）一定是沒事。`skills.bonus('poise')` 是 b 時，罰款與被帶走的權重各乘 `1 − b`，差額加到沒事。
4. 沒事：鉤子、壓力。罰款：整數 `ctx.rng.int(fine)`，`charge`。被帶走：天數 `ctx.rng.int(days)`，掛標籤、記經歷。壓力都乘 `1 − b`。
5. 之後那個組織的風聲改成低，`calmDays` 天。
6. `set_heat { org?, level, days? }`：來源 `extraction`、`system`；省略 `org` 是全部有風聲的組織；`days` 預設 14、最多 90。可撤銷。
7. 按鈕「等到出來」：有 `held.tag` 的標籤時出現，送 `wait`，分鐘數是標籤剩下的時間；一般的一輪（要寫正文）。沒有載入 `body` 時不掛標籤、沒有按鈕，只有鉤子。
8. 提示詞：主角在有風聲的組織上班或人在那裡時，組織那一段多一句「這裡的風聲：中」；有查緝的那一輪、或標籤還在時，送 H1。萃取的 `set_heat` 說明只在這時候送：「正文寫到這一帶查得更緊或放鬆了，用 set_heat 記」。
9. 地圖註記與「工作」面板寫「風聲：中」。

## 要測的

- 沒有 `heat` 的組織：同一個種子上十班，和現在一字不差（INV-104）。
- 三種結果各一次：錢、壓力、標籤、經歷、風聲降到低；`charge` 錢不夠時是逾期帳單。
- 後勤職位五十次都是沒事。加成 0.3 的權重。
- 被帶走之後：時間沒有自己前進；移動、上班、上課、開播被拒絕；「等到出來」剛好到期、標籤消失、可以移動；提早拿掉標籤也可以。
- 等的期間跨過發薪、房租、課程：課程應到增加、帳單照扣、行程過期，都不丟錯。
- `set_heat`：一個、全部、到期恢復、撤銷、沒有風聲的組織不收。
