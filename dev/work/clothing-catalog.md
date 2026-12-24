# 服裝庫（2026-12-24）

設計：05 章 §6.6。資料：`engine/src/worlds/lustincity/data/clothing.json`（967 款）。測試：`engine/tests/clothing-catalog.test.ts`。

## 動到商店以外的地方（合併時留意）

- `kernel/types.ts`、`kernel/kernel.ts`、`pipeline/actions.ts`：`ActionDef.prepare`。
- `kernel/types.ts`、`prompts/defaults.ts`：`CrowdDef.kind` 多一種 `classify` 與它的角色說明；`tests/M9-core-a.test.ts` 的期望值跟著加。
- `inventory/present.ts`、`inventory/commands.ts`：`create_item` 收 `exposure`、`formality`（不列在說明裡，只有商店會送）。
- `shop/commands.ts`：`buy` 本身沒改，只有 `itemParams` 多帶兩個欄位。`base.json` 只改衣櫃的部位（飾品加 `many`、四個穿環部位）。
- `wardrobe`：部位的 `many`、`shownBy`；`outfit_changed` 多一個可省略的 `many`；脫下時依部位可以一次好幾件（05 章 §4.1、INV-48）。
- `kernel/types.ts`、`kernel/kernel.ts`：`PanelButtonDef.then`（App 動作做完再跑一種 `CrowdDef`）；`ui/…/PanelSections.vue` 認得 `app` 的按鈕與 `then`；`wardrobe.slots` 查詢。
- 顏色或細節：`inventory` 的 `ItemInstance.detail`、`create_item.detail`、`set_item_detail`；`buy` 多一個可省略的 `detail`；`wardrobe` 的 `markedName`；`PanelButtonDef.ask` 多 `options`、`optional`（可以不填的照樣試算）；`PanelSections.vue` 畫現成的答案。

## 等真 AI 驗證的情境（額度用完，還沒跑）

1. 商圈、夜市、百貨專櫃、精品、花店各開一次：風格與檔次選得合不合理，花店是不是回空的。
2. 正文是不是照參考款式的名稱與價格寫，還是整份照抄 15 款；有沒有寫清單以外的。
3. 萃取記下的商品名稱對不對得回款式；清單以外的衣物有沒有寫部位、買了穿不穿得上。
4. 情趣店、內衣店：便宜的模型會不會拒答；拒答時照樣開店。
6. 飾品：正文寫多戴一條、換一條時，萃取有沒有分對（換的要另外記 `take_off`）；乳環、臍環被衣服遮住時，正文會不會讓旁人看到。
7. 網購搜尋：AI 補的款式合不合搜尋的字（顏色、材質）、部位寫得對不對、價格合不合理；搜尋情趣款會不會拒寫；搜尋「耳機」這種不是穿戴的東西時有沒有照說明不寫。
8. 顏色或細節：正文寫衣服時照不照括號裡的顏色；打字「買那件旗袍，要墨綠的」時意圖解析有沒有寫 detail；正文拿到新衣服時萃取有沒有寫 detail；逛店時 variants 記得對不對。
