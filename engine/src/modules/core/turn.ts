// core.turn：一輪的紀錄（01 章 §4、§5.3；02 章 §2.2.1）。輪次、正文、回合紀要都經由事件寫入，
// LLM 的輸出（意圖解析、正文、萃取）以事件 payload 保存：重播直接讀取，不重新呼叫 LLM；
// 重生成正文與重新判定（01 章 §5）也從這些事件找到一輪的起點、判定摘要與輸入。
//
// 這些事件都沒有 summary：它們是流程的紀錄，不是「本輪狀態變化」。

import type { GameModule, MemoryItem, ModuleContext, NarrativeEntry, NarrativeSide, TurnRecord } from '../../kernel'
import { foldText, hasWord } from '../../kernel'

/** 比對用：全形、大小寫、簡繁摺疊，去掉空白、標點與符號 */
const bare = (t: unknown) => (typeof t === 'string' ? foldText(t).replace(/[\s\p{P}\p{S}\p{Cf}]/gu, '') : '')

/** 這麼短的話要等於整句輸入才算說過 */
const SHORT_WORDS = 2

/**
 * 玩家這一輪說過這句話嗎（ADR 0048 §4）：萃取記「主角答應了」時附上玩家的原話，用它核對。
 * 只比文字（去掉空白與標點後有沒有出現在這一輪的輸入裡），不判斷意思；空的話、這一輪沒有輸入都是沒有。
 * 一兩個字的（「好」「可以」）太容易碰巧出現在別的話裡（「這個好貴，我再想想」），要等於整句輸入
 */
export function saidThisTurn(ctx: ModuleContext, words: unknown): boolean {
  const w = bare(words)
  if (!w) return false
  const { events, turn } = ctx.state
  for (let i = events.length - 1; i >= 0 && events[i]!.turn >= turn; i--) if (events[i]!.type === 'turn_started') {
      const input = bare(events[i]!.payload.input)
      return [...w].length > SHORT_WORDS ? input.includes(w) : input === w
    }
  return false
}

/**
 * 這一輪提到這些字詞的任何一個嗎（ADR 0052）：玩家的話，加上這一輪已經寫好的正文（萃取時有，意圖解析與寫正文時還沒有）。
 * 模組的提示詞片段用它決定要不要送：平常不提就一個字都不加。全形、大小寫、簡繁不分，英數字要是完整的一個詞（hasWord）；空的字詞不算
 */
export function mentionedThisTurn(ctx: ModuleContext, words: unknown): boolean {
  const { events, turn, narrative } = ctx.state
  const last = narrative.at(-1)
  let text = last?.turn === turn ? last.body : ''
  for (let i = events.length - 1; i >= 0 && events[i]!.turn >= turn; i--) if (events[i]!.type === 'turn_started') text += `\n${String(events[i]!.payload.input ?? '')}`
  return (Array.isArray(words) ? words : [words]).some((w) => typeof w === 'string' && hasWord(text, w))
}

/**
 * 回合紀要當作記憶的一段（02 章 §3、ADR 0010）。這一輪的正文已經載入時不載入（coveredBy turn:n）；
 * 載入後蓋掉它文字裡寫到的事實（同一件事不重複）。
 * 人物標籤依角色分開（探針 P-9、ADR 0025）：在場與遠端（電話、訊息，一起做了事）算 entities，只被提到的算 mentions（打分打折）。
 */
export function recordMemory(r: TurnRecord): MemoryItem {
  return {
    id: `rec:${r.id}`,
    kind: 'record',
    text: r.text,
    // 舊存檔的紀要沒有重要度：省略，打分當作預設的 2
    ...(r.importance !== undefined ? { importance: r.importance } : {}),
    time: r.time,
    entities: [...new Set(r.characters.filter((c) => c.role !== 'mentioned').map((c) => c.id))],
    ...mentionsOf(r),
    location: r.location,
    covers: r.facts.filter((f) => f && r.text.includes(f)).map((f) => `fact:${f}`),
    coveredBy: [`turn:${r.turn}`],
  }
}

