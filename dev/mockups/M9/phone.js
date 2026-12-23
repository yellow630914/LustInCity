/* 遊戲畫面背景、手機外殼、桌面、系統 App 與通知。全部假資料。 */
const G = { min: 21 * 60 + 40, scene: null, busy: false, scroll: 0, chip: 0, wallet: 2318, cur: null, open: false, away: false, hasPC: true, queue: [], invite: false };
const timeStr = () => `${String(Math.floor(G.min / 60) % 24).padStart(2, '0')}:${String(G.min % 60).padStart(2, '0')}`;
const dayStr = () => `第 3 天（週四）${timeStr()}`;
const PLATFORM_APPS = ['xhs', 'douyin', 'bili', 'x', 'of', 'tg', 'yedie'];
const LIFE_APPS = ['contacts', 'contract', 'bank', 'calendar', 'work', 'courses'];
const INSTALLED = ['xhs', 'douyin', 'bili', 'x'];
const installed = (id) => !PLATFORM_APPS.includes(id) || INSTALLED.includes(id);
// 手機不在身上時，只剩「自己的資料」能看
const usable = (id) => !G.away || LIFE_APPS.includes(id);
const APPINFO = {
  msg: { name: '訊息', bg: '#3fae6a', icon: 'message' }, shop: { name: '網購', bg: '#e8803a', icon: 'cart' },
  album: { name: '相簿', bg: '#8f6fd0', icon: 'image' }, store: { name: '應用商店', bg: '#3b7fd6', icon: 'store' },
  contacts: { name: '通訊錄', bg: '#4a5a86', icon: 'users' }, contract: { name: '合約', bg: '#86566a', icon: 'file' },
  bank: { name: '銀行', bg: '#2f7a70', icon: 'wallet' }, calendar: { name: '行事曆', bg: '#a8495a', icon: 'calendar' },
  work: { name: '工作', bg: '#7a6438', icon: 'briefcase' }, courses: { name: '課程', bg: '#4f6e3c', icon: 'book' },
  xhs: { name: '小紅書', bg: '#e63e5c', glyph: '紅' }, douyin: { name: '抖音', bg: '#111018', icon: 'music', fg: '#35e0da' },
  bili: { name: 'B站', bg: '#fb7299', glyph: 'B' }, x: { name: 'X', bg: '#000', glyph: 'X' },
  of: { name: 'OnlyFans', bg: '#0f9fe0', glyph: 'OF' }, tg: { name: 'Telegram', bg: '#2f8fd0', icon: 'arrowRight' },
  yedie: { name: '夜蝶', bg: '#5b2f9e', glyph: '蝶' },
};

/* ---------- 對話 ---------- */
const THREADS = {
  zhou: { pf: 'msg', name: '周以寧', color: '#3d6a8a', msgs: [{ me: true, text: '冰箱那瓶牛奶我喝掉了' }, { text: '可以啊，算你幫我清庫存' }], unread: 1, pending: true,
    replies: [['你晚上回不回來吃飯', '我煮多了，不回來我就裝便當'], ['好喔', '那熱水器今晚我先用', '你回來小聲點就好'], ['在追劇', '（貼圖：裹著毯子的貓）']] },
  wan: { pf: 'msg', name: '晚晚不睡', color: '#8a4b7a', msgs: [{ text: '明天來我直播間當嘉賓嗎' }, { me: true, text: '幾點？' }, { text: '九點，老地方' }], unread: 0, replies: [['好耶', '那我預告掛你名字了？'], ['（已讀）']] },
  luchi: { pf: 'msg', name: '陸遲', color: '#4a4f8f', msgs: [{ text: '上次的返圖收到了嗎' }, { me: true, text: '收到了，很好看' }], unread: 0, replies: [['那就好', '下次光好的時候再約']] },
  dyluchi: { pf: 'douyin', name: '陸遲', color: '#4a4f8f', msgs: [], unread: 0, replies: [['今天還播嗎', '上週那首欠著呢'], ['好', '我等你']] },
  xhsyou: { pf: 'xhs', name: '品牌合作小Q', color: '#96566a', msgs: [], unread: 0, replies: [['寶子你好呀～看了你的主頁很喜歡', '有一款香氛想寄給你體驗，方便聊聊嗎'], ['地址和稿費我們細說～']] },
};
const listeners = [];
const unreadOfApp = (id) => Object.values(THREADS).filter((t) => t.pf === id).reduce((n, t) => n + t.unread, 0);
const NOTI = {};
/* ---------- 生活資料（欄位照現有面板） ---------- */
const LIFE = {
  bills: [{ name: '房租分攤', amount: 1200, due: '明天', paid: false }, { name: '手機話費', amount: 59, due: '下週一', paid: false, later: true }],
  // 固定收入：平台訂閱由引擎照粉絲結算；custom 是 AI 依正文建立的（玩家可以改、可以結束）
  subs: [
    { name: 'OnlyFans 訂閱', price: 60, people: 9, next: '週一' },
    { name: 'B 站大航海（艦長）', price: 138, people: 3, next: '週一' },
    { name: 'X 訂閱', price: 18, people: 23, next: '週一' },
    { name: 'Telegram 收費群', price: 50, people: 12, next: '1 月 1 日', every: '每月', custom: true },
  ],
  debts: [{ who: '周以寧', amount: 300, note: '上個月借的生活費' }],
  expenses: [['房租分攤', '¥1,200 每月'], ['手機話費', '¥59 每月'], ['生活檔次', '節省（每月 ¥900）']],
  ledger: [['打賞', '+¥38', '昨天・直播'], ['便利店', '−¥23', '昨天・飲食'], ['排班薪水', '+¥320', '週二・收入'], ['地鐵', '−¥6', '週二・交通']],
  offer: { title: '主播經紀合約', party: '星河傳媒', until: '第 6 天', position: '簽約主播', state: 'wait',
    clauses: [['薪酬', '保底每月 ¥4,000，打賞公司分五成。'], ['義務', '每月直播滿 120 小時，未滿則保底不發。'], ['帳號', '以公司資料註冊的帳號歸公司所有。']], folded: 2 },
  active: { title: '房屋轉租協議', party: '周以寧', position: '', clauses: [['租金', '每月 ¥1,200，每月 5 日前付。'], ['解約', '搬走前兩週告知，押金 ¥1,200 退還。']] },
  calendar: [['今天', '23:00', '追更新的劇（和周以寧）'], ['明天', '21:00', '晚晚直播間當嘉賓'], ['週六', '14:00', '舞蹈課'], ['週六', '19:00', '約拍返圖（陸遲）'], ['1 月 10 日', '', '發薪日（工作室助理）']],
};
const PEOPLEBOOK = [
  { key: 'zhou', name: '周以寧', color: '#3d6a8a', note: '室友・24 歲', affinity: 46, trust: 38, attitude: '覺得你作息很亂，但願意幫你留飯。', why: ['欠她 ¥300'] },
  { key: 'luchi', name: '陸遲', color: '#4a4f8f', note: '攝影師・27 歲', affinity: 31, trust: 22, attitude: '把你當成想長期合作的模特。', why: [] },
  { key: 'wan', name: '晚晚不睡', color: '#8a4b7a', note: '同行主播・25 歲', affinity: 18, trust: 4, attitude: '', why: [] },
  { key: null, name: '喬安', color: '#8f3f63', note: '服裝店員・26 歲', affinity: 6, trust: 0, attitude: '', why: [] },
];
const billsDue = () => LIFE.bills.filter((b) => !b.paid && !b.later).length;
const lifeBadge = (id) => (id === 'bank' ? billsDue() : id === 'contract' ? (LIFE.offer.state === 'wait' ? 1 : 0) : 0);
const badgeOf = (id) => unreadOfApp(id) + (NOTI[id] || 0) + lifeBadge(id);
const totalBadge = () => Object.keys(APPINFO).reduce((n, id) => n + (installed(id) && usable(id) ? badgeOf(id) : 0), 0);
const last = (t) => t.msgs.at(-1)?.text ?? '';
const threadRow = (k) => { const t = THREADS[k]; return `<button class="trow" data-th="${k}">${av(t.name, t.color)}<span class="grow"><b>${t.name}</b><span>${t.pending ? '傳來訊息' : esc(last(t)) || '　'}</span></span>${t.unread ? `<em class="badge">${t.unread}</em>` : ''}</button>`; };
const chatForm = () => '<form class="cform"><input placeholder="傳訊息…" aria-label="訊息"><button class="primary">傳送</button></form>';

