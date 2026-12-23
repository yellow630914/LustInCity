// 只給介面 e2e 與看樣子用的假資料（window.__LIC_E2E__.fixtures === 'feed' 時載入）：一個把每一種 App 區塊都擺出來的範例 App，
// 掛在手機分頁上。平台、相簿那幾個模組接上後，這裡只剩引擎還沒有的區塊用得到。正式遊戲不會載入。

import type { AppBlock, AppCard, AppView, GameModule, ModuleContext } from '@engine/kernel'

const ID = 'uidemo'
const PAGE = 8

interface Post { id: string; who: string; text: string; scene?: string; clip?: string }
interface Demo {
  posts: Post[]
  pages: number
  comments: Record<string, { id: string; who: string; text: string; me?: true }[]>
  liked: string[]
  sent: string[]
  replies: string[]
  removed: string[]
}

const state = (s: { modules: Record<string, unknown> }) => s.modules[ID] as Demo
const slice = (ctx: ModuleContext) => ctx.slice<Demo>(ID)!

const SEEDS: Post[] = [
  { id: 'seed-1', who: '周以寧', text: '加班到現在，樓下便利店的關東煮救我一命。你睡了嗎，牛奶快過期了。', scene: 'food' },
  { id: 'seed-2', who: '晚晚不睡', text: '今晚九點老地方，新麥到了，來幫我聽聽有沒有底噪。', scene: 'studio' },
  { id: 'seed-3', who: '阿K跳舞中', text: '練了三個禮拜的轉身終於不暈了。', scene: 'dance', clip: '0:15' },
  { id: 'seed-4', who: '滬漂第三年', text: '面試完才說要播滿一百二十小時。大家避一避。', scene: 'night' },
]

const card = (ctx: ModuleContext, p: Post, more: Partial<AppCard> = {}): AppCard => {
  const liked = slice(ctx).liked.includes(p.id)
  return {
    id: p.id,
    who: { name: p.who },
    at: '12 分鐘前',
    text: p.text,
    tags: ['滬漂日常'],
    ...(p.scene ? { pic: { scene: p.scene, text: '高樓陽台，身後是整片城市的燈', ...(p.clip ? { clip: p.clip } : {}) } } : {}),
    counts: { like: p.id.length * 137 + (liked ? 1 : 0), comment: p.text.length },
    ...(liked ? { liked: true } : {}),
    open: { page: 'post', id: p.id },
    buttons: [{ label: liked ? '收回讚' : '讚', run: 'app', command: 'uidemo_like', params: { id: p.id } }],
    ...more,
  }
}