export const turnModule: GameModule = {
  id: 'core.turn',
  name: '回合紀錄',
  tier: 'core',
  chapter: '01 章 §5、02 章 §2.2.1',
  events: {
    /**
     * 一輪開始：{ turn, input, commands, labels?, intent?, quiet? }（commands：介面直接送出的指令，例：回答確認請求、按鈕；
     * intent: false：按鈕的一輪，不做意圖解析；quiet：安靜的一輪，重新判定時沿用，ADR 0038 §5）
     */
    turn_started(state, e) {
      state.turn = Number(e.payload.turn)
    },
    /** 意圖解析的結果：{ commands, summary, recall?, skipped? }（recall：回想線索，ADR 0010；skipped：按鈕的一輪，沒有做意圖解析，ADR 0013） */
    intent_parsed() {},
    /** 判定完成：{ brief }。重生成正文從這裡之後分出新分支，判定不變 */
    turn_resolved() {},
    /** 正文：{ entry: NarrativeEntry, model, stopReason } */
    narration_written(state, e) {
      state.narrative.push(structuredClone(e.payload.entry as NarrativeEntry))
    },
    /** 場景的側欄（SceneModeDef.side；ADR 0051）：{ versionId, …NarrativeSide }。那一版正文不在這個分支上時略過（再試一次的是 manual，每個分支都有） */
    side_written(state, e) {
      const { versionId, ...side } = structuredClone(e.payload) as unknown as NarrativeSide & { versionId: string }
      const i = state.narrative.findIndex((n) => n.versionId === versionId)
      // 換成新物件（不就地修改）：介面以物件參照判斷要不要重畫這一輪
      if (i >= 0) state.narrative[i] = { ...state.narrative[i]!, side }
    },
    /** 萃取的結果（ExtractionData）：{ scene, characters, npcNotes, narrativeLine, facts, commands, majorDecisions }（ADR 0007、0009；舊存檔的 payload 可能有 newNpcs，重播不讀它） */
    extraction_parsed() {},
    /**
     * 回合紀要：{ record: TurnRecord, carry? }。carry（{ facts, hooks }）：萃取階段（記帳）引擎判定的結果，
     * 下一輪的判定摘要帶入（NarrativeBrief.carried、hooks；ADR 0012、0018）。狀態不存它，下一輪從這個事件讀
     */
    record_written(state, e) {
      state.records.push(structuredClone(e.payload.record as TurnRecord))
    },
    /**
     * 撤銷連動（02 章 §2.2.1）：{ recordId, facts, text, location?, characters? }
     * （location：撤銷了移動時；characters：撤銷了新人物時，人物標籤拿掉那個人）
     */
    record_revised(state, e) {
      const i = state.records.findIndex((x) => x.id === e.payload.recordId)
      if (i < 0) return
      // 換成新物件（不就地修改）：介面以物件參照判斷要不要重畫這一輪
      state.records[i] = {
        ...state.records[i]!,
        facts: [...(e.payload.facts as string[])],
        text: String(e.payload.text),
        ...(e.payload.location !== undefined ? { location: String(e.payload.location) } : {}),
        ...(Array.isArray(e.payload.characters) ? { characters: structuredClone(e.payload.characters as TurnRecord['characters']) } : {}),
      }
    },
  },
  queries: {
    /** 玩家這一輪說過這句話嗎（saidThisTurn） */
    said: (ctx, words) => saidThisTurn(ctx, words),
    /** 這一輪（玩家的話、已經寫好的正文）提到這些字詞的任何一個嗎（mentionedThisTurn） */
    mentions: (ctx, words) => mentionedThisTurn(ctx, words),
  },
  memory: [{ id: 'records', collect: (ctx) => ctx.state.records.map((r) => chapterCovered(ctx, r, recordMemory(r))) }],
}

/** 只被提到、沒有在場也沒有遠端參與的人（同一個人有其他角色時算 entities） */
function mentionsOf(r: TurnRecord): Pick<MemoryItem, 'mentions'> {
  const active = new Set(r.characters.filter((c) => c.role !== 'mentioned').map((c) => c.id))
  const ids = [...new Set(r.characters.filter((c) => c.role === 'mentioned' && !active.has(c.id)).map((c) => c.id))]
  return ids.length ? { mentions: ids } : {}
}

/**
 * 被章節涵蓋（02 章 §2.2.2 原則六、使用者裁決 2026-12-17 第 3 點、ADR 0025）：有章節涵蓋這一輪之後，
 * 不論重要度，紀要只在本輪的回想線索明確指到它時才是候選（onlyWhenCued；「明確指到」的定義見 pipeline/memory.ts cueHits）。
 * 章節由 core.memory 提供（查詢，不 import）
 */
function chapterCovered(ctx: ModuleContext, r: TurnRecord, item: MemoryItem): MemoryItem {
  const ch = ctx.query<{ id: string } | undefined>('core.memory.chapterOf', r.turn)
  return ch ? { ...item, onlyWhenCued: true } : item
}
