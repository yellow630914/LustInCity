// intimacy 給 AI 的文字（定稿：dev/work/M10-prompt.md §2 的 P1–P6、E1、E2；之後照 dev/bugs/2026-12-23-AI-24、70、71、80 加改，
// 改了哪些見該檔 §2 末尾；P3 的 intimate_step 那一句是 AI-79 試過的字句；E2 是 AI-71 複測、partnerStopped 末兩句的前一句是 AI-70 複測試過的字句；{名字} 換成對方的名字）。

/** P1：開始指令的說明 */
export const START_DESCRIPTION =
  '主角和某人開始一段親密的互動。只有在對方已經答應或主動、而且玩家這一輪表示要繼續時才用。玩家只是邀請、試探、調情，或對方還沒回應時不要用，正文會寫對方怎麼反應。遊戲會先問玩家要怎麼寫，不用替玩家決定。' +
  '玩家同時說了過多久、去哪裡（「隔天晚上」「過了三天，晚上」「再過兩天的晚上」「回到房間」）時，先送那些指令，後面一樣要送這一個，不要把它寫進 wait 的 activity。玩家寫的是到了那時候就開始（例：「再過兩天的晚上……開始」），不是在約以後的行程。'
export const PRICE_HINT = '對方要付給主角的錢，前文已經談好數字才寫；組織派的班不寫'
export const STYLE_HINT = '玩家這一輪自己說了要哪一種才寫（steps 一步一步來、once 一次寫完、fade 帶過）'
export const LEVEL_HINT = '照【這一輪的等級】'

/** P1b */
export const LEVELS_TITLE = '這一輪的等級'
export const LEVELS = [
  'initiative：這一步誰在帶，-2 全由對方、0 差不多、2 全由主角。',
  'intensity：0 停下來說話或休息、1 溫和、2 投入、3 激烈。',
  'fit：對方喜不喜歡這樣，看他的態度與筆記：-1 不喜歡、0 看不出來、1 喜歡。',
  'mine：主角自己喜不喜歡，只看玩家怎麼說：-1 勉強、0 沒說、1 喜歡。',
].join('\n')

/** P2 */
export const ongoingNarration = (name: string, lead: string, heat: string, joy: string) =>
  [
    `這一段是親密場景，和${name}。玩家一輪說一步：`,
    `- 只寫玩家這一輪說的事和${name}的反應，停在還在進行的時刻，下一步留給玩家。`,
    '- 不收尾：不寫結束、事後、睡著、天亮，不跳時間，不替這一段作總結。要結束時遊戲會另外寫明。',
    `- 主角只做玩家這一輪說的那一件事。玩家沒說的動作（例：動手脫衣服、換個地方）、話和決定，不替主角寫；${name}問了主角什麼，就停在問完的地方，不替主角點頭或回答。`,
    `- ${name}照自己的性格、和主角的關係、今天的處境反應：可以主動、猶豫、提要求，也可以說不要或停下來。說了就真的停，不寫成半推半就。主角說停，${name}也停。`,
    '- 兩個人都清醒而且願意，這一段才繼續。',
    '',
    `此刻：${lead}。${name}${heat}，${joy}。`,
    `這只說明現在的氣氛，寫進神情與反應就好，不要寫成程度或評語，也不要照抄這幾個詞。${name}要不要繼續，看他這個人和剛才發生的事，和這幾句無關。`,
  ].join('\n')

/** P3 */
export const ongoingIntent = (name: string) =>
  `現在是親密場景（和${name}）。玩家要停下、離開、睡覺、做別的事，想跳過剩下的，或上一段正文裡${name}已經停下、離開 → end_scene。其他情形每一輪都一定要送一次 intimate_step（這個指令沒有列在上面的清單，可以直接用；玩家只說一個動作、沒有別的指令時也要送），params 寫【這一輪的等級】的四個整數，例：{"initiative":1,"intensity":1,"fit":0,"mine":0}。只是歇一下、喘口氣、說說話，還在這一段：也送 intimate_step，intensity 寫 0。` +
  `end_scene 只在主角自己要停時才送。玩家只寫了有電話、訊息、有人來找${name}、要${name}去做什麼時，不是主角要停：送 intimate_step，${name}走不走、停不停由正文寫。玩家只是說等一下、之後要做的事，也不是要停。`

