// 插圖的張數設定（照抄 ElondiaRPG 的 narrator/sceneInfo.ts 的設定部分）與正文插圖的描述（18 章 §3）。

export const SCENE_MAX_MANUAL = 6
export const SCENE_MAX_AUTO = 4

export type SceneCount = '1' | 'length' | '2' | '3' | '4'
export const SCENE_COUNTS: SceneCount[] = ['1', 'length', '2', '3', '4']
export const SCENE_COUNT_NAME: Record<SceneCount, string> = { 1: '1 張', length: '依長度（約每 400 字一張）', 2: '最多 2 張', 3: '最多 3 張', 4: '最多 4 張' }

/** 登場角色：插圖描述用 */
export interface SceneCastMember {
  name: string
  age: number
  appearance: string
}

/** 正文插圖要交給預處理（或直接送出）的描述：地點、時間、登場角色的外貌與正文 */
export function sceneSemantic(o: { location: string; time: string; cast: SceneCastMember[]; body: string; style: string }): string {
  const cast = o.cast.map((c) => `- ${c.name}（${c.age} 歲，成年人）：${c.appearance}`).join('\n')
  const body = o.body.length > 2400 ? `${o.body.slice(0, 2400)}……` : o.body
  return [
    o.location || o.time ? `場景：${[o.location, o.time].filter(Boolean).join('，')}。` : '',
    cast ? `登場角色：\n${cast}` : '',
    `正文：\n${body}`,
    `請畫出正文最有畫面感的一個瞬間。畫風：${o.style}`,
  ]
    .filter(Boolean)
    .join('\n\n')
}
