// 裝置（ADR 0052、dev/architecture.md §33）：一種分頁的版面（TabDef.layout: 'device'）。
// 裡面是一個一個 App：直接放在這個分頁的面板、面板宣告的好幾個圖示（PanelDef.apps），或整個分頁（TabDef.app）。
// 奇幻世界的信匣、現代的手機都用同一套；核心不認得它是哪一種。
//
// App 的畫面（PanelDef.app）只是資料：引擎給區塊，介面用通用元件畫，沒有任何一種區塊是為某個模組做的。
// 標「A」的區塊與按鈕的種類由 M9a 起才用到（介面可以先不畫）。這個檔案只有型別與純函式，模組與介面都用它。

import type { GameTime, SideLine } from '../core/types'

// ---- App 的畫面 ----

/** App 現在停在哪裡：key＝同一個面板的哪一個圖示、page＝哪一頁、id＝哪一個東西。介面記著，引擎不存 */
export interface AppAt {
  key?: string
  page?: string
  id?: string
}

/**
 * 要去哪裡：不寫 app 是同一個 App 裡的另一頁；寫了是另一個 App（面板、面板:鍵、分頁或群組的 id，和 Notice.app 相同；
 * 例：相簿的「發到……」）。pipeline 的 appView 換成桌面上那個 App 的 id；那個 App 打不開時按鈕灰掉、列與卡片點不下去
 */
export interface AppTo extends AppAt {
  app?: string
}

/**
 * App 裡的一顆按鈕。run：
 * - turn：立刻跑一輪（runStaged(s, '', [...已經排好的, 這一個])）；stage：排進下一輪（和面板的按鈕相同）；
 * - say：把 text 放進輸入框；go：換到 to 那一頁（to 寫了 app 是打開另一個 App）；
 * - app：立刻生效、不算一輪（runInstant；指令要標 app，ADR 0052）；quiet：立刻跑安靜的一輪（runQuiet，只有這一個指令）。
 * - edit：玩家直接改資料（runInstant；指令要標 instant，ADR 0046）：改、刪。和面板上改資料的按鈕一樣，介面打開「編輯」才顯示。
 * turn、stage、app、quiet、edit 要寫 command（開放給介面的指令；不是時 Kernel.appView 丟 KernelError）。
 */
export interface AppButton {
  label: string
  icon?: string
  hint?: string
  /**
   * 有值時灰掉，這是理由。模組不用寫：引擎用現有的試算填（和面板按鈕、送出時的理由相同；INV-26）；
   * 模組自己寫了就照寫。要玩家先填東西的（ask、send 的 param、表單的 submit）只看場景模式擋不擋
   */
  disabled?: string
  tone?: 'primary' | 'danger'
  run: 'turn' | 'stage' | 'say' | 'go' | 'app' | 'quiet' | 'edit'
  command?: string
  params?: Record<string, unknown>
  /** 按下去先問玩家一個值，填進 params[param]（和 PanelButtonDef.ask 相同） */
  ask?: { param: string; label: string; kind?: 'text' | 'number'; placeholder?: string; value?: string }
  /** say 要放進輸入框的字 */
  text?: string
  /** go 要去的那一頁；表單的 submit、對話的 send 是送出成功之後要去的那一頁（例：在別的 App 回了人，接著到那個對話） */
  to?: AppTo
}

/** 對話的一輪：主角的一句（me）與對方的幾行 */
export interface ChatRound {
  /** 哪一輪寫的（介面放重生成、切版本）；不是一輪的對話不寫 */
  turn?: number
  /** 給人看的時間 */
  at: string
  me?: string
  /** 主角這一句附的圖 */
  pic?: AppCard['pic']
  lines: ChatLine[]
  /** 這一輪自己的按鈕（例：編輯時的「刪除」） */
  buttons?: AppButton[]
}

/** 卡片（A）：一則內容。pic.scene＝底圖的種類、pic.photo＝可以出圖的照片 id、pic.clip＝這是一段影片，寫長度（「0:15」） */
export interface AppCard {
  id: string
  who?: { name: string; text?: string }
  /** 「12 分鐘前」，引擎算好 */
  at?: string
  text?: string
  tags?: string[]
  /** adult：出圖走成人場景的生圖服務。draw：不是主角相簿的圖，按了可以照 text 畫一張。id 是這張圖在這一局的鍵（內容不同就不同）；by 是要畫進去的人；place、at 是地點與時間 */
  pic?: { scene: string; text: string; badge?: string; photo?: string; clip?: string; adult?: true; draw?: { id: string; by?: string; place?: string; at?: number } }
  counts?: { like?: number; comment?: number; share?: number; view?: number }
  liked?: true
  /** 直播中：觀眾數 */
  live?: string
  /** 要付費才看得到 */
  locked?: AppButton
  /**
   * 這張卡還沒存進這一局（旁人的聲音剛寫的，沒有動作就不留）：對它做任何事之前——按它的按鈕、打開它——介面先用 runInstant 送這個指令
   * （要標 app），成功了再做。它的按鈕不試算。存過的卡片沒有這一欄
   */
  keep?: { command: string; params?: Record<string, unknown> }
  open?: AppTo
  buttons?: AppButton[]
}

