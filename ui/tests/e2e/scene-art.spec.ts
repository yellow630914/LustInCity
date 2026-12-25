// 插畫類別：世界包的每一類都有自己的底圖，舊的 id 還在；不認得的退回「其他」。順手拍一張總覽。
import fs from 'node:fs'
import { test, expect } from './fixtures'
import { sceneArt } from '../../src/components/device/sceneArt'

const base = JSON.parse(fs.readFileSync(new URL('../../../engine/src/worlds/lustincity/data/base.json', import.meta.url), 'utf8'))
const find = (o: unknown): { id: string; name: string }[] | undefined => {
  if (!o || typeof o !== 'object') return
  const s = (o as { scenes?: { id?: string }[] }).scenes
  if (Array.isArray(s) && s.some((x) => x.id === 'mirror')) return s as { id: string; name: string }[]
  return Object.values(o).map(find).find(Boolean)
}
const SCENES = find(base)!
const OLD = ['window', 'night', 'cafe', 'mirror', 'studio', 'rain', 'sunset', 'room', 'food', 'dance', 'street', 'other']
const plain = (id: string) => sceneArt(id).replace(/sc\d+/g, 'sc')

test('每一類都有插畫', async ({ page }) => {
  const ids = SCENES.map((s) => s.id)
  expect(ids).toHaveLength(24)
  expect(ids.at(-1)).toBe('other')
  for (const id of OLD) expect(ids).toContain(id)
  const fallback = plain('nope')
  for (const id of ids.filter((x) => x !== 'other')) expect(plain(id), id).not.toBe(fallback)
  expect(plain('other')).toBe(fallback)
  if (test.info().project.name !== 'desktop') return
  await page.setViewportSize({ width: 1000, height: 1000 })
  await page.setContent(`<body style="margin:0;padding:10px;background:#0e0b12;color:#eee;font:15px sans-serif;display:grid;grid-template-columns:repeat(6,1fr);gap:10px">${SCENES.map((s) => `<figure style="margin:0"><div style="aspect-ratio:4/5">${sceneArt(s.id).replace('class="sc"', 'width="100%" height="100%"')}</div><figcaption>${s.name} ${s.id}</figcaption></figure>`).join('')}</body>`)
  await page.screenshot({ path: 'tests/e2e/.out/shots/scene-art.png', fullPage: true })
})
