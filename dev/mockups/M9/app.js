/* 樣稿用的畫面邏輯。這裡的數字與節奏都是假的；正式版由引擎決定。 */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const stage = $('#stage');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ic = (n, s = 18) => `<svg class="ic" width="${s}" height="${s}" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[n]}"/></svg>`;
const num = (n) => (n >= 10000 ? (n / 10000).toFixed(1) + '萬' : Math.round(n).toLocaleString('en-US'));
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const h = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstChild; };

let timers = [];
const later = (f, ms) => { const id = setTimeout(f, ms); timers.push(id); return id; };
const every = (f, ms) => { const id = setInterval(f, ms); timers.push(id); return id; };
const clearAll = () => { timers.forEach((t) => { clearTimeout(t); clearInterval(t); }); timers = []; };

/* ---------- 畫面描述框：沒有生圖時的呈現 ---------- */
const PALETTE = {
  window: ['#f3b27a', '#6d3b63'], night: ['#141b45', '#4a2463'], cafe: ['#8a5a44', '#2c1b22'], mirror: ['#7b5a8c', '#241a35'],
  studio: ['#b14a86', '#1e1440'], rain: ['#456a86', '#171c2e'], sunset: ['#f08a5d', '#3a2350'], room: ['#c97a55', '#2b1830'],
  food: ['#a4552f', '#22121a'], dance: ['#5a8a86', '#1c1d33'],
};
function art(s) {
  const dots = (n, c, o) => Array.from({ length: n }, (_, i) => `<circle cx="${(i * 67 + 23) % 200}" cy="${(i * 41 + 17) % 150}" r="${3 + (i % 4) * 3}" fill="${c}" opacity="${o}"/>`).join('');
  // 人影：頭、頭髮、肩
  const who = (x, y, k = 1) => `<g transform="translate(${x} ${y}) scale(${k})" fill="#160d1f"><path d="M-27 4C-30-34 30-34 27 4C25 28 34 44 30 52L-30 52C-34 44-25 28-27 4Z" opacity=".92"/><ellipse cx="0" cy="4" rx="15" ry="19" fill="#3a2234"/><path d="M-52 120C-50 64-28 48-8 44L-6 24H6L8 44C28 48 50 64 52 120Z"/><path d="M-17-4C-8-6 4-10 9-18C12-8 16-4 18 2C20-30-22-30-17-4Z"/></g>`;
  const sc = {
    window: `<rect x="24" y="22" width="152" height="150" fill="#ffe3bd" opacity=".55"/><path d="M100 22V172M24 90H176" stroke="#7a4560" stroke-width="5"/>${who(118, 118, 1.1)}<path d="M24 22L-20 250H90L96 22Z" fill="#fff" opacity=".09"/>`,
    night: `${dots(22, '#ffd27a', .28)}<g fill="#0c0e24"><path d="M0 250V140H30V110H52V160H80V90H104V150H132V120H158V70H176V130H200V250Z"/></g><g fill="#ffd27a" opacity=".8">${Array.from({ length: 34 }, (_, i) => `<rect x="${(i * 29 + 7) % 196}" y="${150 + (i * 13) % 60}" width="3" height="4"/>`).join('')}</g>${who(70, 140, 1.05)}<path d="M0 214H200" stroke="#8b7ac0" stroke-width="4"/>`,
    cafe: `<rect x="0" y="0" width="200" height="120" fill="#ffd9a8" opacity=".25"/><ellipse cx="100" cy="185" rx="95" ry="32" fill="#5b3526"/><ellipse cx="100" cy="174" rx="48" ry="17" fill="#e9dcd0"/><path d="M54 174C58 214 142 214 146 174" fill="#e9dcd0"/><ellipse cx="100" cy="174" rx="38" ry="12" fill="#a8714c"/><path d="M100 182C82 170 90 164 100 170C110 164 118 170 100 182Z" fill="#f3e3d0"/><path d="M85 150C75 132 98 128 88 110M112 150C102 132 125 128 115 110" stroke="#fff" opacity=".35" stroke-width="3" fill="none"/>${dots(8, '#ffe2b0', .2)}`,
    mirror: `<rect x="34" y="18" width="132" height="220" rx="66" fill="#d9c3ee" opacity=".22" stroke="#e8d6ff" stroke-width="4"/>${who(100, 92, 1.15)}<rect x="90" y="86" width="24" height="40" rx="4" fill="#0e0a14" stroke="#b9a5d6" stroke-width="2"/><circle cx="96" cy="94" r="3" fill="#b9a5d6"/>`,
    studio: `<circle cx="100" cy="92" r="70" fill="none" stroke="#ffe9f6" stroke-width="10" opacity=".85"/><circle cx="100" cy="92" r="70" fill="none" stroke="#ff7fc0" stroke-width="22" opacity=".18"/>${who(100, 100, 1.15)}<rect x="126" y="130" width="20" height="34" rx="10" fill="#cfc3df"/><path d="M136 164L170 230" stroke="#7d6f94" stroke-width="5"/>${dots(9, '#7ee6f0', .18)}`,
    rain: `${dots(10, '#9fe0ff', .14)}<g stroke="#cfe6ff" opacity=".35">${Array.from({ length: 44 }, (_, i) => `<path d="M${(i * 37) % 210} ${(i * 53) % 220}l-5 16"/>`).join('')}</g>${who(100, 128)}<path d="M36 112C46 46 154 46 164 112Q148 100 132 112Q116 100 100 112Q84 100 68 112Q52 100 36 112Z" fill="#dff3ff" opacity=".32" stroke="#eaf8ff"/><g fill="#e8eef8" opacity=".45">${[0, 1, 2, 3, 4].map((i) => `<path d="M${i * 46 - 10} 250l12-30h22l-10 30z"/>`).join('')}</g>`,
    sunset: `<circle cx="140" cy="100" r="34" fill="#ffd98a"/><g fill="#2a1736"><path d="M0 250V165H45V150H70V178H130V142H150V170H200V250Z"/></g>${who(78, 118, 1.1)}<path d="M40 160Q10 180 4 214L45 200Z" fill="#160d1f"/>`,
    room: `<circle cx="158" cy="60" r="44" fill="#ffd59a" opacity=".3"/><path d="M140 62L150 36H168L178 62Z" fill="#ffe2b8"/><path d="M159 62V130" stroke="#6d4658" stroke-width="3"/><rect x="0" y="160" width="200" height="90" fill="#5d2f4c"/><g fill="#d98a9e"><rect x="12" y="135" width="52" height="40" rx="14"/><rect x="128" y="140" width="56" height="36" rx="14" opacity=".7"/></g>${who(92, 114)}<rect x="0" y="190" width="200" height="60" fill="#7a3d5e"/>`,
    food: `${dots(12, '#ffcf8a', .18)}<path d="M40 150H160L146 215Q100 232 54 215Z" fill="#e8ddcf"/><ellipse cx="100" cy="150" rx="60" ry="14" fill="#8a4a24"/><g fill="#e8b56a"><circle cx="78" cy="138" r="15"/><rect x="92" y="124" width="28" height="24" rx="6" fill="#f0e2c4"/><circle cx="130" cy="140" r="12" fill="#c98a4a"/></g><path d="M78 138L60 80M108 130L118 70" stroke="#c9a57a" stroke-width="3"/><path d="M80 110C66 90 96 80 82 56M126 116C112 96 142 86 128 62" stroke="#fff" opacity=".35" stroke-width="5" fill="none"/>`,
    dance: `<g stroke="#e8d9c0" opacity=".25">${[180, 196, 214, 234].map((y) => `<path d="M0 ${y}H200"/>`).join('')}</g><rect x="14" y="30" width="172" height="140" fill="#bfeee6" opacity=".12"/><g fill="#160d1f" stroke="#160d1f" stroke-linecap="round"><circle cx="108" cy="66" r="15"/><path d="M106 84Q96 120 100 140" stroke-width="24" fill="none"/><path d="M104 90L56 70M106 94L150 118L168 96" stroke-width="9" fill="none"/><path d="M100 138L72 172L78 212M102 138L140 160L172 152" stroke-width="12" fill="none"/><path d="M110 58Q140 50 150 74Q128 66 116 74Z"/></g>`,
  }[s];
  const [a, b] = PALETTE[s];
  return `<svg class="sc" viewBox="0 0 200 250" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="g-${s}" x1="0" y1="0" x2=".4" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="200" height="250" fill="url(#g-${s})"/>${sc}</svg>`;
}
const photo = (s, o = {}) => `<div class="ph ${o.q ? 'q-' + o.q : ''}" style="${o.ratio ? `aspect-ratio:${o.ratio}` : ''}" role="img" aria-label="${PHOTOS[s]}">${o.q && o.tag ? `<span class="qtag ${o.q}">${o.q}</span>` : ''}${art(s)}<div class="cap">${PHOTOS[s]}</div></div>`;
const av = (name, color) => `<span class="av" style="background:linear-gradient(135deg,${color || '#5a2a55'},#1d1430)">${esc(name.replace(/[@_]/g, '').slice(0, 1))}</span>`;