function paintThread(l) {
  const t = THREADS[l.key];
  l.list.innerHTML = `<div class="sysline">傳一句就是故事裡的一輪，回覆由那一輪正文寫</div>` + t.msgs.map((m) => `<div class="bubble ${m.me ? 'me' : ''}">${esc(m.text)}</div>`).join('')
    + (t.typing ? '<div class="bubble typing" aria-label="對方正在輸入"><i></i><i></i><i></i></div><div class="typing-say">對方正在輸入…</div>' : '');
  $('button', l.form).disabled = G.busy;
  l.list.scrollTop = l.list.scrollHeight;
}
function repaint() {
  for (let i = listeners.length - 1; i >= 0; i--) {
    if (!listeners[i].list.isConnected) listeners.splice(i, 1);
    else paintThread(listeners[i]);
  }
  refreshBadges();
}
function bindChat(list, form, key) {
  const t = THREADS[key];
  listeners.push({ list, form, key });
  form.onsubmit = (e) => {
    e.preventDefault();
    const v = $('input', form).value.trim();
    if (!v || G.busy) return;
    $('input', form).value = '';
    sendTurn(key, v);
  };
  t.unread = 0;
  repaint();
  // 有沒看的訊息：內容要到讀的這一輪才寫（11 章 §5.3）
  if (t.pending && !G.busy) sendTurn(key, null);
}
const threadVisible = (key) => G.open && listeners.some((l) => l.key === key && l.list.isConnected && l.list.closest('.app.on'));

/* ---------- 一輪：手機訊息與正文並行 ---------- */
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function storyEntry(input) {
  const e = h(`<article class="entry">${input ? `<p class="input">${ic('right', 13)}${esc(input)}</p>` : ''}<div class="sbody"></div><p class="stage"><span class="spinner"></span>寫正文…</p></article>`);
  $('#entries').append(e);
  scrollStory();
  return e;
}
const scrollStory = () => { const s = $('.story-main'); s.scrollTop = s.scrollHeight; };
async function typeInto(p, text) {
  for (let i = 2; i < text.length + 2; i += 2) { p.textContent = text.slice(0, i); scrollStory(); await wait(35); }
}
function record(entry, tags, text) {
  $('.stage', entry)?.remove();
  entry.append(h(`<footer class="meta">${ic('bookmark', 12)} ${dayStr()}・住處 ${tags}<div>${text}</div></footer>`));
  $('#lastrec').textContent = text;
  scrollStory();
}
async function sendTurn(key, text) {
  const t = THREADS[key];
  if (G.busy) return;
  G.busy = true;
  G.scene = key;
  const chip = takeChip();
  if (text) t.msgs.push({ me: true, text });
  t.pending = false;
  t.typing = true;
  repaint();
  paintInput();
  const entry = storyEntry([chip, text || `看手機上${t.name}傳來的訊息`].filter(Boolean).join('　'));
  await wait(1500);
  const lines = t.replies.length > 1 ? t.replies.shift() : t.replies[0];
  for (const line of lines) {
    const p = h('<p></p>');
    $('.sbody', entry).append(p);
    await typeInto(p, `${t.name}：${line}`);
    t.msgs.push({ text: line });
    repaint();
    await wait(450);
  }
  const invited = t.invite;
  t.invite = false;
  if (invited) G.invite = true;
  t.typing = false;
  G.busy = false;
  G.min += 5;
  record(entry, `<span class="chip">#${t.name}</span><span class="chip scene">手機訊息・${t.name}</span>`, text ? `傳訊息給${t.name}，${t.name}回了話。` : `看了${t.name}傳來的訊息。`);
  if (invited) notify({ app: 'store', title: '夜蝶可以下載了', text: '記下了晚晚給的邀請碼', n: 0, go: () => openApp('store') });
  else if (!threadVisible(key)) notify({ app: t.pf, title: t.name, text: lines.at(-1), n: 0, go: () => openThread(key) });
  repaint();
  paintInput();
  paintClock();
}

