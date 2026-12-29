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

// 對照表照服裝庫現有的款式分的（exposure 最高 40；ADR 0085）
const EXPOSURE = [
  { from: -5, to: -1, text: '外套、罩衫：遮得更多' },
  { from: 0, to: 0, text: '一般衣服、鞋子、配件' },
  { from: 1, to: 9, text: '合身短版、一般內衣' },
  { from: 10, to: 19, text: '短裙、露肩、露腰' },
  { from: 20, to: 29, text: '泳裝、透紗、大片露背' },
  { from: 30, to: 40, text: '挖空、幾乎全露' },
]
const FORMALITY = [
  { from: 0, to: 9, text: '居家、睡衣、情趣' },
  { from: 10, to: 19, text: '休閒：短版T恤、牛仔褲' },
  { from: 20, to: 34, text: '日常外出' },
  { from: 35, to: 49, text: '講究一點：約會、聚餐' },
  { from: 50, to: 64, text: '上班：襯衫、西裝褲' },
  { from: 65, to: 79, text: '正式場合：套裝、珍珠' },
  { from: 80, to: 100, text: '晚宴、婚禮' },
]

const catalogFields = (world: World): ListField[] => [
  NAME,
  { id: 'wear', label: '穿在哪裡', kind: 'choice', options: slots(world), chars: 20, required: true, filter: true, brief: true },
  { id: 'price', label: '底價', kind: 'number', min: 1, max: PRICE_MAX, unit: '元', brief: true, hint: '一般服飾店的價錢；別的店照檔次換算（夜市便宜、精品貴）' },
  { id: 'styles', label: '風格', kind: 'choices', options: options(catalog(world).styles), required: true, filter: true, hint: '第一個是主要風格，決定它排進日常、特殊還是情趣' },
  { id: 'description', label: DESCRIPTION.label, kind: 'long', chars: DESC_MAX, hint: '一句話，不用寫顏色' },
  VARIANTS,
  { id: 'exposure', label: '暴露度', kind: 'number', min: -100, max: 100, default: 0, hint: '穿上這一件之後多露多少；全身會加起來，外套這種遮得更多的寫負數', guide: EXPOSURE },
  { id: 'formality', label: '正式度', kind: 'number', min: 0, max: 100, default: 0, hint: '全身取平均；有服裝規定的場合會看', guide: FORMALITY },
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
