// 玩家可以在世界書畫面編輯的兩份清單（ADR 0072）：服裝庫的款式、各家店固定賣的東西。
// 範圍用讀資料時同一組常數；選項從世界資料來（部位在衣櫃的資料裡，只讀資料，不 import 衣櫃）。

import type { ListDef, ListField, World } from '../../../kernel'
import { DESC_MAX, DETAIL_MAX, GOODS_KINDS, NAME_MAX, PRICE_MAX, SHOP_ID, VARIANTS_MAX } from './types'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** 世界資料裡一份有 id、name 的清單 → 選項；沒有那份資料時是空的（欄位改成自己寫） */
function options(raw: unknown): { id: string; name: string }[] {
  return (Array.isArray(raw) ? raw : []).flatMap((x) => (isObj(x) && typeof x.id === 'string' && x.id && typeof x.name === 'string' ? [{ id: x.id, name: x.name }] : []))
}
const own = (list: readonly string[]) => list.map((x) => ({ id: x, name: x }))
const slots = (world: World) => options(world.modules?.wardrobe?.slots)
const catalog = (world: World) => (isObj(world.modules?.[SHOP_ID]?.catalog) ? world.modules[SHOP_ID].catalog : {})

const NAME: ListField = { id: 'name', label: '名稱', kind: 'text', chars: NAME_MAX, required: true }
const DESCRIPTION: ListField = { id: 'description', label: '描述', kind: 'long', chars: DESC_MAX, hint: '一句話：材質、剪裁、特別的地方' }
const VARIANTS: ListField = { id: 'variants', label: '顏色或細節', kind: 'words', chars: DETAIL_MAX, most: VARIANTS_MAX, hint: `最多 ${VARIANTS_MAX} 個，用頓號分開；買的時候沒選就用第一個` }

const catalogFields = (world: World): ListField[] => [
  NAME,
  { id: 'wear', label: '穿在哪裡', kind: 'choice', options: slots(world), chars: 20, required: true, filter: true, brief: true },
  { id: 'price', label: '底價', kind: 'number', min: 1, max: PRICE_MAX, unit: '元', brief: true, hint: '一般服飾店的價錢；別的店照檔次換算（夜市便宜、精品貴）' },
  { id: 'styles', label: '風格', kind: 'choices', options: options(catalog(world).styles), required: true, filter: true, hint: '第一個是主要風格，決定它排進日常、特殊還是情趣' },
  { id: 'description', label: DESCRIPTION.label, kind: 'long', chars: DESC_MAX, hint: '一句話，不用寫顏色' },
  VARIANTS,
  { id: 'exposure', label: '暴露度', kind: 'number', min: -100, max: 100, default: 0, hint: '一般衣服 0，越露越高' },
  { id: 'formality', label: '正式度', kind: 'number', min: 0, max: 100, default: 0, hint: '居家服 5、上班 60、晚宴 85 左右' },
  { id: 'power', label: '有開關（會震動）：買到的是穿戴的情趣用品', kind: 'flag' },
]

const TOY = '情趣用品'
const goodsFields = (world: World): ListField[] => [
  NAME,
  { id: 'kind', label: '種類', kind: 'choice', options: own(GOODS_KINDS), required: true, filter: true },
  { id: 'price', label: '單價', kind: 'number', min: 1, max: PRICE_MAX, unit: '元', brief: true },
  DESCRIPTION,
  { id: 'use', label: '怎麼用', kind: 'choice', options: own(['穿戴', '手持', '大件']), required: true, only: { field: 'kind', in: [TOY] } },
  { id: 'power', label: '開關', kind: 'choice', options: own(['有', '沒有']), only: { field: 'kind', in: [TOY] } },
  { id: 'wear', label: '穿在哪裡', kind: 'choice', options: slots(world), chars: 20, only: { field: 'kind', in: ['衣物', TOY] }, hint: '衣物、穿戴的才選' },
  { id: 'style', label: '風格', kind: 'words', chars: 20, only: { field: 'kind', in: ['衣物', TOY] }, hint: '幾個詞，用頓號分開（例：正式、優雅）' },
  VARIANTS,
]

export const shopLists: ListDef[] = [
  { id: 'shop.catalog', title: '衣物', unit: '件衣物', note: '服裝庫：逛服飾店時挑一批給正文參考，網購每週換一批、也搜得到。', path: ['catalog', 'items'], key: 'name', fields: catalogFields },
  { id: 'shop.goods', title: '用品', unit: '件用品', note: '各家店固定賣的東西，想買隨時有。', path: ['shops', '*', 'goods'], part: '店', key: 'name', fields: goodsFields },
]