/* ---------- 尺度線 ---------- */
function gauge(pid, level, say = true) {
  const p = PLATFORMS[pid];
  if (p.warn == null) return `<div class="gauge-say">${p.name}沒有警告線和封禁線。${p.note || ''}</div>`;
  const w = p.warn, b = p.ban ?? 100;
  return `<div class="gauge"><span class="lab w" style="left:${w}%">警告線</span>${p.ban ? `<span class="lab b" style="left:${b}%">封禁線</span>` : ''}
    <div class="track"><i class="z1" style="width:${w}%"></i><i class="z2" style="width:${b - w}%"></i><i class="z3" style="width:${100 - b}%"></i></div>
    <span class="me" style="left:${level}%"></span></div>${say ? `<div class="gauge-say">${gaugeSay(pid, level)}</div>` : ''}`;
}
function gaugeSay(pid, lv) {
  const p = PLATFORMS[pid];
  if (p.warn == null) return '';
  if (p.ban && lv >= p.ban) return '過了封禁線：隨時可能整個帳號沒掉';
  if (lv >= p.warn) return '過了警告線：可能被下架、限流';
  return p.warn - lv < 8 ? '離警告線很近了' : '離警告線還有一段';
}

/* ---------- 外殼 ---------- */
const BEHIND = '<div class="behind"><div><p>晚上九點多，出租屋只開了一盞床頭燈。周以寧在隔壁房間講電話，聲音隔著牆悶悶的。你靠在床頭，拇指無意識地劃開手機。</p><p>窗外的燈一格一格亮著，四季國際中心的招牌在雨後的空氣裡暈開一圈。明天沒有排班，你可以晚點睡。</p></div></div>';
const S = { pf: 'xhs', tab: 'rec', level: 14, liked: new Set(), followed: new Set([0, 1, 2]), posted: null, standing: '正常' };

function phone(inner, { pf = S.pf } = {}) {
  stage.innerHTML = `${BEHIND}<div class="scrim"><div class="phone" style="--pf:${PLATFORMS[pf].color}">
    <div class="statusbar"><span>21:40</span><span>滬海・68%</span></div>${inner}</div></div>`;
  return $('.phone');
}
const botbar = (on) => `<div class="botbar">
  <button data-b="feed" class="${on === 'feed' ? 'on' : ''}">${ic('home', 20)}首頁</button>
  <button data-b="dm" class="${on === 'dm' ? 'on' : ''}">${ic('mail', 20)}私訊</button>
  ${PLATFORMS[S.pf].feats.includes('post') ? `<button class="plus" data-b="compose" aria-label="發布">${ic('plus', 20)}</button>` : ''}
  ${PLATFORMS[S.pf].feats.includes('live') ? `<button data-b="setup">${ic('play', 20)}開播</button>` : ''}
  <button data-b="me" class="${on === 'me' ? 'on' : ''}">${ic('user', 20)}我</button></div>`;
function bindBar(el) {
  $$('[data-b]', el).forEach((b) => (b.onclick = () => (b.dataset.b === 'dm' ? inbox(el) : go(b.dataset.b))));
}
function toast(el, text, ms = 2800) {
  $('.toast', el)?.remove();
  const t = h(`<div class="toast">${esc(text)}</div>`);
  el.append(t);
  later(() => t.remove(), ms);
}
function sheet(el, title, listHtml, foot = '', tall = false) {
  closeSheet(el);
  const m = h('<div class="sheet-mask"></div>');
  const s = h(`<div class="sheet ${tall ? 'tall' : ''}"><h4><span>${title}</span><button class="ghost" aria-label="關閉">${ic('close', 16)}</button></h4><div class="list">${listHtml}</div>${foot}</div>`);
  m.onclick = () => closeSheet(el);
  $('h4 button', s).onclick = () => closeSheet(el);
  el.append(m, s);
  return s;
}
const closeSheet = (el) => $$('.sheet,.sheet-mask', el).forEach((x) => x.remove());

/* ---------- 私訊 ---------- */
function inbox(el) {
  const rows = [[1, '你晚上回不回來吃飯', '1 則未讀'], [0, '明天來我直播間當嘉賓嗎', '昨天'], [5, '上次的返圖收到了嗎', '週日']];
  const s = sheet(el, `${PLATFORMS[S.pf].name}・私訊`, rows.map(([i, t, w]) => `<div class="cmt" data-i="${i}" style="cursor:pointer">${av(...PEOPLE[i])}<div class="grow"><b class="small">${PEOPLE[i][0]}</b><div class="n">${t}</div></div><span class="n">${w}</span></div>`).join(''), '', true);
  $$('[data-i]', s).forEach((r) => (r.onclick = () => dm(el, +r.dataset.i)));
}
function dm(el, i) {
  const s = sheet(el, `和 ${PEOPLE[i][0]} 的私訊`, '<div class="sysline">對方的回覆會寫在正文那一輪裡</div>', '<form><input placeholder="傳訊息…" aria-label="訊息"><button class="primary">傳送</button></form>', true);
  $('form', s).onsubmit = (e) => {
    e.preventDefault();
    const v = $('input', s).value.trim();
    if (!v) return;
    const list = $('.list', s);
    list.append(h(`<div class="bubble me">${esc(v)}</div>`));
    $('input', s).value = '';
    later(() => list.append(h('<div class="sysline">已傳出・關掉手機後，這一輪的正文寫她的回覆</div>')), 700);
  };
}

