// phone 的指令（11 章 §3、§5；工單 M6-phone §4）。

import type { Command, CommandHandler, EntityRef, ModuleContext, ValidationResult } from '../../../kernel'
import { clipText, echo, formatWorldTime } from '../../../kernel'
import { canQueue, chattingWith, findContact, inboxAll, inboxOf, nameOf, stateOf, unreadOf } from './logic'
import { PHONE_CHAT, REASON_MAX, TEXT_MAX, UNREAD_MAX } from './types'

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const reject = (reason: string): ValidationResult => ({ ok: false, severity: 'reject', reason })

/** 在別的場景模式裡不能看手機 */
function busy(ctx: ModuleContext): string | null {
  const sc = ctx.scene.current
  if (!sc || sc.mode === PHONE_CHAT) return null
  return `現在不方便看手機（${ctx.scene.def(sc.mode)?.label ?? sc.mode}中）`
}

/** 進入和這個人的聊天（已經在了就不動）。kernel 不允許在同一個模式裡再進入一次，所以和別人聊著時先結束那一個 */
function openChat(ctx: ModuleContext, id: string) {
  const now = chattingWith(ctx)
  if (now === id) return
  if (now) ctx.scene.exit('換了聊天的對象')
  ctx.scene.enter(PHONE_CHAT, { participants: [id] })
}

/** 讀這個人的全部未讀：發事件、寫鉤子（內容在這一輪由正文寫） */
function readAll(ctx: ModuleContext, id: string, out: { hooks: string[] }) {
  const items = inboxOf(ctx, id)
  if (!items.length) return null
  ctx.emit('messages_read', { with: id, items: items.map((m) => ({ reason: m.reason, at: m.at })) })
  const list = items.map((m) => `『${m.reason}』（${formatWorldTime(ctx.world.calendar, m.at)}）`).join('、')
  out.hooks.push(`${nameOf(ctx, id)}傳來、主角現在才看的訊息：${list}——照這些理由先寫出這幾則訊息的內容`)
  return items.length
}

const withFixed = (cmd: Command, params: Record<string, unknown>): ValidationResult => ({ ok: false, severity: 'clamp', reason: '整理訊息的對象與字數', fixed: { ...cmd, params: { ...cmd.params, ...params } } })

