// phone 的指令（11 章 §3、§5；ADR 0062）。傳訊息是 App 動作：不跑一輪；整段對話由 tell_chats 一次寫進故事。

import type { Command, CommandHandler, EntityRef, ModuleContext, ValidationResult } from '../../../kernel'
import { clipText, echo, moot } from '../../../kernel'
import { busy, canQueue, chatOf, contactsOf, cursorOf, findContact, inboxOf, lastTurnSeq, nameOf, stateOf, untold, chattedWith } from './logic'
import type { Reply } from './reply'
import { REASON_MAX, TELL_CHATS, TEXT_MAX, UNREAD_MAX, type Bubble } from './types'

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const reject = (reason: string): ValidationResult => ({ ok: false, severity: 'reject', reason })

/** 一則新訊息（id 由執行的時候決定） */
const bubble = (ctx: ModuleContext, who: string, n: number, d: Pick<Bubble, 'text'> & Partial<Bubble>): Bubble => ({
  id: `m${ctx.state.nextSeq}${n ? `.${n}` : ''}`,
  with: who,
  ...d,
  at: ctx.state.time,
})

const withFixed = (cmd: Command, params: Record<string, unknown>): ValidationResult => ({ ok: false, severity: 'clamp', reason: '整理訊息的對象與字數', fixed: { ...cmd, params: { ...cmd.params, ...params } } })

/** 清單裡還在、還沒寫過的（算不算數不看：重新判定時照當初那一份） */
const toTell = (ctx: ModuleContext, ids: unknown): Bubble[] => (Array.isArray(ids) ? (stateOf(ctx).chat ?? []).filter((b) => b.told === undefined && ids.includes(b.id)) : [])