/* ---------- 留言 ---------- */
function comments(el, post) {
  const cm = (who, text) => `<div class="cmt">${av(who, pick(PEOPLE)[1])}<div class="grow"><div class="n">${esc(who)}</div>${esc(text)}</div><button class="ghost small muted" aria-label="讚">${ic('heart', 12)}</button></div>`;
  const s = sheet(el, `留言 ${num(post.cm)}`, [0, 1, 2, 3, 4, 5].map(() => cm(pick(PEOPLE)[0], pick(COMMENTS))).join(''), '<form><input placeholder="說點什麼…" aria-label="留言"><button class="primary">留言</button></form>');
  $('form', s).onsubmit = (e) => {
    e.preventDefault();
    const v = $('input', s).value.trim();
    if (!v) return;
    $('.list', s).prepend(h(cm('我（' + PLATFORMS[S.pf].handle + '）', v)));
    $('.list', s).scrollTop = 0;
    $('input', s).value = '';
    post.cm++;
  };
}

/* ---------- 資訊流 ---------- */
let serial = 0;
function makePosts(tab, n) {
  const pool = POSTS.filter((p) => (tab === 'follow' ? p.k === 'follow' || S.followed.has(p.a) : tab === 'city' ? p.k === 'city' : p.k !== 'follow'));
  return Array.from({ length: n }, () => {
    const k = serial++;
    const base = pool[k % pool.length];
    const round = Math.floor(k / pool.length);
    return { ...base, id: k, likes: 40 + ((k * 937) % 8800), cm: 3 + ((k * 53) % 240), sh: (k * 17) % 90, ago: round ? `${round + 1} 天前` : base.ago };
  });
}
function actBtns(p) {
  const liked = S.liked.has(p.id);
  return `<button data-a="like" class="${liked ? 'liked' : ''}" aria-label="讚">${ic('heart')}<span>${num(p.likes + (liked ? 1 : 0))}</span></button>
    <button data-a="cm" aria-label="留言">${ic('message')}<span>${num(p.cm)}</span></button>
    <button data-a="share" aria-label="轉發">${ic('redo')}<span>${num(p.sh)}</span></button>
    <button data-a="dm" aria-label="私訊">${ic('mail')}</button>`;
}
function bindPost(el, node, p) {
  node.querySelectorAll('[data-a]').forEach((b) => (b.onclick = (e) => {
    e.stopPropagation();
    const a = b.dataset.a;
    if (a === 'like') {
      S.liked.has(p.id) ? S.liked.delete(p.id) : S.liked.add(p.id);
      b.classList.toggle('liked');
      b.querySelector('span').textContent = num(p.likes + (S.liked.has(p.id) ? 1 : 0));
    } else if (a === 'cm') comments(el, p);
    else if (a === 'share') { p.sh++; b.querySelector('span').textContent = num(p.sh); toast(el, '已轉發到你的動態'); }
    else if (a === 'dm') dm(el, p.a);
    else if (a === 'fo') {
      S.followed.has(p.a) ? S.followed.delete(p.a) : S.followed.add(p.a);
      b.classList.toggle('on');
      b.textContent = S.followed.has(p.a) ? '已追蹤' : '追蹤';
    }
  }));
  if (p.effect) node.dataset.effect = p.effect[1];
}
const followBtn = (p) => `<button class="follow ${S.followed.has(p.a) ? 'on' : ''}" data-a="fo">${S.followed.has(p.a) ? '已追蹤' : '追蹤'}</button>`;
const tagline = (p) => `<span class="tags">${p.tag.map((t) => '#' + t).join(' ')}</span>`;

const RENDER = {
  xhs(p, el) {
    const [name, col] = PEOPLE[p.a];
    const ratio = ['3/4', '1/1', '4/5', '3/4', '5/4'][p.id % 5];
    const node = h(`<div class="card">${p.id % 7 === 5 ? `<div class="textcard">${p.t}</div>` : photo(p.s, { ratio })}<div class="t">${p.t}</div>
      <div class="f">${av(name, col)}<span class="grow">${name}</span><button data-a="like" class="${S.liked.has(p.id) ? 'liked' : ''}" aria-label="讚">${ic('heart', 13)}<span>${num(p.likes)}</span></button></div></div>`);
    bindPost(el, node, p);
    node.onclick = () => {
      const s = sheet(el, `<span class="who">${av(name, col)}<span class="n"><b>${name}</b><span class="xs muted">${p.ago}</span></span></span>`, `${photo(p.s)}<p>${p.t}</p>${tagline(p)}<div class="acts">${actBtns(p)}</div><p>${followBtn(p)}</p>`, '', true);
      bindPost(el, s.querySelector('.list'), p);
    };
    return node;
  },
  douyin(p, el) {
    const [name, col] = PEOPLE[p.a];
    const node = h(`<section class="reel">${photo(p.s)}<div class="scene">${PHOTOS[p.s]}</div>
      <div class="info"><b>@${name}</b> <span class="xs muted">${p.ago}</span><p>${p.t}</p>${tagline(p)}<div class="xs muted">${ic('music', 12)} 原聲 - ${name}</div></div>
      <div class="side"><span style="position:relative">${av(name, col)}</span>${followBtn(p)}${actBtns(p)}</div></section>`);
    bindPost(el, node, p);
    return node;
  },
  x(p, el) {
    const [name, col] = PEOPLE[p.a];
    const node = h(`<article class="tw">${av(name, col)}<div><div class="who"><b class="small">${name}</b><span class="xs muted">@${['wanwan', 'yining', 'zhiwei', 'ak_move', 'cz_soda', 'luchi', 'bzuo', 'luming', 'joan', 'hupiao3', 'peach', 'zhao'][p.a]}・${p.ago}</span><span class="grow"></span>${followBtn(p)}</div>
      <p>${p.t} ${tagline(p)}</p>${p.id % 3 === 0 ? photo(p.s) : ''}<div class="acts">${actBtns(p)}</div></div></article>`);
    bindPost(el, node, p);
    return node;
  },
  bili(p, el) {
    const [name, col] = PEOPLE[p.a];
    const node = h(`<article class="post"><div class="who">${av(name, col)}<span class="n grow"><b>${name}</b><span class="xs muted">${p.ago}・投稿了影片</span></span>${followBtn(p)}</div>
      <p>${p.t}</p><div style="position:relative"><span class="stats">${ic('play', 11)} ${num(p.likes * 9)}　彈幕 ${num(p.cm * 3)}</span>${photo(p.s)}</div><div class="acts">${actBtns(p)}</div></article>`);
    bindPost(el, node, p);
    return node;
  },
  of(p, el) {
    const [name, col] = PEOPLE[p.a];
    const lock = p.id % 2 === 0;
    const node = h(`<article class="post of"><div class="who">${av(name, col)}<span class="n grow"><b>${name}</b><span class="xs muted">${p.ago}</span></span>${followBtn(p)}</div>
      <p>${p.t}</p><div class="${lock ? 'locked' : ''}" style="position:relative">${photo(p.s)}${lock ? `<div class="lockbox">${ic('lock', 30)}<span class="small">付費內容</span><button>¥${38 + (p.id % 3) * 30} 解鎖</button></div>` : ''}</div><div class="acts">${actBtns(p)}</div></article>`);
    bindPost(el, node, p);
    $('.lockbox button', node)?.addEventListener('click', () => { $('.lockbox', node).remove(); node.querySelector('.locked').classList.remove('locked'); toast(el, '已解鎖，從錢包扣款'); });
    return node;
  },
};