/* ---------- 通知 ---------- */
function notify({ app, title, text, n = 1, go }) {
  if (!installed(app) || !usable(app)) return;
  if (G.open && G.cur === app && n) return;
  NOTI[app] = (NOTI[app] || 0) + n;
  refreshBadges();
  $$('.heads').forEach((x) => x.remove());
  const a = APPINFO[app];
  const el = h(`<button class="heads ${G.open ? 'in' : 'out'}">${appIcon(app, 30)}<span><b>${esc(a.name)}・${esc(title)}</b><span>${esc(text)}</span></span></button>`);
  el.onclick = () => { el.remove(); go(); };
  (G.open ? $('.phone') : document.body).append(el);
  setTimeout(() => el.remove(), 4500);
}

/* ---------- 手機外殼 ---------- */
const appIcon = (id, size = 50) => { const a = APPINFO[id]; return `<span class="aico" style="width:${size}px;height:${size}px;background:${a.bg};color:${a.fg || '#fff'};font-size:${size * (a.glyph?.length > 1 ? 0.34 : 0.46)}px">${a.glyph ?? ic(a.icon, size * 0.55)}</span>`; };
const APPS = {};
const phoneEl = () => $('.phone');
function appOf(id) {
  if (!APPS[id]) {
    const el = h(`<div class="app" data-app="${id}" style="--pf:${PLATFORMS[id]?.color ?? 'var(--accent)'}"></div>`);
    $('.screen').append(el);
    APPS[id] = { el, tab: 'rec' };
  }
  return APPS[id];
}
const appVisible = (id) => G.open && G.cur === id;
// 在 App 裡開一頁：同名的頁換掉，不同名的疊上去（返回＝拿掉最上面那頁）
function page(id, inner, name) {
  const app = appOf(id).el;
  const el = h(`<div class="page" data-page="${name}">${inner}</div>`);
  if (name === 'feed') app.replaceChildren(el);
  else if (app.lastElementChild?.dataset.page === name) app.lastElementChild.replaceWith(el);
  else app.append(el);
  return el;
}
const phone = (inner, { name } = {}) => page(S.pf, inner, name);
const topPage = () => appOf(G.cur).el.lastElementChild;
const pop = () => { const a = appOf(G.cur).el; if (a.children.length > 1) a.lastElementChild.remove(); };
const popRoot = () => { const a = appOf(G.cur).el; while (a.children.length > 1) a.lastElementChild.remove(); };
const popTo = (el) => { while (el.nextSibling) el.nextSibling.remove(); };

function addScroll(n) { G.scroll += n; }
function takeChip() {
  const c = G.chip ? `（滑手機 ${G.chip} 分鐘）` : '';
  if (G.chip) { G.min += G.chip; G.chip = 0; paintClock(); paintInput(); }
  return c;
}
// 滑手機與拍照的時間，收起手機時一起算
function settleScroll() {
  if (G.scroll) { G.chip += G.scroll; G.scroll = 0; paintInput(); }
}