export interface AppComment {
  id: string
  who: string
  text: string
  me?: true
  reply?: AppButton
}

/** 表單的一欄（A）。text、number 省略 value：空著；沒有填就不送那個參數。when：另一欄是這個值時才顯示、才送 */
export type AppField = { when?: { key: string; value: string } } & (
  | { kind: 'text'; key: string; label?: string; placeholder?: string; long?: true; value?: string }
  | { kind: 'choice'; key: string; label?: string; options: { value: string; label: string; hint?: string; pic?: AppCard['pic'] }[]; value?: string; many?: true }
  | { kind: 'number'; key: string; label?: string; min: number; max: number; value?: number; unit: string }
)

/** 清單的一列；face：畫誰的頭像（人物 id） */
export interface AppRow {
  id: string
  title: string
  text?: string
  side?: string
  badge?: number
  face?: string
  open?: AppTo
  button?: AppButton
  muted?: true
}

export type AppBlock =
  /**
   * 對話：with＝對方（人物 id 或名稱）；send＝輸入框（打的字填進 params[param]）；
   * more＝打開這一頁就請 AI 寫（和 post.more 相同，收到一則長出一個氣泡）；attach＝輸入框旁的附件鍵；
   * end＝把這段對話寫進故事（跑一輪；ADR 0062）
   */
  | { kind: 'chat'; with: string; rounds: ChatRound[]; send?: AppButton & { param: string; placeholder?: string }; more?: { crowd: string; params: Record<string, unknown> }; attach?: AppButton; end?: AppButton; note?: string }
  | { kind: 'rows'; title?: string; note?: string; rows: AppRow[] }
  | { kind: 'text'; text: string; tone?: 'warn' | 'good' }
  /** 把一個遊戲面板的節畫在這裡（availablePanels 裡找；沒有就不畫） */
  | { kind: 'sections'; panel: string }
  // 以下 A
  | { kind: 'cards'; layout: 'masonry' | 'reel' | 'list' | 'rooms' | 'grid'; cards: AppCard[]; more?: { crowd: string; params: Record<string, unknown>; ahead?: true }; end?: string }
  /** noComments：這一則本來就沒有留言可看（不是沒寫出來），畫面照實說 */
  | { kind: 'post'; card: AppCard; comments: AppComment[]; more?: { crowd: string; params: Record<string, unknown> }; noComments?: true; reply?: AppButton }
  | { kind: 'profile'; name: string; text?: string; link?: AppButton; counts: { label: string; value: string }[]; buttons?: AppButton[] }
  | { kind: 'gauge'; steps: number; at?: number; lines: { at: number; label: string; tone: 'warn' | 'danger' }[]; text: string }
  /** from：從多少跳上來 */
  | { kind: 'numbers'; items: { label: string; value: number; from?: number; prefix?: string }[]; text?: string }
  | { kind: 'form'; id: string; fields: AppField[]; preview?: { crowd: string; label: string }; submit: AppButton }

export interface AppView {
  /** 引擎修正過的位置（例：沒有那一頁時換成第一頁） */
  at: AppAt
  title: string
  /** #rrggbb；其他寫法拿掉 */
  accent?: string
  /** 上方分頁：id 是 page 的值 */
  tabs?: { id: string; label: string }[]
  /** 底列 */
  nav?: { page: string; label: string; icon: string; badge?: number; main?: true; disabled?: string }[]
  back?: AppAt
  blocks: AppBlock[]
  /** 底部固定的按鈕 */
  bar?: AppButton[]
  /** 頂端一句話 */
  notice?: string
}

// ---- 場景自己的畫面 ----

/** 畫面上方的一個數字 */
export interface SceneStat {
  label: string
  icon?: string
  value: number | string
  /** 從多少跳到 value（這一輪開始時的數） */
  from?: number
  /** lines：這一輪側欄裡帶 value 的列跳出來時才往上加（從 from 開始），全部跳完剛好是 value */
  by?: 'lines'
}

/**
 * 場景自己的全螢幕畫面（SceneModeDef.view；ADR 0051）：左邊正文、右邊側欄，上面是數字與按鈕。只是資料，介面用同一套樣子畫。
 * 正文與側欄不在這裡：介面從那幾輪的 NarrativeEntry（body、side）拿
 */
export interface SceneScreen {
  title: string
  stats: SceneStat[]
  gauge?: Extract<AppBlock, { kind: 'gauge' }>
  progress?: { label: string; done: number; total?: number }
  /** 每一輪正文上面的分隔線（turn：哪一輪） */
  segments?: { turn: number; text: string }[]
  pic?: AppCard['pic']
  cards?: { id: string; title: string; text: string; tone: 'warn' | 'info' }[]
  /** 一次跑完好幾段時，一段一行：介面一行一行跳出來，lines 接在那一行下面。side：右邊的字（例「¥46」） */
  rows?: { id: string; label: string; text: string; side?: string; lines?: SideLine[] }[]
  /** 側欄最後面接著顯示的：這一輪寫完之後，玩家自己加的（例：剛按的送禮） */
  lines?: SideLine[]
  /** 按了放進輸入框 */
  chips?: { label: string; text: string }[]
  /** 上方的按鈕（例：離開場景） */
  buttons?: AppButton[]
  /** 輸入框旁的按鈕 */
  tools?: AppButton[]
  /** 輸入框的提示 */
  placeholder?: string
}