function liveList(el, body) {
  const hosts = [[0, 'studio', '新麥試音中', 318], [3, 'dance', '扒舞到能跳為止', 1240], [5, 'window', '修圖閒聊房', 76], [8, 'mirror', '今晚試穿十套', 2860]];
  body.innerHTML = `<div class="rooms">${hosts.map(([a, s, t, v]) => `<div class="card" data-room="${a}" style="position:relative"><span class="onair"><i></i>直播中</span><span class="vcount">${ic('eye', 11)} ${num(v)}</span>${photo(s)}<div class="t">${t}</div><div class="f">${av(...PEOPLE[a])}<span class="grow">${PEOPLE[a][0]}</span></div></div>`).join('')}</div>`;
  $$('[data-room]', body).forEach((r) => (r.onclick = () => go('watch')));
}

function telegram(el, body) {
  body.innerHTML = [['滬海夜市場（頻道）', '【置頂】先付定金的一律當騙子', '22'], ['姐妹互助群', '白桃：今天那個客人你們接過嗎', '5'], ['未知聯絡人', '妹妹在嗎，有個高薪的工作', '1'], ['代收小助理', '匯率今天 7.1，要換的排隊', '']]
    .map(([n, t, u], i) => `<div class="tw">${av(n, PEOPLE[i + 3][1])}<div><div class="who"><b class="small grow">${n}</b>${u ? `<span class="chipn xs" style="color:var(--pf)">${u} 則</span>` : ''}</div><p class="small muted">${t}</p></div></div>`).join('') + '<div class="sysline">Telegram 只有私訊與群組</div>';
}

function feed() {
  const p = PLATFORMS[S.pf];
  const tabs = TABS.filter(([id]) => (id === 'live' ? p.feats.includes('live') : p.feats.includes('post')));
  if (!tabs.some(([id]) => id === S.tab)) S.tab = tabs.find(([id]) => id === 'rec')?.[0] ?? tabs[0]?.[0];
  const el = phone(`<div class="apphead"><div class="pfrow">${Object.entries(PLATFORMS).map(([id, x]) => `<button data-pf="${id}" class="${id === S.pf ? 'on' : ''}" style="--pf:${x.color}">${x.name}</button>`).join('')}</div>
    ${tabs.length ? `<div class="tabrow">${tabs.map(([id, n]) => `<button data-tab="${id}" class="${id === S.tab ? 'on' : ''}">${n}</button>`).join('')}</div>` : ''}</div>
    <div class="body ${S.pf === 'douyin' && S.tab !== 'live' ? 'snap' : ''}"></div>${botbar('feed')}`);
  bindBar(el);
  $$('[data-pf]', el).forEach((b) => (b.onclick = () => { S.pf = b.dataset.pf; clearAll(); feed(); }));
  $$('[data-tab]', el).forEach((b) => (b.onclick = () => { S.tab = b.dataset.tab; clearAll(); feed(); }));
  $('.pfrow .on', el).scrollIntoView({ inline: 'center', block: 'nearest' });
  const body = $('.body', el);
  if (S.pf === 'tg') return telegram(el, body);
  if (S.tab === 'live') return liveList(el, body);

  serial = 0;
  const kind = RENDER[S.pf] ? S.pf : 'x';
  let cols = [];
  if (kind === 'xhs') {
    const m = h('<div class="masonry"><div></div><div></div></div>');
    body.append(m);
    cols = [...m.children];
  }
  const sentinel = h('<div class="sentinel"></div>');
  const seen = new IntersectionObserver((es) => es.forEach((e) => {
    if (!e.isIntersecting || !e.target.dataset.effect) return;
    toast(el, e.target.dataset.effect);
    seen.unobserve(e.target);
  }), { root: body, threshold: 0.9 });
  const add = (n) => makePosts(S.tab, n).forEach((post) => {
    const node = RENDER[kind](post, el);
    if (cols.length) cols.reduce((a, b) => (a.offsetHeight <= b.offsetHeight ? a : b)).append(node);
    else body.insertBefore(node, sentinel.isConnected ? sentinel : null);
    if (node.dataset.effect) seen.observe(node);
  });
  body.append(sentinel);
  add(kind === 'douyin' ? 3 : 8);
  let loading = false, pages = 0;
  new IntersectionObserver((es) => {
    if (!es[0].isIntersecting || loading) return;
    loading = true;
    const sk = h(kind === 'xhs'
      ? '<div class="skwrap" style="grid-template-columns:1fr 1fr"><div class="sk" style="height:200px"></div><div class="sk" style="height:160px"></div></div>'
      : kind === 'douyin' ? '<section class="reel"><div class="sk" style="height:100%;border-radius:0"></div></section>'
      : '<div class="skwrap"><div class="sk" style="height:36px;width:55%"></div><div class="sk" style="height:14px"></div><div class="sk" style="height:150px"></div></div>');
    body.insertBefore(sk, sentinel);
    later(() => {
      sk.remove();
      add(kind === 'douyin' ? 3 : 6);
      loading = false;
      if (++pages === 2) toast(el, '滑了一陣子・時間過了 15 分鐘');
    }, 850);
  }, { root: body, rootMargin: '0px 0px 120px 0px' }).observe(sentinel);
}

/* ---------- 發文 ---------- */
function compose(step = 1, sel = 0) {
  if (!PLATFORMS[S.pf].feats.includes('post')) S.pf = 'xhs';
  const p = PLATFORMS[S.pf];
  const head = `<div class="apphead"><h4 style="margin:0;padding:8px 14px;display:flex;justify-content:space-between;align-items:center"><button class="ghost" data-back aria-label="返回">‹</button><span class="small">發到${p.name}・${p.handle}</span><span style="width:30px"></span></h4></div>`;
  const steps = `<div class="steps"><span class="${step === 1 ? 'on' : ''}">1 選照片</span>›<span class="${step === 2 ? 'on' : ''}">2 寫文案</span>›<span>3 發布</span></div>`;
  const a = ALBUM[sel];
  const el = phone(step === 1
    ? `${head}<div class="body pad">${steps}${photo(a.s, { q: a.q, tag: true, ratio: '5/4' })}<div class="xs muted" style="margin:4px 0 8px">${a.when}</div>
       <div class="album"><button class="cell shoot" data-shoot>${ic('image', 26)}<span class="small">拍一張</span></button>${ALBUM.map((x, i) => `<button class="cell ${i === sel ? 'on' : ''}" data-i="${i}">${photo(x.s, { q: x.q, tag: true })}</button>`).join('')}</div></div>
       <div class="cbar"><button class="primary grow" data-next>下一步</button></div>`
    : `${head}<div class="body pad compose">${steps}<div style="display:flex;gap:10px;align-items:flex-start"><div style="width:110px;flex:none">${photo(a.s, { q: a.q, tag: true })}</div><div class="small muted">${a.when}<br>${PHOTOS[a.s]}</div></div>
       <textarea rows="4" aria-label="文案" placeholder="寫點什麼…"></textarea><button class="small" data-ai>${ic('sparkles', 14)}幫我起個草稿</button>
       <div class="lbl" style="margin-top:14px">話題</div><div class="opt"><button class="on">#滬漂日常</button><button>#今日份好看</button><button>#直播預告</button></div></div>
       <div class="cbar"><button data-prev>上一步</button><button class="primary grow" data-pub>發布</button></div>`);
  $('[data-back]', el).onclick = () => go('feed');
  if (step === 1) {
    $$('[data-i]', el).forEach((b) => (b.onclick = () => compose(1, +b.dataset.i)));
    $('[data-next]', el).onclick = () => compose(2, sel);
    $('[data-shoot]', el).onclick = () => {
      const q = pick(['糊', '普通', '普通', '出片', '出片', '神圖']);
      ALBUM.unshift({ s: pick(['window', 'room', 'mirror']), q, when: '剛剛・住處' });
      compose(1, 0);
      toast($('.phone'), `拍好了：${q}。拍照花了 10 分鐘`);
    };
  } else {
    $('[data-prev]', el).onclick = () => compose(1, sel);
    $('[data-ai]', el).onclick = () => ($('textarea', el).value = '下午的光太好了，忍不住多拍了幾張。你們今天過得怎麼樣？');
    $$('.opt button', el).forEach((b) => (b.onclick = () => b.classList.toggle('on')));
    $('[data-pub]', el).onclick = () => { S.posted = { ...a, text: $('textarea', el).value.trim() || '下午的光剛剛好。' }; clearAll(); published(); };
  }
}

