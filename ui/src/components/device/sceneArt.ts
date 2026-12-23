// 照片與影片的插畫底圖（照樣稿 dev/mockups/M9/app.js 的 art）。沒有出圖時顯示它加一句描述
const PALETTE: Record<string, [string, string]> = {
  street: ['#7a6a9c', '#1d1830'], other: ['#8a5a86', '#211630'],
  window: ['#f3b27a', '#6d3b63'], night: ['#141b45', '#4a2463'], cafe: ['#8a5a44', '#2c1b22'], mirror: ['#7b5a8c', '#241a35'],
  studio: ['#b14a86', '#1e1440'], rain: ['#456a86', '#171c2e'], sunset: ['#f08a5d', '#3a2350'], room: ['#c97a55', '#2b1830'],
  food: ['#a4552f', '#22121a'], dance: ['#5a8a86', '#1c1d33'],
};
let serial = 0
/** 畫面類型 → 插畫（靜態 SVG 字串；不認得的種類畫一個剪影）。種類字串不放進輸出 */
export function sceneArt(s: string): string {
  const dots = (n: number, c: string, o: number) => Array.from({ length: n }, (_, i) => `<circle cx="${(i * 67 + 23) % 200}" cy="${(i * 41 + 17) % 150}" r="${3 + (i % 4) * 3}" fill="${c}" opacity="${o}"/>`).join('');
  // 人影：頭、頭髮、肩
  const who = (x: number, y: number, k = 1) => `<g transform="translate(${x} ${y}) scale(${k})" fill="#160d1f"><path d="M-27 4C-30-34 30-34 27 4C25 28 34 44 30 52L-30 52C-34 44-25 28-27 4Z" opacity=".92"/><ellipse cx="0" cy="4" rx="15" ry="19" fill="#3a2234"/><path d="M-52 120C-50 64-28 48-8 44L-6 24H6L8 44C28 48 50 64 52 120Z"/><path d="M-17-4C-8-6 4-10 9-18C12-8 16-4 18 2C20-30-22-30-17-4Z"/></g>`;
  const all: Record<string, string> = {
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
    street: `<g fill="#0c0e24"><path d="M0 250V120H40V160H62V90H96V150H130V70H170V130H200V250Z"/></g>${dots(14, '#ffd27a', .25)}${who(100, 130)}`,
  }
  const sc = Object.hasOwn(all, s) ? all[s]! : `${dots(12, '#fff', .12)}${who(100, 120, 1.1)}`
  const [a, b] = (Object.hasOwn(PALETTE, s) ? PALETTE[s] : PALETTE.other)!
  const g = `sc${++serial}`
  return `<svg class="sc" viewBox="0 0 200 250" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="${g}" x1="0" y1="0" x2=".4" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="200" height="250" fill="url(#${g})"/>${sc}</svg>`;
}