/* ---------- 在手機裡按的按鈕：排進下一輪 ---------- */
function enqueue(item) {
  G.queue.push(item);
  paintQueue();
}
const queued = (key) => G.queue.some((q) => q.key === key);
function paintQueue() {
  const bar = $('.qbar');
  bar.hidden = !G.queue.length;
  bar.innerHTML = G.queue.length ? `<span class="grow">已排 ${G.queue.length} 件：${G.queue.map((q) => q.label).join('、')}</span><button class="ghost" data-qx>取消</button><button class="primary" data-qgo>送出</button>` : '';
  $('[data-qx]', bar)?.addEventListener('click', () => { G.queue.splice(0).forEach((q) => q.undo?.()); paintQueue(); paintInput(); repaintLife(); });
  $('[data-qgo]', bar)?.addEventListener('click', () => ordinaryTurn(''));
  paintInput();
}
function repaintLife() {
  if (G.cur && LIFE_APPS.includes(G.cur)) { popRoot(); SYSTEM[G.cur](); }
}
async function ordinaryTurn(v) {
  if (G.busy) return;
  G.busy = true;
  G.scene = null;
  const items = G.queue.splice(0);
  paintQueue();
  const chip = takeChip();
  const e = storyEntry([chip, ...items.map((q) => q.label), v].filter(Boolean).join('　'));
  await wait(700);
  const text = items.map((q) => q.text).join('') || '你把手機扣在床單上，伸了個懶腰。隔壁的電話好像講完了，屋子裡只剩雨水沿著窗框滴落的聲音。';
  const p = h('<p></p>');
  $('.sbody', e).append(p);
  await typeInto(p, text);
  G.busy = false;
  G.min += items.reduce((n, q) => n + (q.minutes || 0), 0) || 5;
  items.forEach((q) => q.run?.());
  record(e, '', items.length ? `${items.map((q) => q.label).join('、')}。` : '在房間裡歇了一會。');
  paintClock();
  refreshBadges();
  repaintLife();
}
function openApp(id, from) {
  openPhone();
  if (!usable(id)) return toast($('.home'), '手機不在身上，現在用不了');
  const app = appOf(id);
  G.cur = id;
  if (PLATFORMS[id]) { S.pf = id; G.scroll += 5; }
  NOTI[id] = 0;
  $$('.app').forEach((a) => a.classList.toggle('on', a === app.el));
  $('.home').classList.add('under');
  // 生活資料每次打開都重畫（帳單、合約會變）；其他 App 停在原來的地方
  if (LIFE_APPS.includes(id) || id === 'store' || !app.el.children.length) SYSTEM[id] ? SYSTEM[id]() : feed();
  if (from) {
    const s = $('.screen').getBoundingClientRect(), r = from.getBoundingClientRect();
    app.el.style.transformOrigin = `${r.x + r.width / 2 - s.x}px ${r.y + r.height / 2 - s.y}px`;
  }
  app.el.animate([{ transform: 'scale(.2)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], { duration: 240, easing: 'cubic-bezier(.2,.8,.3,1)' });
  refreshBadges();
}
function goHome() {
  G.cur = null;
  $$('.app').forEach((a) => a.classList.remove('on'));
  $('.home').classList.remove('under');
  paintHome();
}
// 返回：先關底部彈出的面板，再退一頁，最外層就回桌面
function goBack() {
  if (!G.cur) return closePhone();
  const top = topPage();
  if ($('.sheet', top)) return closeSheet(top);
  const b = $('[data-back]', top);
  if (b) return b.click();
  goHome();
}
function openPhone() {
  if (G.open) return;
  G.open = true;
  phoneEl().classList.add('open');
  $('#game').classList.add('phone-open');
  $$('.heads.out').forEach((x) => x.remove());
}
function closePhone() {
  settleScroll();
  G.open = false;
  phoneEl().classList.remove('open');
  $('#game').classList.remove('phone-open');
}
function paintHome() {
  const icon = (id) => `<button class="hicon ${usable(id) ? '' : 'off'}" data-open="${id}">${appIcon(id)}<span>${APPINFO[id].name}</span>${usable(id) && badgeOf(id) ? `<em class="badge">${badgeOf(id)}</em>` : ''}</button>`;
  const group = (title, ids) => `<h6>${title}</h6><div class="hgrid">${ids.map(icon).join('')}</div>`;
  $('.home').innerHTML = `<div class="clock"><b>${timeStr()}</b><span>${G.away ? '手機不在身上：只能看自己的資料' : '12 月 18 日・週四・滬海 14°'}</span></div>
    <div class="groups">${group('平台', PLATFORM_APPS.filter(installed))}${group('生活', LIFE_APPS)}</div><div class="dock">${['msg', 'album', 'shop', 'store'].map(icon).join('')}</div>`;
  $$('[data-open]', $('.home')).forEach((b) => (b.onclick = () => openApp(b.dataset.open, b)));
}
function refreshBadges() {
  const n = totalBadge();
  $$('[data-total]').forEach((b) => { b.textContent = n; b.hidden = !n; });
  const sum = Object.keys(APPINFO).filter((id) => installed(id) && usable(id) && badgeOf(id)).map((id) => `${APPINFO[id].name} ${badgeOf(id)}`).join('・');
  $('#phonesum').textContent = G.away ? '不在身上・仍可查自己的資料' : sum || '沒有新通知';
  paintHome();
}
function paintClock() {
  $$('[data-time]').forEach((x) => (x.textContent = timeStr()));
  $('#gtime').textContent = dayStr();
  $('#money').textContent = '¥' + num(G.wallet);
  paintHome();
}
function install(id, open) {
  if (!installed(id)) INSTALLED.push(id);
  paintHome();
  if (open) { goHome(); notify({ app: id, title: '已安裝', text: '點一下打開', n: 0, go: () => openApp(id) }); }
}
function setAway(v) {
  G.away = v;
  goHome();
  $$('.app').forEach((a) => a.replaceChildren());
  phoneEl().classList.toggle('away', v);
  $$('.heads').forEach((x) => x.remove());
  refreshBadges();
}

/* ---------- 系統 App ---------- */
const head = (title, right = '<i></i>', back = false) => `<div class="apphead"><div class="subhead">${back ? '<button class="ghost" data-back aria-label="返回">‹</button>' : '<button class="ghost" data-up aria-label="返回">‹</button>'}<span>${title}</span>${right}</div></div>`;
// 一層清單、點進去一層細節
const listPage = (id, title, body) => page(id, `${head(title)}<div class="body">${body}</div>`, 'feed');
function detailPage(id, title, body) {
  const el = page(id, `${head(title, '<i></i>', true)}<div class="body">${body}</div>`, 'view');
  $('[data-back]', el).onclick = () => { pop(); SYSTEM[id](); refreshBadges(); };
  return el;
}
const row = (label, value, sub = '', attr = '', cls = '') => `<${attr ? 'button' : 'div'} class="lrow ${cls}" ${attr}><span class="grow"><b>${label}</b>${sub ? `<span>${sub}</span>` : ''}</span><em>${value}</em>${attr ? ic('right', 14) : ''}</${attr ? 'button' : 'div'}>`;
const sec = (title, rows) => `<div class="box lbox"><h5>${title}</h5>${rows}</div>`;
const off = () => (G.away ? 'disabled' : '');
const meter = (label, v) => `<div class="meter"><span>${label}</span><i><b style="width:${(v + 100) / 2}%"></b></i><em>${v}</em></div>`;

const SYSTEM = {
  contacts() {
    const el = listPage('contacts', '通訊錄', PEOPLEBOOK.map((p, i) => `<button class="trow" data-p="${i}">${av(p.name, p.color)}<span class="grow"><b>${p.name}</b><span>${p.note}</span></span>${ic('right', 14)}</button>`).join(''));
    $$('[data-p]', el).forEach((b) => (b.onclick = () => {
      const p = PEOPLEBOOK[+b.dataset.p];
      const v = detailPage('contacts', p.name, `<div class="person">${av(p.name, p.color)}<b>${p.name}</b><span class="xs muted">${p.note}</span></div>
        ${sec('關係', meter('好感', p.affinity) + meter('信任', p.trust))}
        ${sec('對方怎麼看你', `<p class="${p.attitude ? '' : 'muted'}">${p.attitude || '還不清楚'}</p>`)}
        ${p.why.length ? sec('把柄與人情', p.why.map((w) => `<p>${w}</p>`).join('')) : ''}
        ${p.key ? `<div class="pad"><button class="primary" style="width:100%" data-say ${off()}>${ic('message', 14)}傳訊息</button></div>` : '<div class="sysline">還沒有聯絡方式</div>'}`);
      $('[data-say]', v)?.addEventListener('click', () => openThread(p.key));
    }));
  },
  contract() {
    const o = LIFE.offer, a = LIFE.active;
    const state = { wait: `到${o.until}`, signed: '生效中', refused: '已回絕' }[o.state];
    const el = listPage('contract', '合約',
      sec(o.state === 'wait' ? '等你回覆' : '邀約', row(o.title, state, o.party, 'data-c="offer"', o.state === 'wait' ? 'warn' : '')) +
      sec('生效中', row(a.title, '', a.party, 'data-c="active"') + (o.state === 'signed' ? row(o.title, '', o.party, 'data-c="offer"') : '')));
    $$('[data-c]', el).forEach((b) => (b.onclick = () => {
      const isOffer = b.dataset.c === 'offer', c = isOffer ? o : a;
      const v = detailPage('contract', c.title, `<div class="pad small muted">${c.party}${c.position ? '・職位：' + c.position : ''}${isOffer && o.state === 'wait' ? `・到${o.until}` : ''}</div>
        ${sec('條款', c.clauses.map(([t, x], i) => `<div class="clause"><b>${i + 1}・${t}</b><p>${x}</p></div>`).join('') + (c.folded ? `<p class="muted small">附件：還有 ${c.folded} 條沒細讀</p>` : ''))}
        ${isOffer && o.state === 'wait' ? `<div class="pad" data-act><div class="opt"><button class="primary" data-sign ${off()}>簽約</button><button data-no ${off()}>回絕</button></div><div class="xs muted">簽約要你親自確認；故事不會替你簽。</div></div>` : ''}`);
      const later = (label, state, text) => enqueue({ key: 'offer', label, text, run: () => { o.state = state; }, undo: () => {} });
      const done = () => { pop(); SYSTEM.contract(); toast(topPage(), '排進下一輪了'); };
      if (queued('offer')) { $$('[data-sign],[data-no]', v).forEach((x) => (x.disabled = true)); }
      $('[data-sign]', v)?.addEventListener('click', () => {
        $('[data-act]', v).innerHTML = `<div class="confirm"><b>確定要簽「${o.title}」？</b><div class="small muted">每月直播滿 120 小時；帳號歸公司。</div><div class="r"><button class="primary" data-yes>確定簽</button><button data-back2>再看看</button></div></div>`;
        $('[data-yes]', v).onclick = () => { later(`簽「${o.title}」`, 'signed', '你在合約最後一頁簽下名字，按了送出。'); done(); };
        $('[data-back2]', v).onclick = () => { pop(); SYSTEM.contract(); };
      });
      $('[data-no]', v)?.addEventListener('click', () => { later(`回絕「${o.title}」`, 'refused', '你回了一句「我再想想，這次先不簽」。'); done(); });
    }));
  },
  bank() {
    const due = LIFE.bills.filter((b) => !b.paid);
    const el = listPage('bank', '銀行',
      `<div class="balance"><span>帳戶餘額</span><b>¥${num(G.wallet)}</b></div>` +
      sec('帳單', due.map((b) => row(b.name, '¥' + num(b.amount), `${b.due}到期`, `data-bill="${LIFE.bills.indexOf(b)}"`, b.later ? '' : 'warn')).join('') || '<p class="muted small">沒有要付的</p>') +
      sec('固定收入', LIFE.subs.map((s, i) => row(s.name, `¥${num(s.price)} × ${s.people} 人`, `${s.every || '每週'}・下次入帳 ${s.next}`, s.custom ? `data-sub="${i}"` : '')).join('') + row('工作室助理', '已累積 ¥2,310', '下個月 10 日發薪')) +
      sec('其他', row('欠款', '¥' + num(LIFE.debts.reduce((s, d) => s + d.amount, 0)), '', 'data-go="debt"') + row('固定支出', `${LIFE.expenses.length} 項`, '', 'data-go="exp"') + row('收支流水', `${LIFE.ledger.length} 筆`, '', 'data-go="ledger"')));
    $$('[data-bill]', el).forEach((b) => (b.onclick = () => {
      const bill = LIFE.bills[+b.dataset.bill];
      const v = detailPage('bank', bill.name, `<div class="balance"><span>${bill.due}到期</span><b>¥${num(bill.amount)}</b></div><div class="pad"><button class="primary" style="width:100%" data-pay ${off()}>付清</button></div>`);
      const btn = $('[data-pay]', v);
      if (queued(bill.name)) { btn.disabled = true; btn.textContent = '已排，下一輪付'; }
      btn.onclick = () => {
        enqueue({ key: bill.name, label: `付清${bill.name}`, text: `你把${bill.name} ¥${num(bill.amount)} 轉了出去。`, run: () => { bill.paid = true; G.wallet -= bill.amount; LIFE.ledger.unshift([bill.name, `−¥${num(bill.amount)}`, '今天・帳單']); } });
        pop(); SYSTEM.bank(); toast(topPage(), '排進下一輪了');
      };
    }));
    $$('[data-sub]', el).forEach((b) => (b.onclick = () => {
      const s = LIFE.subs[+b.dataset.sub];
      const v = detailPage('bank', s.name, `<div class="balance"><span>${s.every}收入・下次入帳 ${s.next}</span><b>¥${num(s.price * s.people)}</b></div>
        <form class="pad subform"><label class="lbl">每人多少（元）<input type="number" name="price" min="1" value="${s.price}"></label><label class="lbl">人數<input type="number" name="people" min="0" value="${s.people}"></label>
        <button class="primary">儲存</button><button type="button" class="danger-text" data-end-sub>結束這筆收入</button><div class="xs muted">這筆是照故事內容記下的；改這裡是直接改資料，不花時間。</div></form>`);
      $('form', v).onsubmit = (e) => {
        e.preventDefault();
        s.price = Math.max(1, +e.target.price.value || s.price);
        s.people = Math.max(0, +e.target.people.value || 0);
        pop(); SYSTEM.bank(); toast(topPage(), '已更新');
      };
      $('[data-end-sub]', v).onclick = () => { LIFE.subs.splice(LIFE.subs.indexOf(s), 1); pop(); SYSTEM.bank(); toast(topPage(), `${s.name}已結束`); };
    }));
    $$('[data-go]', el).forEach((b) => (b.onclick = () => {
      const k = b.dataset.go;
      if (k === 'debt') detailPage('bank', '欠款', sec('欠誰', LIFE.debts.map((d) => row(d.who, '¥' + num(d.amount), d.note)).join('')));
      else if (k === 'exp') detailPage('bank', '固定支出', sec('每月', LIFE.expenses.map(([n, x]) => row(n, x)).join('')));
      else detailPage('bank', '收支流水', sec('最近', LIFE.ledger.map(([n, x, s]) => row(n, x, s)).join('')));
    }));
  },
  calendar() {
    const days = [...new Set(LIFE.calendar.map((c) => c[0]))];
    listPage('calendar', '行事曆', days.map((d) => sec(d, LIFE.calendar.filter((c) => c[0] === d).map(([, t, x]) => row(x, t)).join(''))).join(''));
  },
  work() {
    const signed = LIFE.offer.state === 'signed';
    const el = listPage('work', '工作', sec('咖啡店店員・四季商場', row('時薪', '¥32') + row('一班', '4 小時', '精力約 −20') + row('本月', '¥1,280', '40 小時') + `<div class="opt" style="margin:8px 0 2px"><button class="primary" data-shift ${off()}>上班</button></div>`) + (signed ? sec('簽約主播・星河傳媒', row('分成', '五成') + row('本月', '0 / 120 小時')) : ''));
    const b = $('[data-shift]', el);
    if (queued('shift')) { b.disabled = true; b.textContent = '已排'; }
    b.onclick = () => { enqueue({ key: 'shift', label: '上班（咖啡店）', minutes: 240, text: '你換好衣服去四季商場，在吧台後面站了四個小時。這一班的 ¥128 記進薪水，下個月 10 日一起發。', run: () => {  } }); SYSTEM.work(); };
  },
  courses() {
    listPage('courses', '課程', sec('舞蹈基礎', row('時段', '週六 14:00') + row('出席', '2 / 3 次')) + sec('聲樂入門', row('狀態', '可報名', '週三 19:00')));
  },
  msg() {
    const keys = Object.keys(THREADS).filter((k) => THREADS[k].pf === 'msg');
    const el = listPage('msg', '訊息', '');
    el.repaint = () => {
      $('.body', el).innerHTML = keys.map(threadRow).join('');
      $$('[data-th]', el).forEach((r) => (r.onclick = () => openThread(r.dataset.th)));
    };
    el.repaint();
  },
  shop() {
    const items = [['room', '暖光檯燈', 89], ['studio', '桌面補光燈', 169], ['mirror', '針織開衫', 129], ['food', '速食宵夜組', 36]];
    const el = page('shop', `${head('網購', '<i class="xs" data-w></i>')}<div class="body"><div class="rooms">${items.map(([s, n, p]) => `<div class="card">${photo(s, { ratio: '1/1' })}<div class="t">${n}</div><div class="f"><b class="grow">¥${p}</b><button class="small" data-buy="${p}" data-n="${n}">買</button></div></div>`).join('')}</div></div>`, 'feed');
    const w = () => ($('[data-w]', el).textContent = '¥' + num(G.wallet));
    w();
    $$('[data-buy]', el).forEach((b) => (b.onclick = () => {
      const price = +b.dataset.buy, n = b.dataset.n;
      enqueue({ label: `買${n}`, text: `你下單了${n}。`, run: () => { G.wallet -= price; LIFE.ledger.unshift([n, `−¥${num(price)}`, '今天・網購']); }, undo: () => { b.textContent = '買'; b.disabled = false; } });
      b.textContent = '已排';
      b.disabled = true;
    }));
  },
  album() {
    const el = page('album', `${head('相簿', '<button class="ghost small" data-shoot>拍一張</button>')}<div class="body pad"><div class="album">${ALBUM.map((x, i) => `<button class="cell" data-i="${i}">${photo(x.s, { q: x.q, tag: true })}</button>`).join('')}</div></div>`, 'feed');
    $('[data-shoot]', el).onclick = () => {
      ALBUM.unshift({ s: pick(['window', 'room', 'mirror']), q: pick(['糊', '普通', '普通', '出片', '出片', '神圖']), when: '剛剛・住處' });
      SYSTEM.album();
      toast(topPage(), `拍好了：${ALBUM[0].q}`);
      addScroll(5);
    };
    $$('[data-i]', el).forEach((b) => (b.onclick = () => {
      const i = +b.dataset.i, x = ALBUM[i];
      const v = page('album', `${head(x.when, '<i></i>', true)}<div class="body pad">${photo(x.s, { q: x.q, tag: true })}<div class="lbl" style="margin-top:12px">發到</div><div class="opt">${INSTALLED.filter((id) => PLATFORMS[id].feats.includes('post')).map((id) => `<button data-to="${id}">${PLATFORMS[id].name}</button>`).join('')}</div></div>`, 'view');
      $('[data-back]', v).onclick = () => pop();
      $$('[data-to]', v).forEach((t) => (t.onclick = () => { openApp(t.dataset.to); popRoot(); compose(2, i); }));
    }));
  },
  store() {
    const list = [['of', '付費訂閱的境外平台'], ['tg', '加密聊天與頻道'], ['x', '短訊與動態'], ['xhs', '生活方式社區'], ['douyin', '短影片'], ['bili', '影片與彈幕'], ['yedie', '直播']];
    const el = listPage('store', '應用商店', list.map(([id, d]) => `<div class="srow">${appIcon(id, 44)}<span class="grow"><b>${APPINFO[id].name}</b><span>${d}</span></span><button class="small" data-get="${id}" ${id === 'yedie' && !G.invite ? 'disabled' : ''}>${installed(id) ? '打開' : id === 'yedie' && !G.invite ? '需要邀請碼' : '下載'}</button></div>`).join(''));
    $$('[data-get]', el).forEach((b) => (b.onclick = () => {
      const id = b.dataset.get;
      if (installed(id)) return openApp(id);
      b.disabled = true;
      b.textContent = '下載中…';
      setTimeout(() => { install(id); b.disabled = false; b.textContent = '打開'; toast(el, `${APPINFO[id].name} 已放到桌面`); }, 1400);
    }));
  },
};
function openThread(key) {
  const t = THREADS[key];
  if (t.pf !== 'msg') { openApp(t.pf); return openThreadSheet(topPage(), key); }
  openApp('msg');
  popRoot();
  const el = page('msg', `${head(t.name, '<i></i>', true)}<div class="body chatbody"></div>${chatForm()}`, 'thread');
  $('[data-back]', el).onclick = () => { pop(); topPage().repaint(); };
  bindChat($('.chatbody', el), $('form', el), key);
}

/* ---------- 直播畫面收起、下播記一筆 ---------- */
function closeLive() {
  stopLive();
  $('#live').hidden = true;
  $('#live').innerHTML = '';
}
function liveRecord(name, segs, income) {
  G.min += segs * 30;
  G.wallet += Math.round(income);
  LIFE.ledger.unshift(['打賞', `+¥${num(income)}`, '今天・直播']);
  const e = storyEntry('');
  $('.sbody', e).append(h(`<p>你在${name}播了 ${segs * 30} 分鐘。關掉鏡頭，房間一下子安靜下來。</p>`));
  record(e, '<span class="chip scene">直播</span>', `${name}直播 ${segs} 段，打賞 ¥${num(income)}。`);
  paintClock();
}

/* ---------- 遊戲畫面 ---------- */
function paintInput() {
  const sc = G.scene && THREADS[G.scene];
  $('#banner').hidden = !sc;
  $('#banner').innerHTML = sc ? `${ic('play', 13)} 手機訊息中・${sc.name}` : '';
  $('#chips').innerHTML = `${sc ? '<button data-endsc>結束手機訊息</button>' : ''}${G.queue.map((q) => `<span class="chip">${q.label}</span>`).join('')}${G.chip ? `<span class="chip">${ic('phone', 12)} 滑手機 ${G.chip} 分鐘 <button data-x aria-label="拿掉">×</button></span>` : ''}`;
  $('[data-endsc]')?.addEventListener('click', () => { G.scene = null; paintInput(); });
  $('[data-x]')?.addEventListener('click', () => { G.chip = 0; paintInput(); });
  $('#say').placeholder = sc ? `傳訊息給${sc.name}（Enter 送出）` : '你想做什麼？（Enter 送出）';
}
function buildGame() {
  const tool = (i, n) => `<button class="ghost" title="${n}" aria-label="${n}">${ic(i, 16)}<span>${n}</span></button>`;
  document.body.append(h(`<div id="game">
    <header class="topbar"><b class="brand">魔都迷途</b><button class="on">遊戲</button><button>新遊戲</button><button>世界書</button><button>提示詞</button><span class="grow"></span>${tool('map', '地圖')}${tool('saves', '存讀檔')}${tool('settings', '設定')}</header>
    <main class="story-main"><div class="column"><nav class="tools">${tool('save', '快速存檔')}${tool('users', '人物')}${tool('shirt', '衣櫃')}${tool('backpack', '物品')}${tool('bookmark', '紀要')}<span class="grow"></span>
      <button class="tphone" data-phone aria-label="手機">${ic('phone', 16)}<span>手機</span><em class="badge" data-total></em></button></nav>
      <div id="banner" class="banner" hidden></div>
      <div id="entries">
        <article class="entry"><div class="sbody"><p>晚上九點多，出租屋只開了一盞床頭燈。周以寧在隔壁房間講電話，聲音隔著牆悶悶的。你靠在床頭，拇指無意識地轉著手機。</p><p>窗外的燈一格一格亮著，四季國際中心的招牌在雨後的空氣裡暈開一圈。明天沒有排班，你可以晚點睡。</p></div><footer class="meta">${ic('bookmark', 12)} 第 3 天（週四）21:40・住處<div>下班回到住處，周以寧在隔壁講電話。</div></footer></article>
      </div></div></main>
    <aside class="side">
      <div class="sc who">${av('林夏', '#8f2f68')}<span><b>林夏</b><span class="xs muted">　22 歲・她</span></span></div>
      <div class="sc"><div>${ic('clock', 14)} <span id="gtime">${dayStr()}</span></div><div class="place">${ic('map', 14)} 住處・次臥</div></div>
      <button class="sc money" data-bank>${ic('wallet', 14)} 錢<b id="money">¥${num(G.wallet)}</b></button>
      <button class="phonecard" data-phone><span class="mini">${ic('phone', 26)}<em class="badge" data-total></em></span><span class="grow"><b>手機</b><span id="phonesum"></span></span></button>
      <div class="sc"><h5>精力與狀態</h5><div class="meter"><span>精力</span><i><b style="width:62%"></b></i><em>62</em></div><div class="meter"><span>壓力</span><i><b style="width:35%"></b></i><em>35</em></div><span class="chip">有點睏</span></div>
      <div class="sc"><h5>在場</h5><div class="who">${av('周', '#3d6a8a')}<span>周以寧<span class="xs muted">　隔壁房間</span></span></div></div>
      <div class="sc"><h5>最近紀要</h5><div class="xs muted" id="lastrec">下班回到住處，周以寧在隔壁講電話。</div></div>
      <div class="sc tabsline"><span class="chip">${ic('heart', 12)}身體與療程</span><span class="chip">${ic('shirt', 12)}衣櫃</span><span class="chip">${ic('backpack', 12)}物品</span></div>
    </aside>
    <footer class="inputbar"><div class="column"><div id="chips"></div><form id="sayform"><textarea id="say" rows="2" aria-label="輸入"></textarea><button class="primary">${ic('arrowRight', 16)}送出</button></form></div></footer>
  </div>`));
  document.body.append(h(`<div class="phone" aria-label="手機"><div class="statusbar"><span data-time>${timeStr()}</span><button class="put" data-put aria-label="收起手機">${ic('down', 14)} 收起</button><span>5G・68%</span></div><div class="screen"><div class="home"></div></div><div class="qbar" hidden></div><div class="navbar"><button data-up aria-label="返回">‹ 返回</button><button class="homebar" aria-label="回桌面"><i></i></button><span></span></div></div>`));
  phoneEl().addEventListener('click', (e) => { if (e.target.closest('[data-up]')) goBack(); });
  document.body.append(h('<div id="live" hidden></div>'));
  $$('[data-phone]').forEach((b) => (b.onclick = () => (G.open ? closePhone() : openPhone())));
  $('[data-put]').onclick = closePhone;
  $('[data-bank]').onclick = () => openApp('bank');
  $('.homebar').onclick = () => (G.cur ? goHome() : closePhone());
  const say = async () => {
    const v = $('#say').value.trim();
    if (G.busy) return;
    if (G.scene) { if (v) { $('#say').value = ''; sendTurn(G.scene, v); } return; }
    $('#say').value = '';
    ordinaryTurn(v);
  };
  $('#sayform').onsubmit = (e) => { e.preventDefault(); say(); };
  $('#say').onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); say(); } };
}