function published() {
  const p = PLATFORMS[S.pf], a = S.posted;
  const k = { 糊: 0.25, 普通: 0.6, 出片: 1.1, 神圖: 2.4 }[a.q];
  const target = { views: p.fans * 1.6 * k, likes: p.fans * 0.11 * k, fans: Math.round(p.fans * 0.006 * k * k) };
  const el = phone(`<div class="apphead"><h4 style="margin:0;padding:8px 14px;display:flex;justify-content:space-between"><button class="ghost" data-back aria-label="返回">‹</button><span class="small">已發布</span><span style="width:30px"></span></h4></div>
    <div class="body"><div class="pad">${photo(a.s, { q: a.q, ratio: '5/4' })}<p>${esc(a.text)}</p><div class="xs muted">剛剛・晚上 21:40 是大家都在滑手機的時候</div>
    <div class="big"><div><b data-n="views">0</b><span>瀏覽</span></div><div><b data-n="likes">0</b><span>讚</span></div><div><b data-n="fans">+0</b><span>新粉絲</span></div></div>
    <div class="trend"><span data-say>剛發出去…</span><button class="small" data-skip>${ic('clock', 14)}過兩個小時再看</button></div></div>
    <div class="pad" style="padding-top:0"><div class="lbl">留言</div><div data-cm></div></div></div>${botbar('me')}`);
  bindBar(el);
  $('[data-back]', el).onclick = () => go('me');
  let t = 0, cap = 1;
  const paint = () => {
    const f = cap * (1 - Math.exp(-t / 14));
    for (const key of ['views', 'likes', 'fans']) $(`[data-n="${key}"]`, el).textContent = (key === 'fans' ? '+' : '') + num(target[key] * f);
    $('[data-say]', el).textContent = cap > 1 ? '兩小時後：熱度慢慢退了' : t < 6 ? '剛發出去…' : k > 2 ? '漲得很快，有人在轉發' : k < 0.5 ? '沒什麼人看' : '陸續有人看到';
  };
  const addCm = () => {
    const [name, col] = pick(PEOPLE);
    const text = a.q === '糊' ? pick(['有點糊欸', '手機該擦擦了', '這是什麼']) : pick(COMMENTS);
    $('[data-cm]', el).prepend(h(`<div class="cmt">${av(name, col)}<div><div class="n">${name}</div>${text}</div></div>`));
  };
  every(() => { t++; paint(); }, 350);
  const total = { 糊: 2, 普通: 5, 出片: 8, 神圖: 14 }[a.q];
  for (let i = 0; i < total; i++) later(addCm, 1400 + i * (700 + ((i * 337) % 900)));
  $('[data-skip]', el).onclick = () => { cap = 1.7; t += 40; paint(); addCm(); addCm(); $('[data-skip]', el).remove(); };
}

/* ---------- 我的帳號 ---------- */
function me() {
  if (S.pf === 'tg') S.pf = 'xhs';
  const p = PLATFORMS[S.pf];
  const linkTo = S.pf === 'x' ? 'of' : 'x';
  const el = phone(`<div class="apphead"><div class="pfrow">${Object.entries(PLATFORMS).filter(([id]) => id !== 'tg').map(([id, x]) => `<button data-pf="${id}" class="${id === S.pf ? 'on' : ''}" style="--pf:${x.color}">${x.name}</button>`).join('')}</div></div>
   <div class="body"><div class="cover"></div><div class="prof">${av('梨', '#8f2f68')}<div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><b style="font-size:var(--fs-lg)">${p.handle}</b><button class="small" data-edit>${ic('edit', 13)}編輯資料</button></div>
     <div class="counts"><span><b>${num(p.fans)}</b>粉絲</span><span><b>86</b>追蹤</span><span><b>${num(p.fans * 7)}</b>獲讚</span></div>
     <div class="small" data-bio>唱歌給下夜班的人聽。週二、四、六晚上九點。</div>
     <div style="margin-top:6px"><span class="linkline" data-link>${ic('link', 13)}${PLATFORMS[linkTo].name}：${PLATFORMS[linkTo].handle}</span></div></div>
   <div class="box"><h5><span>平台規範</span><span class="xs" style="color:var(--good)">帳號狀態：${S.standing}</span></h5>${gauge(S.pf, 16, false)}
     <div class="xs muted" style="margin-top:6px">${p.warn == null ? '' : `白點是你最近內容的尺度。越過<span style="color:var(--warn)">黃線</span>可能下架、限流${p.ban ? `；越過<span style="color:var(--danger)">紅線</span>可能封號，粉絲一起沒` : ''}。`}</div></div>
   <div class="box"><h5><span>本月收入</span><span>¥${num(p.fans * 0.19)}</span></h5><div class="xs muted">${p.cut}・下次可提現：週五</div></div>
   ${p.feats.includes('live') ? `<div class="box"><h5><span>常來的人</span><span class="xs muted">直播時會出現</span></h5>${[[5, '陸遲', '幾乎每場都在・打賞很多'], [0, '晚晚不睡', '同行・會來串場'], [9, '青山', '最近兩週常來・出手大方']].map(([i, n, t]) => `<div class="cmt">${av(n, PEOPLE[i][1])}<div class="grow"><div class="small">${n}</div><div class="n">${t}</div></div><button class="small ghost" data-dm="${i}" aria-label="私訊">${ic('mail', 16)}</button></div>`).join('')}</div>` : ''}
   ${p.feats.includes('post') ? `<div class="grid3">${(S.posted ? [[S.posted.s, '剛剛']] : []).concat([['studio', '8,214'], ['night', '3,092'], ['window', '1.2萬'], ['rain', '977'], ['cafe', '2,410'], ['room', '1,586']]).map(([s, v]) => `<div>${photo(s)}<span class="v">${ic('play', 10)} ${v}</span></div>`).join('')}</div>` : '<div class="sysline">這個平台只有直播與私訊</div>'}</div>${botbar('me')}`);
  bindBar(el);
  $('.pfrow .on', el).scrollIntoView({ inline: 'center', block: 'nearest' });
  $$('[data-pf]', el).forEach((b) => (b.onclick = () => { S.pf = b.dataset.pf; me(); }));
  $('[data-link]', el).onclick = () => { S.pf = linkTo; me(); toast($('.phone'), `跳到你的 ${PLATFORMS[linkTo].name} 帳號`); };
  $$('[data-dm]', el).forEach((b) => (b.onclick = () => dm(el, +b.dataset.dm)));
  $('[data-edit]', el).onclick = () => {
    const s = sheet(el, '編輯資料', `<div class="lbl">簡介</div><input style="width:100%" aria-label="簡介" value="${$('[data-bio]', el).textContent}"><div class="lbl" style="margin-top:10px">簡介裡的連結（導到你的另一個帳號）</div><div class="opt">${['x', 'of', 'yedie', 'tg'].map((id) => `<button class="${id === linkTo ? 'on' : ''}">${PLATFORMS[id].name}</button>`).join('')}<button>不放</button></div>`, '<form><button class="primary grow">儲存</button></form>');
    $$('.opt button', s).forEach((b) => (b.onclick = () => $$('.opt button', s).forEach((x) => x.classList.toggle('on', x === b))));
    $('form', s).onsubmit = (e) => { e.preventDefault(); $('[data-bio]', el).textContent = $('input', s).value; closeSheet(el); toast(el, '已更新'); };
  };
}