function view(ctx: ModuleContext, page: string, id?: string): AppView {
  const d = slice(ctx)
  const base = { title: '範例社群', accent: '#ff5470', at: { page, ...(id ? { id } : {}) } }
  const nav = [
    { page: 'rec', label: '首頁', icon: 'home' },
    { page: 'video', label: '影片', icon: 'play' },
    { page: 'compose', label: '發布', icon: 'plus', main: true as const },
    { page: 'group', label: '群', icon: 'message', badge: 2 },
    { page: 'me', label: '我', icon: 'user' },
  ]
  const tabs = [{ id: 'follow', label: '關注' }, { id: 'rec', label: '推薦' }, { id: 'live', label: '直播中' }]
  const more = { crowd: `${ID}.page`, params: { page: d.pages + 1 }, ahead: true as const }
  const all = [...d.posts].reverse()
  const feed = (layout: 'masonry' | 'reel' | 'list' | 'rooms', cards: AppCard[], extra: Partial<Extract<AppBlock, { kind: 'cards' }>> = {}): AppBlock => ({ kind: 'cards', layout, cards, ...extra })
  if (page === 'follow') return { ...base, nav, tabs, blocks: [feed('list', SEEDS.map((p) => card(ctx, p)), { end: '沒有更新的了' })] }
  if (page === 'rec') return { ...base, nav, tabs, blocks: [feed('masonry', [...all, ...SEEDS].map((p) => card(ctx, p)), { more })] }
  if (page === 'video') return { ...base, nav, blocks: [feed('reel', [...SEEDS.map((p) => card(ctx, { ...p, scene: p.scene ?? 'room' })), ...all.map((p) => card(ctx, { ...p, scene: p.scene ?? 'rain' }))], { more })] }
  if (page === 'live') return { ...base, nav, tabs, blocks: [feed('rooms', SEEDS.map((p, i) => card(ctx, p, { live: `${318 * (i + 1)}`, at: undefined, counts: undefined, buttons: [], open: undefined })))] }
  if (page === 'post') {
    const p = [...SEEDS, ...d.posts].find((x) => x.id === id) ?? SEEDS[0]!
    return {
      ...base, back: { page: 'rec' },
      blocks: [{
        kind: 'post', card: card(ctx, p, { open: undefined, ...(p.id === 'seed-4' ? { locked: { label: '付費看 ¥38', run: 'say', text: '我想看那則付費內容' } } : {}) }),
        comments: d.comments[p.id] ?? [],
        ...(d.comments[p.id] ? {} : { more: { crowd: `${ID}.comments`, params: { id: p.id } } }),
        reply: { label: '留言', run: 'app', command: 'uidemo_comment', params: { id: p.id }, ask: { param: 'text', label: '說點什麼' } },
      }],
    }
  }
  if (page === 'me') {
    return {
      ...base, nav,
      blocks: [
        { kind: 'profile', name: '阿梨的閣樓', text: '住在高樓的夜貓子', link: { label: '我的 X 帳號', run: 'say', text: '把 X 帳號放上簡介' }, counts: [{ label: '粉絲', value: '3,260' }, { label: '追蹤', value: '48' }, { label: '艦長', value: '18' }], buttons: [{ label: '改名', run: 'edit', command: 'uidemo_noop' }] },
        { kind: 'gauge', steps: 5, at: 2, lines: [{ at: 3, label: '警告線', tone: 'warn' }, { at: 5, label: '封禁線', tone: 'danger' }], text: '離警告線還有一段' },
        { kind: 'numbers', items: [{ label: '觸及', value: 5212, from: 0 }, { label: '讚', value: 341, from: 0 }, { label: '新粉絲', value: 41, from: 0 }, { label: '收入', value: 268, prefix: '¥' }], text: '發布後的第一波' },
        { kind: 'cards', layout: 'grid', cards: all.concat(SEEDS).filter((p) => p.scene && !d.removed.includes(p.id)).map((p) => card(ctx, p, { open: { page: 'post', id: p.id }, buttons: [{ label: '刪', run: 'edit', command: 'uidemo_remove', params: { id: p.id }, tone: 'danger' }] })) },
      ],
    }
  }
  if (page === 'compose') {
    return {
      ...base, back: { page: 'rec' },
      blocks: [{
        kind: 'form', id: 'compose',
        fields: [
          { kind: 'choice', key: 'photo', label: '選照片', options: ['mirror', 'window', 'cafe'].map((s, i) => ({ value: s, label: `第 ${i + 1} 張`, pic: { scene: s, text: '照片' } })), value: 'mirror' },
          { kind: 'text', key: 'text', label: '文案', placeholder: '寫點什麼…', long: true },
          { kind: 'choice', key: 'tags', label: '話題', many: true, options: [{ value: '日常', label: '#日常' }, { value: '穿搭', label: '#穿搭' }] },
          { kind: 'number', key: 'price', label: '訂閱價', min: 0, max: 999, unit: '元' },
        ],
        preview: { crowd: `${ID}.draft`, label: '幫我起個草稿' },
        submit: { label: '發布', run: 'app', command: 'uidemo_post', tone: 'primary' },
      }],
    }
  }
  return {
    ...base, title: '姐妹互助群', nav,
    blocks: [{
      kind: 'chat', with: '姐妹互助群', note: '38 人・這一期傳了 2 則',
      rounds: [
        { at: '昨天 22:10', lines: [{ who: 'them', name: '白桃', text: '今天那個客人你們接過嗎' }, { who: 'them', name: '鹿鳴', text: '接過，付款很爽快' }] },
        ...d.sent.map((t, i) => ({ at: '剛剛', me: t, lines: d.replies[i] ? [{ who: 'them' as const, name: '白桃', text: d.replies[i]! }] : [], buttons: [{ label: '刪除', run: 'edit' as const, command: 'uidemo_unsend', params: { at: i }, tone: 'danger' as const }] })),
      ],
      send: { label: '傳訊息', run: 'app', command: 'uidemo_send', param: 'text', placeholder: '傳到群裡…' },
      ...(d.sent.length > d.replies.length ? { more: { crowd: `${ID}.group`, params: { n: d.sent.length } } } : {}),
      attach: { label: '傳照片', run: 'say', text: '傳一張照片到群裡' },
    }],
  }
}

type Line = { who: string; text: string }
const written = (v: unknown): v is Line => typeof (v as Line)?.who === 'string' && typeof (v as Line)?.text === 'string'

