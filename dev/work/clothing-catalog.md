# 服裝庫（2026-12-24）

設計：05 章 §6.6。資料：`engine/src/worlds/lustincity/data/clothing.json`（1035 款）。測試：`engine/tests/clothing-catalog.test.ts`。

## 動到商店以外的地方（合併時留意）

- `kernel/types.ts`、`kernel/kernel.ts`、`pipeline/actions.ts`：`ActionDef.prepare`。
- `kernel/types.ts`、`prompts/defaults.ts`：`CrowdDef.kind` 多一種 `classify` 與它的角色說明；`tests/M9-core-a.test.ts` 的期望值跟著加。
- `inventory/present.ts`、`inventory/commands.ts`：`create_item` 收 `exposure`、`formality`（不列在說明裡，只有商店會送）。
- `shop/commands.ts`：`buy` 本身沒改，只有 `itemParams` 多帶兩個欄位。`base.json` 只改衣櫃的部位（飾品加 `many`、四個穿環部位）。
- `wardrobe`：部位的 `many`、`shownBy`；`outfit_changed` 多一個可省略的 `many`；脫下時依部位可以一次好幾件（05 章 §4.1、INV-48）。
- `kernel/types.ts`、`kernel/kernel.ts`：`PanelButtonDef.then`（App 動作做完再跑一種 `CrowdDef`）；`ui/…/PanelSections.vue` 認得 `app` 的按鈕與 `then`；`wardrobe.slots` 查詢。
- 顏色或細節：`inventory` 的 `ItemInstance.detail`、`create_item.detail`、`set_item_detail`；`buy` 多一個可省略的 `detail`；`wardrobe` 的 `markedName`；`PanelButtonDef.ask` 多 `options`、`optional`（可以不填的照樣試算）；`PanelSections.vue` 畫現成的答案。
- 情趣用品（05 章 §3.4）：新模組 `modules/common/toys`、資料 `data/toys.json`、`base.json` 兩個部位；`inventory`：種類「情趣用品」、`use`、`power`、組件 `toy`、`bulky`（`create_item` 的落點、`move_item` 的檢查）；`shop`：商品的 `use`、`power`，搜尋只在有 `rotate` 的店出現，固定商品依用法分節。測試 `engine/tests/toys.test.ts`。
- 搜尋其他商品：`shop/find.ts` 的 `shopHits(ctx, query)`（`present.ts` 用；主 session 會接到 `crowd.ts`，對得到時不請 AI 補）。電子用品：`data/tech.json`。測試 `engine/tests/shop-find.test.ts`。
- 直播設備加成（使用者決定 2026-12-24，10 章 §5.2）：`livestream` 的 `types.ts`、`data.ts`、`logic.ts`（`gearHere`、`boostFor`、`gearBoost`）、`host.ts`（`live_begin` 記 `gear`）、`view.ts`；`base.json` 的 `livestream.rigs`、`kinds.needs`。
- 物品描述給正文（使用者決定 2026-12-24，05 章 §5）：`wardrobe/present.ts` 的 `wornDetails`、`wardrobe/inv.ts` 的 `description`、`toys/present.ts` 的 `mentioned`。每件最多 40 字、最多 12 件。
- 聊天室看得到穿著（使用者決定 2026-12-24，10 章 §5.4）：`wardrobe.seen` 查詢（`look.ts` 的 `seenOf`、`descriptionOf`）、`livestream/chat.ts` 的 `DRESSED`。
- 會震動的款式有開關（使用者決定 2026-12-24，05 章 §3.4）：款式的 `power: true`（`shop/catalog.ts` 的 `goodsFrom`），`inventory/commands.ts` 的 `narrativeComponents` 讓穿戴的情趣用品保留風格與暴露度。以前買的仍是一般衣物，沒有開關。
- 刺青與紋身（使用者決定 2026-12-24，07 章 §2.8）：模組 `common/tattoos`、資料 `data/tattoos.json`（位置 26、圖案 76、貼紙 16、一間刺青店）。使用者的話：「附在身體上的一個欄位」「紋身是暫時性的」「（刺青的）清空修改都相對自由是指對 AI 來說」「玩家要調整還是要透過訪問商店或透過正文調整」「紋身則是可以自由清空、或用替換（紋身貼紙或商店）」。

## 等真 AI 驗證的情境（額度用完，還沒跑）

1. 商圈、夜市、百貨專櫃、精品、花店各開一次：風格與檔次選得合不合理，花店是不是回空的。
2. 正文是不是照參考款式的名稱與價格寫，還是整份照抄 15 款；有沒有寫清單以外的。
3. 萃取記下的商品名稱對不對得回款式；清單以外的衣物有沒有寫部位、買了穿不穿得上。
4. 情趣店、內衣店：便宜的模型會不會拒答；拒答時照樣開店。
6. 飾品：正文寫多戴一條、換一條時，萃取有沒有分對（換的要另外記 `take_off`）；乳環、臍環被衣服遮住時，正文會不會讓旁人看到。
7. 網購搜尋：AI 補的款式合不合搜尋的字（顏色、材質）、部位寫得對不對、價格合不合理；搜尋情趣款會不會拒寫；搜尋「耳機」這種不是穿戴的東西時有沒有照說明不寫。
8. 顏色或細節：正文寫衣服時照不照括號裡的顏色；打字「買那件旗袍，要墨綠的」時意圖解析有沒有寫 detail；正文拿到新衣服時萃取有沒有寫 detail；逛店時 variants 記得對不對。
9. 情趣用品：正文拿到時萃取有沒有寫種類、用法、開關與部位；開著時正文會不會寫、旁人會不會莫名其妙知道；遙控器在別人手上時那個人會不會自己按、按了有沒有記；打字「把跳蛋打開」「用砲機」的意圖解析；便宜的模型與正文模型會不會拒寫。
10. 描述給正文：會不會每一輪都把整身衣服重寫一遍；遮住的有沒有讓旁人看到；描述和顏色不同時有沒有照括號；用到的情趣用品寫不寫得出描述的細節。
11. 聊天室看得到穿著：(a) 正文沒寫到衣服，跑 10 次，每次聊衣服的留言要在 1 則以內；(b) 正文寫了換裝或展示，跑 10 次，留言有沒有聊到衣服的細節；(c) 正文寫鏡頭關著、只有聲音，不該有人看到衣服；(d) 裡面穿了看不到的東西時，不該有人知道。
12. 刺青與紋身：(a) 在刺青店只問價、看圖案，不該送 get_tattoo；說定了才送，錢只扣一次；(b) 別人提議、玩家沒答應，不該記成新刺青；(c) 正文把已有的刺青改了、除掉了，有沒有照記；(d) 同一個刺青有沒有又用 note_body_change 記進特徵；(e) 遮住的刺青，旁人與聊天室不該看到；(f) 打字說貼貼紙，有沒有送 apply_sticker。