/* ---------- 開播設定 ---------- */
const SET = { pf: 'douyin', type: '唱歌', quick: false, rounds: 3, entry: '手機', wear: '居家針織' };
function setup() {
  if (PLATFORMS[S.pf].feats.includes('live')) SET.pf = S.pf;
  const p = PLATFORMS[SET.pf];
  const opt = (key, list) => `<div class="opt" data-k="${key}">${list.map((v) => `<button class="${SET[key] === v ? 'on' : ''}">${v}</button>`).join('')}</div>`;
  const el = phone(`<div class="apphead"><h4 style="margin:0;padding:8px 14px;display:flex;justify-content:space-between"><button class="ghost" data-back aria-label="返回">‹</button><span>開播</span><span style="width:30px"></span></h4></div>
    <div class="body pad"><div class="lbl">平台</div><div class="opt" data-pfs>${Object.entries(PLATFORMS).filter(([, x]) => x.feats.includes('live')).map(([id, x]) => `<button data-id="${id}" class="${id === SET.pf ? 'on' : ''}">${x.name}</button>`).join('')}</div>
    <div class="xs muted" style="margin:-4px 0 8px">${p.handle}・粉絲 ${num(p.fans)}・${p.cut}</div>
    <div class="box" style="margin:0 0 12px">${gauge(SET.pf, 14, false)}<div class="xs muted">${p.warn == null ? '' : '播的時候白點會跟著你做的事移動'}</div></div>
    <div class="lbl">播什麼</div>${opt('type', ['聊天', '唱歌', '跳舞', '遊戲', '助眠'])}
    <div class="lbl">在哪播</div>${opt('entry', ['手機', '住處直播角', '工作室直播間'])}
    <div class="lbl">穿什麼</div>${opt('wear', ['居家針織', '通勤襯衫', '吊帶小裙'])}
    <div class="lbl">怎麼播</div><div class="seg2"><button data-q="0" class="${SET.quick ? '' : 'on'}"><b>進場播</b><span class="xs muted">一段一段自己玩</span></button><button data-q="1" class="${SET.quick ? 'on' : ''}"><b>快速播</b><span class="xs muted">直接看結果，有事才停</span></button></div>
    <div class="lbl">播多久（一段 30 分鐘）</div><div class="stepper"><button data-d="-1" aria-label="少一段">−</button><b data-len>${SET.rounds} 段・${SET.rounds * 30} 分鐘</b><button data-d="1" aria-label="多一段">＋</button><span class="xs muted">${SET.quick ? '' : '隨時可以下播'}</span></div></div>
    <div class="cbar"><button class="primary grow" data-start>${ic('play', 14)}開始直播</button></div>`, { pf: SET.pf });
  $('[data-back]', el).onclick = () => go('feed');
  const redo = () => { const y = $('.body', el).scrollTop; S.pf = SET.pf; setup(); $('.phone .body').scrollTop = y; };
  $$('[data-pfs] button', el).forEach((b) => (b.onclick = () => { SET.pf = S.pf = b.dataset.id; redo(); }));
  $$('[data-k] button', el).forEach((b) => (b.onclick = () => { SET[b.parentElement.dataset.k] = b.textContent; redo(); }));
  $$('[data-q]', el).forEach((b) => (b.onclick = () => { SET.quick = b.dataset.q === '1'; redo(); }));
  $$('[data-d]', el).forEach((b) => (b.onclick = () => { SET.rounds = Math.min(8, Math.max(1, SET.rounds + +b.dataset.d)); redo(); }));
  $('[data-start]', el).onclick = () => go(SET.quick ? 'quick' : 'live');
}

/* ---------- 直播畫面（主播與觀眾共用） ---------- */
function liveShell({ watch = false }) {
  const p = PLATFORMS[watch ? 'douyin' : SET.pf];
  stage.innerHTML = `<div class="live" style="--pf:${p.color}">
   <header class="ltop">
     <span class="onair" style="position:static"><i></i>${watch ? '觀看中' : '直播中'}</span><span class="small ltname">${p.name}・${watch ? '晚晚不睡' : p.handle}</span>
     <span class="kv" title="觀眾">${ic('eye', 16)}<b data-v>0</b></span>
     ${watch ? '<button class="small follow on" data-fo>已追蹤</button><button class="small" data-dm>私訊主播</button>' : `<span class="kv" title="本場收入">${ic('coins', 16)}<b data-inc>¥0</b></span>
     <span class="segs" data-segs></span><div class="gwrap" data-g></div>`}
     <span class="grow"></span><button class="small" data-end style="color:var(--danger)">${watch ? '離開' : '下播'}</button>
   </header>
   <div class="viewsw"><button data-view="" class="on">正文＋聊天</button><button data-view="v-story">只看正文</button><button data-view="v-chat">畫面＋聊天</button></div>
   <main class="story"><div class="col"></div></main>
   <aside class="chat"><div class="cam">${photo('studio', { ratio: '16/9' })}</div><div class="chead"><span>聊天室</span><span data-pend></span></div><div class="msgs"></div></aside>
   <footer class="linput"><div class="chips"></div><form class="r"><input aria-label="輸入" placeholder="${watch ? '發一條留言…' : '你想做什麼、想回誰？（送出就是下一段 30 分鐘）'}"><button class="primary">送出</button></form></footer></div>`;
  const el = $('.live');
  $$('[data-view]', el).forEach((b) => (b.onclick = () => {
    el.classList.remove('v-story', 'v-chat');
    if (b.dataset.view) el.classList.add(b.dataset.view);
    $$('[data-view]', el).forEach((x) => x.classList.toggle('on', x === b));
    const m = $('.msgs', el); m.scrollTop = m.scrollHeight;
  }));
  return el;
}

