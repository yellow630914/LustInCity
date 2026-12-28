// core.memory：章節摘要（02 章 §2.3、ADR 0010、0023）。
//
// - 每累積 CHAPTER_TURNS 筆回合紀要（或跨過一個遊戲週、至少 CHAPTER_MIN_TURNS 筆），一輪的最後（pipeline/maintain.ts 的
//   maintainMemory）請 AI（summarization）把它們壓縮成一章。到不到期由這裡的 chapterDue 決定（引擎決定，介面不判斷）。
// - 章節是 chapter_summarized 事件：AI 寫的摘要存在 payload，重播不呼叫 AI；章節隨分支走（重生成正文的新分支沒有舊分支的章節，
//   到期時自然重新壓縮，02 章 §6）。沒有摘要：不是「本輪狀態變化」，不能撤銷。
// - 最新一輪（state.turn）的紀要不壓縮：這一輪的變化還可以撤銷（INV-13），撤銷只改紀要，不改章節。
//   所以第 16 輪的最後才壓縮第 1–15 輪（審查 M-2、ADR 0025）。
// - 記憶掛點 chapters：最近 PINNED_CHAPTERS 章一律帶入（釘選，只受硬上限），更早的照分數。章節蓋掉 chapter:<id>；
//   被它涵蓋的紀要只在回想線索明確指到時才是候選（core.turn 的紀要掛點，02 章 §2.2.2 原則六、ADR 0025）。
// - 多長、幾條寫在提示詞（pipeline/maintain.ts 的 CHAPTER_SPEC）；這裡的 *_MAX 只是擋失控輸出的安全網（ADR 0019、0021）。

import type { ChapterSummary, GameModule, GameState, MemoryItem, TurnRecord, World } from '../../kernel'
import { formatMemoryDay, MINUTES_PER_DAY } from '../../kernel'

export const MEMORY_ID = 'core.memory'

/** 累積幾筆紀要壓縮一次（02 章 §2.3：每 15 段正文；暫定值，白箱後調整） */
export const CHAPTER_TURNS = 15
/** 跨過一個遊戲週時，至少要有幾筆紀要才壓縮（太短的不成一章） */
export const CHAPTER_MIN_TURNS = 3
/** 跨過多久的遊戲時間就壓縮（02 章 §2.3：一週） */
export const CHAPTER_SPAN = 7 * MINUTES_PER_DAY
/** 一律帶入記憶的最近幾章（02 章 §2.3） */
export const PINNED_CHAPTERS = 3
/**
 * 一章最多壓縮幾筆紀要（送給 AI 看的篇幅，不是限制 AI 的輸出）：舊存檔第一次讀進來、或摘要連續失敗累積太多時，
 * 分幾輪補做，每一輪一章（ADR 0023）
 */
export const CHAPTER_MAX_RECORDS = 3 * CHAPTER_TURNS
/** 摘要文字的安全網（字）：只擋失控的超長輸出；要寫 300–500 字寫在提示詞（ADR 0019、0021、0023） */
export const CHAPTER_TEXT_MAX = 3000
/** 每條重要事實的安全網（字）：要寫 40 字內、最多 8 條寫在提示詞；條數不設上限（ADR 0019、0023） */
export const KEY_FACT_TEXT_MAX = 200

export interface MemoryState {
  /** 依時間舊到新 */
  chapters: ChapterSummary[]
}

/** 到期時要壓縮的範圍 */
export interface ChapterDue {
  /** 新的一章的 id（ch + 這個分支上的第幾章） */
  id: string
  fromTurn: number
  toTurn: number
  /** 要壓縮的紀要（依輪次） */
  records: TurnRecord[]
  /** 上一章（給摘要的 prompt 接續用）；第一章沒有 */
  previous?: ChapterSummary
}

/** 這個分支上的章節（依時間舊到新）；狀態裡沒有時是空的 */
export function chaptersOf(state: Pick<GameState, 'modules'>): ChapterSummary[] {
  return (state.modules?.[MEMORY_ID] as MemoryState | undefined)?.chapters ?? []
}

