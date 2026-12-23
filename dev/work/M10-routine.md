# M10-routine

> 已決定（使用者 2026-12-23：D10 照建議）。已完成；和這張工單不同的地方見 architecture §39。
>
> 追加（使用者 2026-12-23）：班和課撞在一起時讓玩家選哪一類優先（`routineClashes`、`RoutineOptions.first`）；沒選時照下面的「留先開始的」。

- 交給：lic-architect
- 目標：「照常過到…」：一天一輪安靜的回合，該上班、上課、睡覺都照算；有事就停下來。
- 設計書出處：01 章 §4（安靜的一輪）；08 章 §2；09 章 §3；`M10-overview.md` §9.1；ADR 0041 §1、0043
- 層：核心（管線）＋三個題材模組各加一個貢獻
- 前置：M9 若改到上班或直播的批次，等它合併
- 可以改的路徑：`engine/src/pipeline/routine.ts`（新）、`engine/src/index.ts`、`modules/common/{occupation,courses,body}` 各一處貢獻、`engine/tests/M10-routine.test.ts`、`dev/architecture.md`
- 不可以做的事：不動 kernel；不叫正文與萃取（停下來的那一輪除外）；不新增 AI 呼叫；不 commit。

## 做法

```typescript
/** 貢獻點 routine：這一天主角照常會做的事 */
interface RoutineStep { start: GameTime; end: GameTime; label: string; commands: CommandInput[] }

runRoutine(s: Session, opts: { days: number; signal?: AbortSignal; onDay?: (n: number) => void }): Promise<{ days: number; stopped?: string }>
```

- `days` 1–14。每一天：收集當天的步驟（班、課、夜裡的睡眠），照開始時間排，撞在一起時留先開始的；中間用 `wait` 補；合成**一次** `runTurn(s, '', { commands, intent: false, quiet: true })`。
- 停下來的條件：那一輪不是安靜的（有鉤子、被拒絕、要確認、進了場景）、按停止、到了天數。停下來時把理由寫給人看。
- 每一天就是一般的一輪：有紀要、可以倒回、照常觸發章節摘要。
- 通勤會擲偶遇。先跑 20 個種子量平均幾天停一次；不到三天就停的話，這個模式裡的移動不擲，並寫進 ADR 0039 補記。
- 意圖解析：`wait` 的說明加一句「玩家說照常過幾天、照常上班上課到某天時，不要用 wait 一次跳過去；只等到下一件事」。按鈕由 `M10-ui` 放。

## 要測的

- 跨過發薪日、訂閱入帳、群的結算：和一天一天過相同；停下來時列得出這幾天進出的錢。
- 有工作的人過七天：收入、時數、精力、帳單和一天一天自己按相同。
- 有課又有班：不撞；學生缺課不會多記到課。
- 第三天被打斷：停在第三天，正文寫那件事，前兩天的帳都在。
- 倒回到第二天：狀態回到那時。
- 十四天的存檔增加量與時間（<30 KB、每天 <50 ms）。