function chatLine(m) {
  if (m[0] === 'gift') {
    const big = +m[3].slice(1) >= 120;
    return h(`<div class="m gift ${big ? 'hot' : ''}">${ic('gift', 14)}<span><b>${m[1]}</b> 送出 ${m[2]}</span><em>${m[3]}</em></div>`);
  }
  const n = h(`<div class="m ${m[2] || ''}"><span class="u">${esc(m[0])}</span>${esc(m[1])}</div>`);
  return n;
}
function push(el, m) {
  const box = $('.msgs', el);
  if (!box) return;
  const stick = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  const node = chatLine(m);
  box.append(node);
  const u = $('.u', node);
  if (u) u.onclick = () => { const i = $('.linput input', el); i.value = `（回 ${u.textContent}）`; i.focus(); };
  if (stick) box.scrollTop = box.scrollHeight;
}
function type(el, paras, done) {
  const col = $('.story .col', el), story = $('.story', el);
  const w = h('<div class="writing">寫正文中…</div>');
  col.append(w);
  story.scrollTop = story.scrollHeight;
  let i = 0;
  const next = () => {
    if (i >= paras.length) return done();
    const node = h('<p></p>');
    col.append(node);
    const text = paras[i++];
    let n = 0;
    const id = every(() => {
      n += 3;
      node.textContent = text.slice(0, n);
      story.scrollTop = story.scrollHeight;
      if (n >= text.length) { clearInterval(id); next(); }
    }, 24);
  };
  later(() => { w.remove(); next(); }, 500);
}

function live() {
  const pid = SET.pf;
  const el = liveShell({});
  const st = { i: -1, income: 0, viewers: 86, fans: 0, queue: [], busy: false, timer: 0, asked: false };
  S.level = 14;
  const segs = Math.max(SET.rounds, 3);
  const paintG = () => ($('[data-g]', el).innerHTML = `<div style="margin-top:-2px">${gauge(pid, S.level, false)}</div><div class="gauge-say">${gaugeSay(pid, S.level) || '這裡沒有線'}</div>`);
  const moveG = (v) => {
    S.level = v;
    const dot = $('[data-g] .me', el);
    if (dot) { dot.style.left = v + '%'; $('[data-g] .gauge-say', el).textContent = gaugeSay(pid, v); } else paintG();
  };
  const paintSegs = () => ($('[data-segs]', el).innerHTML = `第 ${st.i + 1} 段 ` + Array.from({ length: Math.max(segs, st.i + 1) }, (_, k) => `<i><b style="width:${k < st.i ? 100 : 0}%"></b></i>`).join(''));
  const roll = (sel, from, to, fmt) => {
    let k = 0;
    const id = every(() => { k++; const n = $(sel, el); if (n) n.textContent = fmt(from + ((to - from) * k) / 12); if (k >= 12) clearInterval(id); }, 60);
  };
  const release = (m) => {
    if (m[0] === 'gift') { const v = +m[3].slice(1); roll('[data-inc]', st.income, st.income + v, (n) => '¥' + num(n)); st.income += v; }
    push(el, m);
    const bar = $$('[data-segs] i b', el)[st.i];
    if (bar) bar.style.width = 100 - (st.queue.length / st.total) * 100 + '%';
    $('[data-pend]', el).textContent = st.queue.length ? '' : '這一段的訊息放完了';
  };
  // 依「爆發」節奏釋放：先稀疏，打賞與事件前後密集
  const pump = () => {
    if (!st.queue.length) return;
    const m = st.queue.shift();
    release(m);
    const next = st.queue[0];
    st.timer = later(pump, !next ? 0 : next[0] === 'gift' || next[2] === 'warn' ? 350 : pick([450, 700, 900, 1500, 2300]));
  };
  const flush = () => { clearTimeout(st.timer); while (st.queue.length) release(st.queue.shift()); };

  const round = (input) => {
    if (st.busy) return;
    flush();
    st.busy = true;
    st.i++;
    const base = ROUNDS[st.i % ROUNDS.length];
    const col = $('.story .col', el);
    col.append(h(`<div class="segmark">第 ${st.i + 1} 段・${String(21 + Math.floor((st.i * 30 + 40) / 60)).padStart(2, '0')}:${String((40 + st.i * 30) % 60).padStart(2, '0')} 起的 30 分鐘</div>`));
    if (input) col.append(h(`<p class="input">${ic('right', 12)} ${esc(input)}</p>`));
    paintSegs();
    $('[data-pend]', el).textContent = '正文寫完後開始跳訊息';
    moveG(Math.max(base.heat, st.i ? S.level : base.heat));
    type(el, base.story, () => {
      if (base.event) col.append(h(`<div class="event"><b>${ic('warning', 14)} 突發：${base.event.title}</b><span class="small">${base.event.body} 要怎麼回應，寫在下一段。</span></div>`));
      roll('[data-v]', st.viewers, base.viewers[1], num);
      st.viewers = base.viewers[1];
      st.fans += base.fans;
      st.queue = [...base.chat];
      st.total = st.queue.length;
      st.busy = false;
      $('.story', el).scrollTop = $('.story', el).scrollHeight;
      pump();
    });
  };

  const chips = $('.chips', el);
  const CHIPS = [['回陸遲', '（回 陸遲）好啦，再唱一首就下'], ['唱上週那首', '把上週沒唱完的那首唱完'], ['聊聊天', '放下麥，跟大家聊聊今天的事'], ['換件清涼點的', '起身去換一件清涼點的上衣']];
  CHIPS.forEach(([label, text]) => {
    const b = h(`<button type="button">${label}</button>`);
    b.onclick = () => ($('.linput input', el).value = text);
    chips.append(b);
  });
  $('.linput form', el).onsubmit = (e) => {
    e.preventDefault();
    const input = $('.linput input', el);
    const v = input.value.trim() || '繼續播';
    if (st.busy) return;
    input.value = '';
    // 越線要玩家親口確認
    if (/清涼|脫|露/.test(v) && !st.asked) {
      flush();
      const col = $('.story .col', el);
      const card = h(`<div class="confirm"><b>這一步比你以前播過的都大膽</b><div class="small muted">${PLATFORMS[pid].warn == null ? '這個平台沒有審核線。' : `做了會超過${PLATFORMS[pid].name}的警告線。`}要不要做由你決定。</div><div class="r"><button class="primary" data-y>就這麼做</button><button data-n>算了</button></div></div>`);
      col.append(card);
      $('.story', el).scrollTop = $('.story', el).scrollHeight;
      $('[data-y]', card).onclick = () => {
        st.asked = true; card.remove();
        moveG((PLATFORMS[pid].warn ?? 60) + 7);
        round(v);
      };
      $('[data-n]', card).onclick = () => card.remove();
      return;
    }
    round(v);
  };
  $('[data-end]', el).onclick = () => {
    flush();
    const cut = ['douyin', 'bili', 'yedie'].includes(pid) ? 0.5 : pid === 'of' ? 0.2 : 0;
    const m = h(`<div class="modal"><div class="dlg"><h3>下播了</h3><div class="small muted">播了 ${st.i + 1} 段・${(st.i + 1) * 30} 分鐘</div>
      <div class="sum"><span>打賞合計</span><span>¥${num(st.income)}</span><span>平台抽成</span><span>${cut ? '−¥' + num(st.income * cut) : '不抽'}</span><span><b>到手</b></span><span><b>¥${num(st.income * (1 - cut))}</b></span><span>新粉絲</span><span>+${st.fans}</span><span>最高觀眾</span><span>231</span><span>精力</span><span>有點累了</span><span>帳號狀態</span><span>${PLATFORMS[pid].warn != null && S.level >= PLATFORMS[pid].warn ? '收到一次提醒' : '正常'}</span></div>
      <div class="small muted">打賞最多：陸遲、青山</div><div style="display:flex;gap:8px;margin-top:12px"><button data-again>看直播回顧</button><button class="primary grow" data-ok>回到故事</button></div></div></div>`);
    el.append(m);
    $('[data-ok]', m).onclick = () => go('me');
    $('[data-again]', m).onclick = () => m.remove();
  };
  paintG();
  $('[data-v]', el).textContent = '86';
  round();
}