export const phoneCommands: CommandHandler[] = [
  {
    type: 'send_message',
    tier: 1,
    label: '傳訊息',
    description: '主角用手機傳一則訊息給聯絡人（玩家說要傳訊息給誰、說什麼時；text 寫主角傳出的話；對方的回覆玩家在手機上看）',
    // system：別的模組接著玩家那一下送的（例：回一則陌生私訊）
    sources: ['ui', 'intent', 'system'],
    app: true,
    afterApp: true,
    params: { with: '聯絡人的 id 或名字', text: '傳出的訊息' },
    validate(ctx, cmd) {
      const text = str(cmd.params.text)
      if (!text) return reject('訊息是空的')
      const ref = str(cmd.params.with)
      if (!ref) return reject('要寫傳給誰')
      const found = findContact(ctx, ref)
      // 沒交換過聯絡方式、但隔空聊過的也回得了（AI-62）
      const c = found.id === null ? { id: chattedWith(ctx, ref), name: found.name } : { id: found.id, name: '' }
      if (c.id === null) return reject(`還沒有${c.name}的聯絡方式`)
      const wait = busy(ctx)
      if (wait) return reject(wait)
      const clipped = [...text].length > TEXT_MAX ? clipText(text, TEXT_MAX) : text
      return cmd.params.with === c.id && cmd.params.text === clipped ? { ok: true } : withFixed(cmd, { with: c.id, text: clipped })
    },
    resolve(ctx, cmd, out) {
      const id = String(cmd.params.with)
      // before：對方先傳的那一則原文（系統才會帶）
      const before = cmd.source === 'system' ? str(cmd.params.before) : ''
      // 意圖解析送的在這一輪之內：這一輪的正文就會寫到
      const now = cmd.source === 'intent' ? { told: ctx.state.turn } : {}
      if (!stateOf(ctx).contacts.includes(id)) ctx.emit('contact_added', { person: id })
      ctx.emit('chat_sent', { with: id, after: lastTurnSeq(ctx.state), bubbles: [...(before ? [bubble(ctx, id, 1, { text: before })] : []), bubble(ctx, id, 0, { me: true, text: String(cmd.params.text), ...now })] })
      if (cmd.source === 'intent') out.facts.push(`傳訊息給${nameOf(ctx, id)}`)
    },
  },
  {
    type: 'save_reply',
    tier: 1,
    label: '存訊息',
    description: '存對方說的話',
    sources: ['ui'],
    app: true,
    unlisted: true,
    params: { with: '誰', from: '請的時候停在哪', items: '寫好的', stopped: '寫到一半被停下' },
    validate(ctx, cmd) {
      const id = String(cmd.params.with)
      if (cmd.params.from !== cursorOf(ctx, id)) return reject('對話已經變了')
      return contactsOf(ctx).includes(id) && Array.isArray(cmd.params.items) && cmd.params.items.length ? { ok: true } : reject('沒有要存的訊息')
    },
    resolve(ctx, cmd) {
      const id = String(cmd.params.with)
      const items = cmd.params.items as Reply[]
      const said = items.filter((x) => x.text)
      // 停下的只算寫出來的那幾則（最早的），其餘照舊是未讀；寫完的全部算看過（幾件事併成一則也是）
      const was = inboxOf(ctx, id).slice(0, cmd.params.stopped ? said.length : undefined)
      const bubbles = (said.length ? said : items.slice(0, 1)).map((x, i) => bubble(ctx, id, i + 1, i || !was.length ? x : { ...x, was }))
      ctx.emit('chat_written', { with: id, after: lastTurnSeq(ctx.state), bubbles })
    },
  },
  {
    type: 'unsend_message',
    tier: 1,
    label: '收回',
    description: '收回最後一則還沒寫進故事的訊息',
    sources: ['ui'],
    app: true,
    unlisted: true,
    params: { id: '哪一則', keep: '只拿掉對方的回覆' },
    validate(ctx, cmd) {
      const b = chatOf(ctx).find((x) => x.id === cmd.params.id && x.me)
      if (!b) return reject('沒有這一則')
      if (b.told !== undefined) return reject('已經寫進故事了')
      if (chatOf(ctx, b.with).filter((x) => x.me).at(-1) !== b) return reject('只能收回最後一則')
      return cmd.params.keep && chatOf(ctx, b.with).at(-1) === b ? reject('對方還沒回') : { ok: true }
    },
    resolve(ctx, cmd) {
      const b = chatOf(ctx).find((x) => x.id === cmd.params.id)!
      const list = chatOf(ctx, b.with)
      ctx.emit('chat_dropped', { after: lastTurnSeq(ctx.state), ids: list.slice(list.indexOf(b) + (cmd.params.keep ? 1 : 0)).map((x) => x.id) })
    },
  },
  {
    // 一輪開始時先做的（貢獻點 turnFirst）；對話頁的「結束」也是它
    type: TELL_CHATS,
    tier: 1,
    label: '傳訊息',
    description: '把手機上的對話寫進故事',
    sources: ['ui'],
    input: 'text',
    unlisted: true,
    params: { ids: '哪幾則', text: '主角說的話' },
    validate: (ctx, cmd) => (toTell(ctx, cmd.params.ids).length ? { ok: true } : reject('沒有要寫的訊息')),
    resolve(ctx, cmd, out) {
      const list = toTell(ctx, cmd.params.ids)
      const people = [...new Set(list.map((b) => b.with))].map((id): [string, number] => [id, list.filter((b) => b.with === id).length])
      const e = ctx.emit('chat_told', { ids: list.map((b) => b.id), people })
      out.facts.push(...(e.summary ?? '').split('、'))
    },
  },
  {
    type: 'add_contact',
    tier: 2,
    label: '加聯絡人',
    description: '主角和某人交換了聯絡方式（加進手機的聯絡人）',
    sources: ['intent', 'extraction', 'system'],
    afterApp: true,
    params: { person: '人物的 id 或名字' },
    validate(ctx, cmd) {
      const ref = str(cmd.params.person)
      const found = ref ? (ctx.query<EntityRef[]>('core.people.find', ref) ?? []) : []
      // 移除過的人名單上找不到；參數是他的 id 時寫名字，不露出 id
      if (!found.length) return reject(`不認得${ctx.query<string>('core.people.label', ref) ?? echo(ref)}`)
      if (found.length > 1) return reject(`${echo(ref)}有好幾位，要寫 id`)
      const id = found[0]!.id
      if (stateOf(ctx).contacts.includes(id)) return moot(`${nameOf(ctx, id)}已經在聯絡人裡`)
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
      // 還沒寫進故事的對話：重生成、再記一次時，看過的不再記成未讀
      if (untold(ctx, c.id).length) return reject(`正在和${nameOf(ctx, c.id)}傳訊息`)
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
