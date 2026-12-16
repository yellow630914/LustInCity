// 從 JSON 讀入世界包並合併。實際讀檔由呼叫端負責（Node 用 fs，瀏覽器用 fetch 或上傳）。

import { mergePacks, sanitizeWorldPack, type PackProblem } from './pack'
import type { World } from './types'

export function loadWorld(raws: unknown[]): { world: World; problems: PackProblem[] } {
  const problems: PackProblem[] = []
  const packs = raws.map((r, i) => {
    const { pack, problems: p } = sanitizeWorldPack(r)
    problems.push(...p.map((x) => ({ ...x, where: `#${i} ${pack.meta.id}: ${x.where}` })))
    return pack
  })
  return { world: mergePacks(packs), problems }
}