/**
 * 到期了沒（02 章 §2.3）：到期時回傳要壓縮的紀要，否則 null。
 * - 待壓縮的紀要＝輪次大於最後一章 toTurn、而且小於目前輪次（state.turn）的（最新一輪還能撤銷，不壓縮；審查 M-2）；n＝筆數。
 * - 起點時間＝最後一章的 toTime；沒有章節時是待壓縮的第一筆紀要的時間。
 * - 到期：n ≥ CHAPTER_TURNS，或（n ≥ CHAPTER_MIN_TURNS 而且最後一筆紀要的時間 − 起點時間 ≥ CHAPTER_SPAN）。
 * - 範圍是全部待壓縮的紀要（之前失敗累積的也一起），最多 CHAPTER_MAX_RECORDS 筆（較早的先壓縮，其餘下一輪再做）。
 */
export function chapterDue(state: Pick<GameState, 'modules' | 'records' | 'turn'>): ChapterDue | null {
  const chapters = chaptersOf(state)
  const last = chapters.at(-1)
  const pending = state.records.filter((r) => (!last || r.turn > last.toTurn) && r.turn < state.turn)
  const n = pending.length
  if (n === 0) return null
  const start = last ? last.toTime : pending[0]!.time
  const span = pending[n - 1]!.time - start
  if (n < CHAPTER_TURNS && !(n >= CHAPTER_MIN_TURNS && span >= CHAPTER_SPAN)) return null
  const records = pending.slice(0, CHAPTER_MAX_RECORDS)
  return {
    id: `ch${chapters.length + 1}`,
    fromTurn: records[0]!.turn,
    toTurn: records.at(-1)!.turn,
    records,
    ...(last ? { previous: last } : {}),
  }
}

/** 這一章的日子：同一天只寫一天 */
function chapterDays(world: Pick<World, 'calendar'>, ch: Pick<ChapterSummary, 'fromTime' | 'toTime'>): string {
  const a = formatMemoryDay(world.calendar, ch.fromTime)
  const b = formatMemoryDay(world.calendar, ch.toTime)
  return a === b ? a : `${a}–${b}`
}

/**
 * 章節給 AI 看的寫法（記憶段與下一章的「上一章的摘要」共用）：
 * 〈第 a–b 輪的摘要（9/12（週五，第 12 天）–…）〉＋換行＋摘要＋每條重要事實一行「- …」
 */
export function chapterText(world: Pick<World, 'calendar'>, ch: ChapterSummary): string {
  return [`〈第 ${ch.fromTurn}–${ch.toTurn} 輪的摘要（${chapterDays(world, ch)}）〉`, ch.text, ...ch.keyFacts.map((f) => `- ${f}`)].join('\n')
}

export const memoryModule: GameModule<MemoryState> = {
  id: MEMORY_ID,
  name: '記憶整理',
  tier: 'core',
  chapter: '02 章 §2.3',
  initState: () => ({ chapters: [] }),
  events: {
    /** 章節摘要：{ chapter: ChapterSummary }。流程的紀錄（沒有摘要、不能撤銷）；AI 的輸出在 payload，重播不呼叫 AI */
    chapter_summarized(state, e) {
      const st = (state.modules[MEMORY_ID] ??= { chapters: [] }) as MemoryState
      // 複製（INV-12：payload 凍結，不直接放進狀態）
      st.chapters.push(structuredClone(e.payload.chapter as ChapterSummary))
    },
  },
  queries: {
    /** 全部章節（依時間舊到新） */
    chapters: (ctx) => [...chaptersOf(ctx.state)],
    /** 涵蓋這一輪的章節；沒有就 undefined */
    chapterOf: (ctx, turn) => chaptersOf(ctx.state).find((c) => c.fromTurn <= Number(turn) && Number(turn) <= c.toTurn),
  },
  memory: [
    {
      // 只給正文（tasks 省略）。釘選的理由由這裡寫（打分只加通用的「一律帶入」；ADR 0022）
      id: 'chapters',
      collect(ctx) {
        const all = chaptersOf(ctx.state)
        return all.map((ch, i): MemoryItem => {
          const pinned = i >= all.length - PINNED_CHAPTERS
          return {
            id: `ch:${ch.id}`,
            kind: 'chapter',
            text: chapterText(ctx.world, ch),
            importance: 3,
            time: ch.toTime,
            entities: [...ch.characters],
            covers: [`chapter:${ch.id}`],
            ...(pinned ? { pinned: true } : {}),
            reasons: [pinned ? '最近的章節' : '較早的章節'],
          }
        })
      },
    },
  ],
}