export const feedDemoModule: GameModule<Demo> = {
  id: ID,
  name: '介面範例',
  tier: 'common',
  initState: () => ({ posts: [], pages: 0, comments: {}, liked: [], sent: [], replies: [], removed: [] }),
  events: {
    uidemo_changed: (s, e) => void Object.assign(state(s), structuredClone(e.payload.set as Partial<Demo>)),
  },
  commands: [
    {
      type: 'uidemo_leave', tier: 1, label: '範例', description: '滑手機花掉的時間', sources: ['ui'], params: {},
      resolve: (ctx, _cmd, out) => {
        ctx.emit('time_advanced', { minutes: 25 })
        out.facts.push('滑了 25 分鐘手機')
      },
    },
    ...(['like', 'comment', 'send', 'post'] as const).map((k) => ({
      type: `uidemo_${k}`, tier: 1 as const, label: '範例', description: '範例', sources: ['ui' as const], app: true as const,
      params: { id: '哪一則', text: '字', photo: '照片', tags: '話題', price: '價' },
      resolve(ctx: ModuleContext, cmd: { params: Record<string, unknown> }) {
        const d = slice(ctx)
        const id = String(cmd.params.id)
        const text = String(cmd.params.text ?? '')
        if (k === 'like') ctx.emit('uidemo_changed', { set: { liked: d.liked.includes(id) ? d.liked.filter((x) => x !== id) : [...d.liked, id] } })
        if (k === 'comment') ctx.emit('uidemo_changed', { set: { comments: { ...d.comments, [id]: [...(d.comments[id] ?? []), { id: `${id}-me${d.comments[id]?.length ?? 0}`, who: '我', text, me: true }] } } })
        if (k === 'send') ctx.emit('uidemo_changed', { set: { sent: [...d.sent, text] } })
        if (k === 'post') ctx.emit('uidemo_changed', { set: { posts: [...d.posts, { id: `mine-${d.posts.length}`, who: '我', text: text || '今天的光很好', scene: String(cmd.params.photo ?? 'mirror') }] } })
      },
    })),
    ...(['remove', 'unsend', 'noop', 'keep', 'keep_comments', 'keep_group'] as const).map((k) => ({
      type: `uidemo_${k}`, tier: 1 as const, label: '範例', description: '範例', sources: ['ui' as const], instant: true as const, unlisted: true as const,
      params: { id: '哪一則', items: '內容', page: '第幾頁', n: '第幾句', at: '第幾則' },
      resolve(ctx: ModuleContext, cmd: { params: Record<string, unknown> }) {
        const d = slice(ctx)
        const items = (cmd.params.items ?? []) as any[]
        if (k === 'remove') ctx.emit('uidemo_changed', { set: { removed: [...d.removed, String(cmd.params.id)] } })
        if (k === 'unsend') ctx.emit('uidemo_changed', { set: { sent: d.sent.filter((_, i) => i !== cmd.params.at), replies: d.replies.filter((_, i) => i !== cmd.params.at) } })
        if (k === 'keep') ctx.emit('uidemo_changed', { set: { pages: Number(cmd.params.page), posts: [...d.posts, ...[...items].reverse()] } })
        if (k === 'keep_comments') ctx.emit('uidemo_changed', { set: { comments: { ...d.comments, [String(cmd.params.id)]: items } } })
        if (k === 'keep_group') ctx.emit('uidemo_changed', { set: { replies: [...d.replies, String(items[0]?.text ?? '')] } })
      },
    })),
  ],
  crowd: [
    {
      id: `${ID}.page`,
      build: (_ctx, params) => ({ task: `寫 ${PAGE} 則貼文，一行一則：{"who":"署名","text":"內容"}`, context: `第 ${Number(params.page)} 頁`, max: PAGE }),
      parse: (_ctx, raw, params, i): Post | null => {
        if (!written(raw)) return null
        const { scene, clip } = raw as Line & { scene?: string; clip?: string }
        return { id: `p${Number(params.page)}-${i}`, who: raw.who, text: raw.text, ...(scene ? { scene } : {}), ...(clip ? { clip } : {}) }
      },
      save: 'uidemo_keep',
      card: (ctx, item) => card(ctx, item as Post),
    },
    {
      id: `${ID}.comments`,
      build: (_ctx, params) => ({ task: '寫幾則留言，一行一則：{"who":"誰","text":"內容"}', context: String(params.id), max: 8 }),
      parse: (_ctx, raw, params, i) => (written(raw) ? { id: `${String(params.id)}-c${i}`, who: raw.who, text: raw.text } : null),
      save: 'uidemo_keep_comments',
      card: (_ctx, item) => item as Line & { id: string },
    },
    {
      id: `${ID}.group`, kind: 'chat',
      build: () => ({ task: '群裡回一句：{"who":"誰","text":"內容"}', context: '群', max: 1 }),
      parse: (_ctx, raw) => (written(raw) ? raw : null),
      save: 'uidemo_keep_group',
      card: (_ctx, item) => ({ who: 'them', name: (item as Line).who, text: (item as Line).text }),
    },
    {
      id: `${ID}.draft`, kind: 'judge',
      build: () => ({ task: '寫一行文案：{"text":"內容"}', context: '照片', max: 1 }),
      parse: (_ctx, raw) => (typeof (raw as { text?: unknown })?.text === 'string' ? raw : null),
    },
  ],
  panels: [
    {
      id: `${ID}.app`, title: '範例社群', icon: 'globe', tab: 'phone', order: 5,
      render: () => null,
      app: (ctx, at) => view(ctx, at.page ?? 'rec', at.id),
      leave: (ctx) => (slice(ctx).pages ? { label: '滑手機 25 分鐘', command: { type: 'uidemo_leave', params: {} } } : null),
    },
  ],
}
