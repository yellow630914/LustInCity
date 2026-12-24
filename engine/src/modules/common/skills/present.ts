// 提示詞（狀態區的清單、萃取的說明）與面板。沒有技能時清單回傳 null，正文與意圖解析和沒載入時一字不差。

import type { ModuleContext, PanelDef, PanelRow, PromptFragment } from '../../../kernel'
import { bonusWords, itemsOf, shownKinds } from './logic'
import { SKILLS_ID, type Skill } from './types'

const TITLE = '會的本事'

const line = (s: Skill) => `${s.name}${s.note ? `：${s.note}` : ''}`

/** 萃取的說明（定稿 S1，dev/work/M9-prompt.md）；清單由世界資料組 */
function guide(ctx: ModuleContext): string | null {
  const kinds = shownKinds(ctx)
  if (!kinds.length) return null
  return `主角學會、練出來的本事用 record_skill 記，寫在 "commands" 裡，例：{"type": "record_skill", "params": {"name": "鏡頭表現", "note": "對著鏡頭能自然地聊上兩個小時", "bonus": [{"to": "stream", "level": 1}]}}。
- 只記正文明白寫出來的：學了一陣子有成果、上完一門課、做久了變得拿手、內行的人認可。一般人都會的事（煮麵、搭車）、第一次試、別人隨口稱讚，都不記。通常一輪沒有，最多一項。
- 「會的本事」裡已經有的、或意思差不多的，寫它的 id，note 換成現在的樣子；明顯進步了，level 加一。沒有變就不寫。
- name 短名稱；note 一句話：會什麼、到什麼程度。
- bonus：這項本事幫得上哪些事，只能從下面選，最多兩項，都不合適就省略。level：1 懂一點、2 熟練、3 拿手。
  ${kinds.map((k) => `${k.id} ${k.name}${k.hint ? `（${k.hint}）` : ''}`).join('；')}`
}

export const skillPrompt: PromptFragment[] = [
  {
    id: 'skills.list',
    title: TITLE,
    tasks: ['narration', 'intent'],
    placement: 'state',
    order: 45,
    render: (ctx) => itemsOf(ctx).map(line).join('\n') || null,
  },
  {
    id: 'skills.cards',
    title: TITLE,
    tasks: ['extraction'],
    placement: 'state',
    order: 45,
    render(ctx) {
      const shown = shownKinds(ctx)
      return itemsOf(ctx).map((s) => `[${s.id}] ${[line(s), ...bonusWords(s, shown)].join('，')}`).join('\n') || null
    },
  },
  { id: 'skills.extraction', title: '本事怎麼記', tasks: ['extraction'], group: 'story', placement: 'setting', order: 45, render: guide },
]

function row(ctx: ModuleContext, s: Skill): PanelRow {
  const shown = shownKinds(ctx)
  const change = (label: string, param: string, field: string, value: string) => ({ label, command: 'edit_skill', params: { id: s.id }, ask: { param, label: field, value } })
  return {
    id: s.id,
    text: s.name,
    ...(s.note ? { sub: s.note } : {}),
    tags: bonusWords(s, shown, true),
    buttons: [
      change('改名稱', 'name', '名稱', s.name),
      change('改說明', 'note', '一句話', s.note ?? ''),
      ...(shown.length ? [change('改加成', 'bonus', `加成（例：${shown[0]!.name} 2）`, bonusWords(s, shown).join('、'))] : []),
      { label: '刪', command: 'delete_skill', params: { id: s.id } },
    ],
  }
}

export const skillPanels: PanelDef[] = [
  {
    id: `${SKILLS_ID}.cards`,
    title: '技能',
    icon: 'star',
    tab: 'condition',
    order: 40,
    render: (ctx) => [
      {
        id: 'list',
        rows: [...itemsOf(ctx).map((s) => row(ctx, s)), { id: 'add', buttons: [{ label: '新增', command: 'add_skill', ask: { param: 'name', label: '名稱', placeholder: '例：調酒' } }] }],
      },
    ],
  },
]