/** 意圖解析接在 P3 後面（E3）：玩家自己寫了對方停下；或正文寫了停下、萃取漏記時由玩家這一輪補上。撒嬌不算；分不清算停下（最後一句未試寫） */
export const partnerStopped = (name: string) =>
  `intimate_stopped（這個指令沒有列在上面的清單，可以直接用）：玩家這一輪寫${name}說不要、不想了、要停下，或叫主角離開，或上一段正文裡${name}已經停下、離開、不願意繼續時，送這個，不要只送 end_scene；再處理玩家的其他行動。主角自己要停不算，那是 end_scene。玩家寫${name}嘴上說不要，卻笑著、抱著主角、沒有真的要停（撒嬌、害羞），不算停下，照常送 intimate_step。分不清是不是真的要停時，算停下。`

/** 主角自己走開或睡下時給正文的一句（未試寫）；同時讓安靜的一輪照常寫正文與萃取 */
export const leftHook = (name: string, slept: boolean) => `主角${slept ? '睡下了' : '走開了'}，和${name}的這一段到這裡結束`

/** 進行中的萃取（工單 §3）＋ E1 */
export const ongoingExtraction = (name: string) =>
  [
    '這一段還沒有結束：關係、態度、經歷和錢，等結束那一輪一起記。現在只記時間、衣著、物品和身上看得到的狀態。',
    `正文寫了${name}停下來、離開或不願意繼續時，用 intimate_stopped。猶豫、撒嬌、放慢不算。`,
  ].join('\n')

/** P4 */
export const endNarration = (name: string, result: string) => `這一段在這裡結束。正文寫怎麼停下來、緊接著的片刻和${name}的反應；可以寫事後，時間照常往前。${result}`

/** 結束那一輪的萃取（工單 §5） */
export const END_EXTRACTION_TITLE = '剛結束的親密場景'
export const END_EXTRACTION =
  '剛結束的一段（下面是每一輪的紀要）。整段一起記一次：關係與態度有沒有變；第一次的經歷（同一類只記一次）；留下的身體狀態。判定結果寫「已經記帳」的錢、精力和壓力不要再記。'

/** P5、P6（P6 只換第一句） */
export const plannedNarration = (fade: boolean, name: string, lead: string, joy: string, payment: string) =>
  [
    `${fade ? '寫到開始就轉場，不寫過程，接著寫之後。' : '這一段在這一篇裡寫完整，從開始寫到結束，可以寫事後。在這之前過去的時間用兩三句帶過，篇幅留給這一段；這一篇的最後一段要已經是結束之後。'}玩家沒說的重大決定不替主角做。`,
    `寫到結束時的樣子：${lead}；${name}${joy}。${payment}`,
    `${name}中途不想繼續，就照實寫成停下來，上面的結果不算。`,
  ].join('\n')

/** E2；money：這一段引擎會記錢。兩個都沒回報的不記（AI-71） */
export const plannedExtraction = (name: string, money: boolean) =>
  [
    '這一輪在 commands 裡一定要送下面其中一個（不用參數），不能兩個都不送：',
    `做完了（寫到結束，或轉場到結束之後）→ {"type":"intimate_done"}：${money ? '錢、小費、' : ''}精力、壓力由遊戲記，不要再用別的指令記。做完之後${name}才離開、接電話、睡著的，也是這一個。猶豫、撒嬌、放慢、停一下又繼續到最後，也算做完了。`,
    `沒有做完 → {"type":"intimate_stopped"}：${name}沒答應、說先去做別的事還沒開始、中途不想繼續，或被電話、別人、突發的事打斷之後沒有再繼續，寫到這一篇最後都還沒做完；這一輪的正文不是故事（例：說不能寫）也送這一個。`,
  ].join('\n')