/* ---------- 樣稿捷徑 ---------- */
function shortcuts() {
  const back = () => { closeLive(); if (G.away) setAway(false); };
  const goApp = (id) => () => { back(); openApp(id); popRoot(); };
  const list = [
    ['手機桌面', () => { back(); openPhone(); goHome(); }],
    ['小紅書', goApp('xhs')], ['抖音', goApp('douyin')],
    ['傳訊息給周以寧', () => { back(); openThread('zhou'); }],
    ['通訊錄', goApp('contacts')], ['合約', goApp('contract')], ['銀行', goApp('bank')],
    ['發文', () => { goApp('xhs')(); compose(); }],
    ['我的帳號', () => { goApp('xhs')(); me(); }],
    ['開播設定', () => { G.hasPC = true; goApp('douyin')(); setup(); }],
    ['開播設定（沒有電腦）', () => { G.hasPC = false; goApp('douyin')(); setup(); }],
    ['B 站直播（有人開艦長）', () => { goApp('bili')(); SET.pf = 'bili'; live(); }],
    ['開播（直播中）', () => { goApp('douyin')(); SET.pf = 'douyin'; live(); }],
    ['快速播結果', () => { goApp('douyin')(); SET.pf = 'douyin'; quick(); }],
    ['看別人直播', () => { goApp('douyin')(); watchLive(0); }],
    ['跳一則通知', () => { back(); closePhone(); THREADS.dyluchi.unread = 1; THREADS.dyluchi.pending = true; notify({ app: 'douyin', title: '陸遲', text: '傳來 1 則私訊', n: 0, go: () => openThread('dyluchi') }); }],
    ['收到夜蝶邀請', () => { back(); closePhone(); const t = THREADS.wan; t.unread = 1; t.pending = true; t.replies.unshift(['有個地方打賞高很多，叫夜蝶', '邀請碼 YD-0412，只給你，別外傳']); t.invite = true; notify({ app: 'msg', title: '晚晚不睡', text: '傳來 1 則訊息', n: 0, go: () => openThread('wan') }); }],
    ['手機不在身上（開／關）', () => { closeLive(); openPhone(); setAway(!G.away); }],
    ['重新開始', () => location.reload()],
  ];
  const box = h(`<div class="cuts"><button class="cuts-btn">樣稿捷徑</button><div class="cuts-list" hidden></div></div>`);
  const menu = $('.cuts-list', box);
  list.forEach(([n, f]) => { const b = h(`<button>${n}</button>`); b.onclick = () => { menu.hidden = true; f(); }; menu.append(b); });
  $('.cuts-btn', box).onclick = () => (menu.hidden = !menu.hidden);
  document.body.append(box);
}

buildGame();
paintHome();
paintInput();
refreshBadges();
shortcuts();
setTimeout(() => { if (THREADS.zhou.unread) notify({ app: 'msg', title: '周以寧', text: '傳來 1 則訊息', n: 0, go: () => openThread('zhou') }); }, 2500);
setTimeout(() => { const t = THREADS.xhsyou; t.unread = 1; t.pending = true; notify({ app: 'xhs', title: '私訊', text: '有一則陌生人私訊', n: 0, go: () => openThread('xhsyou') }); }, 60000);