// ---- 模組的宣告 ----

/** PanelDef.apps 的一個圖示。沒寫的 icon、order、group 照面板的；glyph：畫一個字代替圖示；accent：#rrggbb */
export interface PanelApp {
  /** 面板內唯一；重複的略過 */
  key: string
  title: string
  icon?: string
  glyph?: string
  accent?: string
  order?: number
  group?: string
  /** 正整數才顯示 */
  badge?: number
}

/** PanelDef.jump：人物面板在裝置裡改成一顆按鈕，點了開到哪個 App 的哪裡（app：面板、面板:鍵或分頁的 id）；label 省略時用面板的名稱 */
export interface AppJump {
  app: string
  to: AppAt
  label?: string
}

/**
 * 一則通知（貢獻點 notices(ctx) → Notice[]）。**即時算出來的**：還成立就在，不成立就沒了；不存檔、沒有已讀。
 * id 由內容決定（例：「誰:什麼時候」），同一件事重算要一樣——介面靠它知道哪些已經跳過橫幅。
 * app：點了開哪裡（面板、面板:鍵、分頁或群組的 id；一個面板有好幾個圖示時看 to.key）；不在任何裝置裡的略過
 */
export interface Notice {
  id: string
  app: string
  title: string
  text: string
  at: GameTime
  to?: AppAt
}

export const isAccent = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)

/** 只收文字的 key、page、id */
export function cleanAt(v: unknown): AppAt {
  const x = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const out: AppAt = {}
  for (const k of ['key', 'page', 'id'] as const) if (typeof x[k] === 'string' && x[k]) out[k] = x[k]
  return out
}

// ---- 對話的一行一行 ----

/** 對話的一行：them＝對方說的（已經去掉名字）；note＝旁白或「（已讀）」 */
export interface ChatLine {
  who: 'them' | 'note'
  text: string
  /** 一個以上的人說話時寫是誰 */
  name?: string
}

const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** 強調符號（粗體、斜體） */
const MARK = '(\\*{1,3}|_{1,3})?'
const NOTE_LINE = /^[*_]*[（(].*[)）][*_]*$/

/**
 * 把一段正文切成對話的一行一行（純函式；引擎整理過去的對話、介面在串流時都用它，兩邊的結果一樣）：
 * - 「〈names 任一個〉：內容」（全形或半形冒號，名字前後的粗體與空白容忍）→ them，去掉名字；沒有內容的不列
 * - 整行在括號裡（例「（已讀）」）→ note
 * - 其他 → note；但整段沒有任何一行寫了名字時當成 them
 * - 空行略過
 * live：正在串流。最後一行還沒寫完時，看不出是誰說的（只寫到名字的一部分）先不列，開了括號的先當 note
 */
export function chatLines(body: string, names: readonly string[], live = false): ChatLine[] {
  const who = [...new Set(names.map((n) => n.trim()).filter(Boolean))].sort((a, b) => b.length - a.length)
  const named = who.length ? new RegExp(`^${MARK}\\s*(?:${who.map(esc).join('|')})\\s*${MARK}\\s*[：:]\\s*(.*)$`) : null
  const raw = body.split(/\r?\n/)
  const lines = raw.map((t) => t.trim())
  let open: string | null = null
  if (live) {
    // 最後一行（後面還沒有換行）：可能還沒寫完
    const last = lines.pop() ?? ''
    const bare = last.replace(/^[*_]+\s*/, '').replace(/\s*[*_]*$/, '')
    if (/^[*_]*[（(]/.test(last) && !NOTE_LINE.test(last)) open = last
    else if (last && !(named && bare !== '' ? who.some((n) => n.startsWith(bare)) : bare === '')) lines.push(last)
  }
  let spoken = false
  const out: { line: ChatLine; loose?: true }[] = []
  for (const t of lines) {
    if (!t) continue
    const m = named?.exec(t)
    if (m) {
      spoken = true
      const text = unwrap(m[3]!, m[1], m[2])
      if (text) out.push({ line: { who: 'them', text } })
    } else if (NOTE_LINE.test(t)) out.push({ line: { who: 'note', text: t } })
    else out.push({ line: { who: 'note', text: t }, loose: true })
  }
  if (!spoken) for (const x of out) if (x.loose) x.line.who = 'them'
  return [...out.map((x) => x.line), ...(open ? [{ who: 'note' as const, text: open }] : [])]
}

/** 名字前面開了強調符號、名字後面沒有收的：收在冒號後面或整行的最後，一起拿掉。內容自己的強調符號不動 */
function unwrap(text: string, opened: string | undefined, closed: string | undefined): string {
  const t = text.trim()
  if (!opened || closed) return t
  if (t.startsWith(opened)) return t.slice(opened.length).trim()
  return t.endsWith(opened) ? t.slice(0, -opened.length).trim() : t
}
