// photos（題材模組）：相簿、拍照片與影片、鏡頭分、上鏡（10 章 §4.3，以 ADR 0052 為準；dev/work/M9-photos.md、M9-overview.md §4）。
//
// - 影片和照片是同一種資料，只多一個長度；不產生影片檔。
// - 在相簿裡拍：立刻進相簿、不算一輪；描述、尺度、上鏡之後由便宜的呼叫 photos.shot 補上。正文寫到的由萃取用 record_photo 記。
// - 不記任何永久的外貌數值；「上鏡」只是上一次看到的樣子（look），部位、穿著、狀態一變就不算數。
// - 不 import 其他模組：只用查詢（wardrobe.appearance、body.statuses、inventory.items／accessible、skills.bonus、core.people、core.space、core.turn），
//   每一個都可以沒有載入。
// - 收集 photosInUse()（值：用到的照片 id 陣列；超過上限時不刪它們）與 photoActions({ id })（值：AppButton[]，放在一張的詳情）。

import type { GameModule } from '../../../kernel'
import { photoCommands } from './commands'
import { photoCrowds } from './crowd'
import { dataOf, dataProblems } from './data'
import { photoEvents } from './events'
import { cameraNow, drawingNow, factorOf, levelNow, lightNow, lookKey, newestFirst, photoOf, placeName, scoreOf, skillBonus, wordOf } from './logic'
import { photoPanels, photoPrompt, picOf } from './present'
import { PHOTOS_ID, type Photo, type PhotosState } from './types'

export { PHOTOS_ID } from './types'
export type { Drawing, Look, Photo, PhotosData, PhotosState } from './types'

/** 給別的模組的一張（複本，不含拍的當下留的資料） */
const copy = ({ seen: _seen, was: _was, turn: _turn, shot: _shot, ...p }: Photo) => structuredClone(p)

export const photosModule: GameModule<PhotosState> = {
  id: PHOTOS_ID,
  extractionGroup: 'look',
  name: '相簿',
  tier: 'common',
  chapter: '10 章 §4.3',
  dependencies: ['core.time', 'core.space', 'core.calendar', 'core.people', 'core.turn'],

  initState: () => ({ photos: [], look: null }),
  checkData: dataProblems,
  events: photoEvents,
  commands: photoCommands,
  crowd: photoCrowds,
  prompt: photoPrompt,

  queries: {
    /** (id) → 那一張（複本）；沒有時 undefined */
    get: (ctx, id) => {
      const p = photoOf(ctx, id)
      return p && copy(p)
    },
    /**
     * (id?) → 畫圖要帶的主角 { self, appearance, outfit, place?, at? }。有 id 的是那一張當時的樣子與地點時間；
     * 舊照片沒留的用現在的。沒給 id＝現在
     */
    drawing: (ctx, id) => {
      const p = id === undefined ? undefined : photoOf(ctx, id)
      const then = p?.shot ? ctx.slice<PhotosState>(PHOTOS_ID)?.shots?.[p.shot] : undefined
      return { self: p ? p.self : true, ...(then ?? drawingNow(ctx)), ...(p ? { place: placeName(ctx, p.place), at: p.at } : {}) }
    },
    /** () → 全部，新的在前 */
    list: (ctx) => newestFirst(ctx).map(copy),
    /** (id) → 畫面用的 { scene, text, badge, photo, clip? }；沒有時 undefined */
    pic: (ctx, id) => {
      const p = photoOf(ctx, id)
      return p && picOf(ctx, p)
    },
    /** (id?) → 倍率；沒有照片 0.85 */
    factor: (ctx, id) => {
      const p = photoOf(ctx, id)
      return p ? factorOf(p.score) : 0.85
    },
    /** (id) → 糊／普通／出片／神圖；沒有時 undefined */
    word: (ctx, id) => {
      const p = photoOf(ctx, id)
      return p && wordOf(p.score)
    },
    /** ({ skill?, light? }) → 現在開播的鏡頭分與尺度 { score, camera, light, level }：器材用基本值、沒有運氣（直播的設備由直播另外乘） */
    camera: (ctx, arg) => {
      const o = (arg ?? {}) as { skill?: string; light?: number }
      const now = typeof o.light === 'number' ? { label: '現場的燈', score: o.light } : lightNow(ctx)
      const camera = cameraNow(ctx)
      const score = scoreOf({ gear: dataOf(ctx.world).base.camera, light: now.score, camera, bonus: skillBonus(ctx, o.skill ?? 'stream'), luck: 0 })
      return { score, camera, light: now.label, level: levelNow(ctx) }
    },
    lookKey: (ctx) => lookKey(ctx),
    /** () → 資料裡的畫面類型 { id, name }[] */
    scenes: (ctx) => structuredClone(dataOf(ctx.world).scenes),
  },

  // 和 phone 模組宣告同一個分頁：沒有載入 phone 時相簿也建得起來
  tabs: [{ id: 'phone', title: '手機', icon: 'phone', order: 30, layout: 'device' }],
  panels: photoPanels,
}