/* ---------- 快速播 ---------- */
function quick() {
  const n = SET.rounds, pid = SET.pf;
  const el = phone(`<div class="apphead"><h4 style="margin:0;padding:8px 14px;text-align:center">快速播・${PLATFORMS[pid].name}</h4></div>
    <div class="body pad"><div class="xs muted">${SET.type}・預計 ${n} 段（${n * 30} 分鐘）</div>
    <div class="big"><div><b data-t="inc">¥0</b><span>本場打賞</span></div><div><b data-t="v">86</b><span>觀眾</span></div><div><b data-t="f">+0</b><span>新粉絲</span></div></div>
    <div data-rows></div></div><div class="cbar" data-foot><button class="grow" data-stop>中途下播</button></div>`, { pf: pid });
  const rows = [['21:40', '開場唱了兩首，陸遲準時到。', 268, 142, 41], ['22:10', '青山刷了跑車，人氣往上走。', 486, 231, 77], ['22:40', '有人說出你住的那一帶，聊天室開始跟著問。', 190, 204, 23], ['23:10', '後半場改成聊天，人少了但很黏。', 214, 168, 19], ['23:40', '快收尾時又熱了一下。', 305, 190, 30], ['00:10', '夜深了，留下的都是常客。', 152, 121, 12], ['00:40', '有人點歌點到你嗓子啞。', 120, 98, 8], ['01:10', '最後一段，收麥道晚安。', 96, 74, 6]].slice(0, n);
  let i = 0, inc = 0, f = 0, stopped = false;
  const box = $('[data-rows]', el);
  const finish = (html) => { $('[data-foot]', el).innerHTML = html; $('[data-ok]', el).onclick = () => go('me'); };
  const step = () => {
    if (stopped) return;
    if (i >= rows.length) return finish('<button class="primary grow" data-ok>結算完成・回到故事</button>');
    const [at, text, money, v, fans] = rows[i];
    inc += money; f += fans;
    $('[data-t="inc"]', el).textContent = '¥' + num(inc);
    $('[data-t="v"]', el).textContent = v;
    $('[data-t="f"]', el).textContent = '+' + f;
    const ev = i === Math.min(2, n - 1);
    box.append(h(`<div class="qrow ${ev ? 'stop' : ''}"><span class="muted">第 ${i + 1} 段<br>${at}</span><span>${text}</span><b>+¥${money}</b></div>`));
    $('.body', el).scrollTop = 9999;
    i++;
    if (ev) {
      box.append(h(`<div class="event" style="margin-top:10px"><b>${ic('warning', 14)} 停下來了：需要你決定</b><span class="small">新帳號說認得你窗外那棟樓。要進場自己處理，還是當沒看見？</span></div>`));
      $('[data-foot]', el).innerHTML = '<button data-go>當沒看見，繼續快播</button><button class="primary grow" data-in>進場處理</button>';
      $('[data-in]', el).onclick = () => go('live');
      $('[data-go]', el).onclick = () => { $('[data-foot]', el).innerHTML = '<button class="grow" data-stop>中途下播</button>'; bindStop(); later(step, 600); };
      $('.body', el).scrollTop = 9999;
      return;
    }
    if (i >= rows.length) return later(() => finish('<button class="primary grow" data-ok>結算完成・回到故事</button>'), 500);
    later(step, 950);
  };
  const bindStop = () => ($('[data-stop]', el).onclick = () => {
    stopped = true;
    box.append(h('<div class="sysline">在這裡下播，已播的段落照算</div>'));
    finish('<button class="primary grow" data-ok>回到故事</button>');
  });
  bindStop();
  later(step, 700);
}

/* ---------- 看別人直播 ---------- */
function watchLive() {
  const el = liveShell({ watch: true });
  let v = 318, i = 0;
  $('[data-v]', el).textContent = v;
  every(() => { v += Math.floor(Math.random() * 9) - 3; $('[data-v]', el).textContent = v; }, 2000);
  const loop = () => {
    push(el, i < WATCH_CHAT.length ? WATCH_CHAT[i] : [pick(['小王子', '西柚', '_momo', '不加糖', '橙子汽水']), pick(EXTRA_CHAT)]);
    i++;
    later(loop, pick([600, 900, 1400, 2200]));
  };
  type(el, STORY_WATCH, loop);
  const chips = $('.chips', el);
  [['啤酒', '¥66'], ['告白氣球', '¥132'], ['跑車', '¥188']].forEach(([g, y]) => {
    const b = h(`<button type="button">${ic('gift', 12)} ${g} ${y}</button>`);
    b.onclick = () => { push(el, ['gift', '阿梨', g, y]); later(() => push(el, ['晚晚不睡', '阿梨破費啦！抱一下', 'host']), 1100); };
    chips.append(b);
  });
  $('.linput form', el).onsubmit = (e) => {
    e.preventDefault();
    const input = $('.linput input', el), t = input.value.trim();
    if (!t) return;
    input.value = '';
    push(el, ['我', t, 'me']);
    later(() => push(el, ['晚晚不睡', '看到阿梨說話了～', 'host']), 1500);
  };
  $('[data-fo]', el).onclick = (e) => { e.target.classList.toggle('on'); e.target.textContent = e.target.classList.contains('on') ? '已追蹤' : '追蹤'; };
  $('[data-dm]', el).onclick = () => dm(el, 0);
  $('[data-end]', el).onclick = () => { S.tab = 'live'; go('feed'); };
}

/* ---------- 導覽 ---------- */
const SCREENS = { feed, compose: () => compose(), me, setup, live, quick, watch: watchLive };
function go(name) {
  if (location.hash.slice(1) === name) show(name);
  else location.hash = name;
}
function show(name) {
  clearAll();
  const fn = SCREENS[name] || feed;
  $$('#mocknav button').forEach((b) => b.classList.toggle('on', b.dataset.go === (SCREENS[name] ? name : 'feed')));
  $('#mocknav .on')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  fn();
}
$$('#mocknav button').forEach((b) => (b.onclick = () => go(b.dataset.go)));
window.onhashchange = () => show(location.hash.slice(1));
show(location.hash.slice(1) || 'feed');
