// AI 服務的錯誤：給玩家看的簡短中文，與留在除錯紀錄的原文（M2-WB-08、ADR 0032）。
//
// - 整理記憶、萃取這類「失敗只出警告、這一輪照樣完成」的地方，警告只放 errorBrief 的簡短中文；
//   原始錯誤（服務回傳的英文、request_id、JSON）用 errorDetail 取出，放進除錯紀錄（TurnResult.errors、upkeep_failed 的 detail）。
// - 分類只看錯誤物件的結構（HTTP 狀態碼 status、錯誤的名稱）與常見的連線字樣，不依賴特定服務的 SDK 類別：
//   Anthropic SDK 的 APIError（status）、APIConnectionError、APIConnectionTimeoutError、APIUserAbortError，
//   OpenAI 相容服務的 AiHttpError（status），都走同一套。
// - 不是 AI 服務的錯誤（引擎與介面自己丟出的，例：「〈任務〉使用的模型來源還沒設定好」）：以中日韓文字開頭的訊息本來就是寫給人看的，
//   照原樣給玩家看（第一行，太長的截斷）；其他（英文、程式錯誤）改成通用的一句。
// - 服務回傳的拒答是例外（使用者 2026-12-23）：當成錯誤，但**原封不動**給玩家看——不翻譯、不包裝、不建議、不自動換模型。
//   模型寫在文字裡的拒答不是錯誤：正文就是那段字；要 JSON 的任務把那段字放進警告（ai/json.ts 的 withWords）。

/** OpenAI 相容服務回應的 HTTP 錯誤（status 給 errorBrief 分類用；message 是原文，留在除錯紀錄） */
export class AiHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'AiHttpError'
  }
}

/**
 * 服務回傳的拒答（Anthropic 的 stop_reason: refusal、OpenAI 的 finish_reason: content_filter、Gemini 的 blockReason……）。
 * 訊息就是服務給的欄位，有什麼寫什麼：「stop_reason: refusal · category: cyber · explanation: …」。
 * 已經串流出來的字不算數：各服務的實作讀到就丟這個
 */
export class AiRefusal extends Error {
  constructor(fields: Record<string, unknown>) {
    super(
      Object.entries(fields)
        .filter(([, v]) => (typeof v === 'string' && v.trim()) || typeof v === 'number')
        .map(([k, v]) => `${k}: ${String(v).trim()}`)
        .join(' · '),
    )
    this.name = 'AiRefusal'
  }
}

/** 結束原因是拒答的（ChatResult.stopReason；AiRouter 統一丟 AiRefusal） */
export const REFUSAL_STOPS: ReadonlySet<string> = new Set(['refusal', 'content_filter'])
/** 用 HTTP 錯誤回傳的拒答：錯誤的代碼或訊息裡有這些字 */
const REFUSED = /content[_ ]?filter|content[_ ]policy|content management policy/i

/** 除錯紀錄的一筆：哪一步（給人看的名稱，例：「章節摘要」「萃取（角色）」）、錯誤的原文 */
export interface ErrorNote {
  where: string
  detail: string
}

/** 原樣給玩家看的訊息最長幾個字（超過的截斷） */
const PLAIN_MAX = 60
/** 以中日韓文字或全形標點開頭：引擎或介面寫給人看的訊息 */
const HUMAN = /^[\u3000-\u303f\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/

/** 額度、餘額之類（任何狀態碼都可能，例：Anthropic 的 400「usage limits」、OpenAI 的 429「insufficient_quota」） */
const QUOTA = /usage limit|credit balance|insufficient[_ ]quota|quota|billing/i
const TIMEOUT = /timed? ?out|timeout/i
const CONNECTION = /connection|network|fetch failed|failed to fetch|econn|enotfound|eai_again|socket/i

function statusText(status: number, message: string): string {
  if (QUOTA.test(message)) return 'API 額度用完或帳戶餘額不足'
  switch (status) {
    case 400:
      return 'AI 服務拒絕了這個請求'
    case 401:
      return 'API 金鑰無效'
    case 403:
      return '沒有使用這個服務或模型的權限'
    case 404:
      return '找不到指定的模型或服務'
    case 408:
      return '連線逾時'
    case 413:
      return '請求太長'
    case 429:
      return '請求太頻繁，請稍後再試'
    case 529:
      return 'AI 服務忙碌中'
  }
  if (status >= 500 && status < 600) return 'AI 服務暫時出錯'
  return `AI 服務回應錯誤，狀態碼 ${status}`
}

/**
 * 給玩家看的簡短中文（警告「〈工作〉失敗：…」的「…」）。只看錯誤的結構與常見字樣，不帶 request_id、英文或 JSON；
 * 只有服務回傳的拒答照原文
 */
export function errorBrief(e: unknown): string {
  const o = (e && typeof e === 'object' ? e : {}) as { name?: unknown; message?: unknown; status?: unknown }
  const name = typeof o.name === 'string' ? o.name : ''
  const message = typeof o.message === 'string' ? o.message : typeof e === 'string' ? e : ''
  if (name === 'AbortError' || name === 'APIUserAbortError') return '已停止'
  // 拒答：服務回傳的原文
  if (e instanceof AiRefusal || (typeof o.status === 'number' && REFUSED.test(`${String((o as { code?: unknown }).code ?? '')} ${message}`))) return message
  if (typeof o.status === 'number' && Number.isFinite(o.status)) return statusText(o.status, message)
  const line = message.trim().split('\n')[0]!.trim()
  if (HUMAN.test(line)) return [...line].length > PLAIN_MAX ? `${[...line].slice(0, PLAIN_MAX - 1).join('')}…` : line
  if (QUOTA.test(message)) return 'API 額度用完或帳戶餘額不足'
  if (name === 'APIConnectionTimeoutError' || TIMEOUT.test(message)) return '連線逾時'
  if (name === 'APIConnectionError' || CONNECTION.test(message)) return '連不上 AI 服務'
  return '發生了預期之外的錯誤'
}

/** 錯誤的原文（除錯紀錄用）：名稱與訊息；不是 Error 的照字串 */
export function errorDetail(e: unknown): string {
  if (e instanceof Error) return e.name && e.name !== 'Error' ? `${e.name}: ${e.message}` : e.message
  if (e && typeof e === 'object' && typeof (e as { message?: unknown }).message === 'string') return String((e as { message: string }).message)
  return String(e)
}
