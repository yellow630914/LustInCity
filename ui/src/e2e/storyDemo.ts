// 只給介面 e2e 用（window.__LIC_E2E__.fixtures === 'story' 時載入）：一個正文能替主角決定的指令（通知、補記），
// 和一顆要填好幾格的面板按鈕。正式遊戲不會載入。

import type { GameModule } from '@engine/kernel'
import type { PanelRow } from '@engine/kernel/types'

type Demo = { list: { name: string; amount?: number }[] }
const ID = 'uistory'

export const storyDemoModule: GameModule<Demo> = {
  id: ID,
  name: '決定（測試）',
  tier: 'common',
  initState: () => ({ list: [] }),
  events: {
    uistory_lent: {
      reduce: (state, e) => void (state.modules[ID] as Demo).list.push({ name: String(e.payload.from), amount: Number(e.payload.amount) }),
      summary: (e) => `向${e.payload.from}借了 ¥${e.payload.amount}`,
      undo: (ctx, e) => void ctx.emit('uistory_returned', e.payload),
    },
    uistory_returned: { reduce: (state) => void (state.modules[ID] as Demo).list.pop(), hidden: true },
    uistory_added: {
      reduce: (state, e) => void (state.modules[ID] as Demo).list.push(e.payload as Demo['list'][number]),
      summary: (e) => `記下${e.payload.name}`,
    },
  },
  commands: [
    {
      type: 'demo_lend',
      tier: 1,
      label: '借錢',
      description: '主角向人借錢',
      sources: ['intent', 'extraction'],
      params: { from: '向誰', amount: '多少' },
      confirm: (_ctx, cmd) => ({ title: `向${cmd.params.from}借 ${cmd.params.amount}`, summary: '借了要還' }),
      resolve: (ctx, cmd) => void ctx.emit('uistory_lent', { from: cmd.params.from, amount: Number(cmd.params.amount) }),
    },
    {
      type: 'demo_add',
      tier: 1,
      label: '加一筆',
      description: '加一筆',
      sources: ['ui'],
      instant: true,
      params: { name: '名稱', amount: '金額' },
      validate: (_ctx, cmd) => (cmd.params.name ? { ok: true } : { ok: false, severity: 'reject', reason: '名稱要寫' }),
      resolve: (ctx, cmd) => void ctx.emit('uistory_added', { ...cmd.params }),
    },
  ],
  panels: [
    {
      id: `${ID}.panel`,
      title: '清單（測試）',
      icon: 'clipboard',
      order: 90,
      toolbar: true,
      render: (ctx) => [
        {
          id: 'list',
          title: '清單',
          rows: ([
            ...ctx.slice<Demo>(ID)!.list.map((x, i) => ({ id: `i${i}`, text: x.amount === undefined ? x.name : `${x.name} ¥${x.amount}` })),
            {
              id: 'add',
              label: '新的一筆',
              buttons: [
                {
                  label: '加一筆',
                  command: 'demo_add',
                  fields: [
                    { kind: 'text', key: 'name', label: '名稱', placeholder: '誰給的、做什麼' },
                    { kind: 'number', key: 'amount', label: '金額', min: 1, unit: '元' },
                    { kind: 'choice', key: 'every', label: '多久一次', options: [{ value: 'week', label: '每週' }, { value: 'month', label: '每月' }], value: 'month' },
                  ],
                },
              ],
            },
          ] as PanelRow[]),
        },
      ],
    },
  ],
}
