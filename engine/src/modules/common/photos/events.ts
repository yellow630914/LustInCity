// 相簿的事件。在相簿裡拍、改、刪的事件會套到每個分支（指令的 instant／app），所以寫改完的值，找不到就照規矩辦。

import type { EventDef, EventReducer, GameEvent, GameState, ModuleContext } from '../../../kernel'
import { PHOTOS_ID, type Look, type Photo, type PhotosState } from './types'

const GONE_MAX = 50

function slice(state: GameState): PhotosState {
  return (state.modules[PHOTOS_ID] ??= { photos: [], look: null }) as PhotosState
}

const photoIn = (e: GameEvent) => e.payload.photo as Photo

/** 先找 id；正文記下的找不到時再找原本的描述（再記一次正文之後 id 不一樣） */
function locate(state: GameState, id: unknown, text: unknown, told: boolean): Photo | undefined {
  const list = slice(state).photos
  return list.find((p) => p.id === id) ?? (told ? [...list].reverse().find((p) => p.told && p.text === text) : undefined)
}

const drop = (state: GameState, ids: unknown[]) => {
  const st = slice(state)
  st.photos = st.photos.filter((p) => !ids.includes(p.id))
}

const kind = (p: Photo) => (p.clip ? '影片' : '照片')

export const photoEvents: Record<string, EventReducer | EventDef> = {
  /** { photo, minutes }：minutes 是這次花幾分鐘（正文記的是 0，時間由那一輪過） */
  photo_taken: {
    // 已經在相簿裡就不動：再套一次（再記一次）不蓋掉後來的修改，也不換順序
    reduce(state, e) {
      const list = slice(state).photos
      if (!list.some((p) => p.id === photoIn(e).id)) list.push(structuredClone(photoIn(e)))
    },
    summary: (e) => `相簿多了一${photoIn(e).clip ? '段影片' : '張照片'}：${photoIn(e).text}`,
    icon: 'image',
    undo: (ctx: ModuleContext, e: GameEvent) => void ctx.emit('photo_removed', { id: photoIn(e).id }),
    // 之後改過、刪過就不能退回
    canUndo: (ctx, e) => JSON.stringify(ctx.slice<PhotosState>(PHOTOS_ID)?.photos.find((p) => p.id === photoIn(e).id)) === JSON.stringify(photoIn(e)),
  },
  /** { id }：撤銷 photo_taken */
  photo_removed: { reduce: (state, e) => drop(state, [e.payload.id]), hidden: true },
  /** { ids }：超過上限時刪掉的 */
  photos_dropped: { reduce: (state, e) => drop(state, e.payload.ids as string[]), hidden: true },
  /** { id, text, pic, level, score, guess?, look? }：描述寫好了（或用了退路） */
  photo_written: {
    reduce(state, e) {
      const p = slice(state).photos.find((x) => x.id === e.payload.id)
      if (p) {
        const { text, pic, level, score, guess } = e.payload as unknown as Photo
        Object.assign(p, { ...(p.was === undefined ? { text } : {}), pic, level, score })
        delete p.pending
        if (guess) p.guess = true
        else {
          delete p.guess
          delete p.seen
        }
      }
      if (e.payload.look) slice(state).look = structuredClone(e.payload.look as Look)
    },
    hidden: true,
  },
  /** { look } */
  look_written: { reduce: (state, e) => void (slice(state).look = structuredClone(e.payload.look as Look)), hidden: true },
  /** { id, was, text, photo }：玩家改描述。was 是改之前的，photo 是改完的整條 */
  photo_edited: {
    reduce(state, e) {
      const target = locate(state, e.payload.id, e.payload.was, !!photoIn(e).told)
      if (target) Object.assign(target, { text: String(e.payload.text), was: photoIn(e).was })
      else slice(state).photos.push({ ...structuredClone(photoIn(e)), at: Math.min(photoIn(e).at, state.time) })
    },
    summary: (e) => `改了${kind(photoIn(e))}的描述：${String(e.payload.text)}`,
    icon: 'image',
  },
  /** { id, text, photo }：玩家刪掉 */
  photo_deleted: {
    reduce(state, e) {
      const p = photoIn(e)
      const target = locate(state, e.payload.id, e.payload.text, !!p.told)
      if (target) drop(state, [target.id])
      // 正文記的：記下刪過，同一輪再記一次時不再出現（套兩次結果相同）
      const note = p.told && p.turn !== undefined ? { turn: p.turn, text: p.was ?? p.text } : undefined
      const gone = (slice(state).gone ?? []) as NonNullable<PhotosState['gone']>
      if (note && !gone.some((g) => g.turn === note.turn && g.text === note.text)) slice(state).gone = [...gone, note].slice(-GONE_MAX)
    },
    summary: (e) => `刪掉${kind(photoIn(e))}：${String(e.payload.text)}`,
    icon: 'image',
  },
}