export const phoneCommands: CommandHandler[] = [
  {
    type: 'send_message',
    tier: 1,
    label: '傳訊息',
    description: '主角用手機傳一則訊息給聯絡人（只有玩家按手機的按鈕、或在手機訊息的場景裡打字時才有；text 是主角傳出的原話）',
    // system：別的模組接著玩家那一下送的（例：回一則陌生私訊；後續指令要寫 byPlayer）
    sources: ['ui', 'system'],
    input: 'text',
    params: { with: '聯絡人的 id 或名字（省略：正在傳訊息的對象）', text: '傳出的訊息（玩家的原話）' },
    validate(ctx, cmd) {
      const text = str(cmd.params.text)
      if (!text) return reject('訊息是空的')
      const ref = str(cmd.params.with)
      let id: string | null = null
      if (ref) {
        const c = findContact(ctx, ref)
        if (c.id === null) return reject(`還沒有${c.name}的聯絡方式`)
        id = c.id
      } else {
        id = chattingWith(ctx)
        if (!id) return reject('要寫傳給誰')
      }
      const wait = busy(ctx)
      if (wait) return reject(wait)
      const clipped = [...text].length > TEXT_MAX ? clipText(text, TEXT_MAX) : text
      return cmd.params.with === id && cmd.params.text === clipped ? { ok: true } : withFixed(cmd, { with: id, text: clipped })
    },
    resolve(ctx, cmd, out) {
      const id = String(cmd.params.with)
      openChat(ctx, id)
      ctx.emit('message_sent', { with: id, text: String(cmd.params.text) })
      out.facts.push(`傳訊息給${nameOf(ctx, id)}`)
      readAll(ctx, id, out)
    },
  },
  {
    type: 'read_messages',
    tier: 1,
    label: '看訊息',
    description: '主角拿起手機看某個聯絡人傳來的、還沒看的訊息（玩家說要看手機、看誰傳來的訊息時）',
    sources: ['ui', 'intent'],
    params: { with: '聯絡人的 id 或名字（省略：最早傳來訊息的那一位）' },
    validate(ctx, cmd) {
      const ref = str(cmd.params.with)
      let id: string
      if (ref) {
        const c = findContact(ctx, ref)
        if (c.id === null) return reject(`還沒有${c.name}的聯絡方式`)
        if (!unreadOf(ctx, c.id)) return reject(`${nameOf(ctx, c.id)}沒有新訊息`)
        id = c.id
      } else {
        const first = inboxAll(ctx)[0]
        if (!first) return reject('沒有未讀的訊息')
        id = first.from
      }
      const wait = busy(ctx)
      if (wait) return reject(wait)
      return cmd.params.with === id ? { ok: true } : withFixed(cmd, { with: id })
    },
    resolve(ctx, cmd, out) {
      const id = String(cmd.params.with)
      openChat(ctx, id)
      const n = readAll(ctx, id, out) ?? 0
      out.facts.push(`看了${nameOf(ctx, id)}傳來的 ${n} 則訊息`)
    },
  },
  {
    type: 'add_contact',
    tier: 2,
    label: '加聯絡人',
    description: '主角和某人交換了聯絡方式（加進手機的聯絡人）',
    sources: ['intent', 'extraction', 'system'],
    params: { person: '人物的 id 或名字' },
    validate(ctx, cmd) {
      const ref = str(cmd.params.person)
      const found = ref ? (ctx.query<EntityRef[]>('core.people.find', ref) ?? []) : []
      // 移除過的人名單上找不到；參數是他的 id 時寫名字，不露出 id
      if (!found.length) return reject(`不認得${ctx.query<string>('core.people.label', ref) ?? echo(ref)}`)
      if (found.length > 1) return reject(`${echo(ref)}有好幾位，要寫 id`)
      const id = found[0]!.id
      if (stateOf(ctx).contacts.includes(id)) return reject(`${nameOf(ctx, id)}已經在聯絡人裡`)
      return cmd.params.person === id ? { ok: true } : withFixed(cmd, { person: id })
    },
    resolve(ctx, cmd, out) {
      const id = String(cmd.params.person)
      ctx.emit('contact_added', { person: id })
      out.facts.push(`加了${nameOf(ctx, id)}的聯絡方式`)
    },
  },
  {
    type: 'npc_message',
    tier: 2,
    label: '傳來訊息',
    description: '某位聯絡人傳了訊息或打了電話來，主角還沒看（from 是聯絡人，reason 用一句話寫他想說什麼；訊息的內容等主角看的時候才寫）',
    sources: ['extraction', 'system', 'director'],
    params: { from: '聯絡人的 id 或名字', reason: '一句話：傳來的原因或內容大意' },
    validate(ctx, cmd) {
      const c = findContact(ctx, cmd.params.from)
      if (c.id === null) return reject(`${c.name}不在聯絡人裡`)
      const reason = str(cmd.params.reason)
      if (!reason) return reject('要寫傳來訊息的理由')
      if (!canQueue(ctx, c.id)) return reject(`${nameOf(ctx, c.id)}已經有 ${UNREAD_MAX} 則沒讀的訊息`)
      const clipped = [...reason].length > REASON_MAX ? clipText(reason, REASON_MAX) : reason
      return cmd.params.from === c.id && cmd.params.reason === clipped ? { ok: true } : withFixed(cmd, { from: c.id, reason: clipped })
    },
    resolve(ctx, cmd, out) {
      const id = String(cmd.params.from)
      ctx.emit('message_queued', { from: id, reason: String(cmd.params.reason), at: ctx.state.time })
      out.facts.push(`${nameOf(ctx, id)}傳來訊息（還沒看）`)
    },
  },
]
