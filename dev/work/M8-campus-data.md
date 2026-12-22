# M8-campus-data

- 交給：lic-data
- 目標：學校、選修與進修班的課程目錄、開局的「學生」與「住宿舍」、宿舍這個住處與兩位室友。
- 設計書出處：09 章 §1、§4.1、§7；15 章 §3 ①；04 章 §9；`dev/work/M8-overview.md` §7；ADR 0049 §5、§6
- 層：世界觀資料
- 前置：`M8-stage-data`（同樣改 `base.json`，要排在它後面）、`M8-start`
- 可以改的路徑：`engine/src/worlds/lustincity/data/base.json`、`engine/tests/`（多了地點與人物造成的期望）
- 不可以做的事：
  - 不用真實的校名、地名、人名、品牌。人物都是年滿 18 歲的大學生或教職員，寫明確的年齡，不得出現反面的年齡字眼。
  - 不寫窮學生劇本的債務、助學貸款、獎學金、學姐的鉤子（M10）。
  - 新人物不得被別的資料引用，只有開局的項目可以列他們。
  - 宿舍的規矩只寫在描述，不做門禁時段、不做查寢。
  - 不 commit。
- 驗收測試：`engine/tests/pending/M8-campus-data.test.ts`（`M8-start` 寫）

## 要加的

| 區塊 | 內容 |
|---|---|
| `locations` | `university_dorm`「滬海城市大學宿舍」，上層 `university`、5 分鐘。描述：四人間、上床下桌、隔音差；晚上十一點關大門，晚歸要叫醒宿管阿姨 |
| `modules.courses.terms` | 8 週、休 1 週 |
| `modules.courses.schools` | `huhai`：滬海城市大學、地點 `university`、一句校風 |
| `modules.courses.catalog` | **選修 8 門**（`elective`）：種類分散，時段分散在平日白天與晚上，每門一週一到兩次；**進修班 1 門**：夜間進修班，週二、週四 19:00-21:00，6 週，學費參考 ¥3,600 |
| `modules.courses.places` | `university`、`fsic_b3_inner`（培訓班從這裡成卡，沒有固定時段） |
| `modules.courses.interruptions` | 兩個，每小時 0.04：老師點到主角回答；旁邊的同學搭話。文字不提特定的課 |
| `modules.contract` | 範本 `lease_dorm`（`kind: 'lease'`、每月住宿費 ¥200、住宿規定兩條，寫明限在校學生） |
| `modules.housing.places` | `university_dorm`：`lease_dorm`、宿管、睡眠 0.85 |
| `characters` | 室友兩位，20、21 歲，常駐宿舍，各一到兩句 |
| `start.options` | 見下 |

## 開局的兩個項目

| 項目 | 內容 |
|---|---|
| `student`「學生」 | 描述換成「在滬海城市大學念書，……」；`modules.courses.school`：`huhai`、「廣告系大三」；`picks`：從 `catalog` 挑 `elective` 的，寫到 `take`，標題「這學期的選修」，預設兩門 |
| `dorm`「住宿舍」，要先勾 `student` | 地點、`npcIds`（兩位室友）；`housing.homes`；`contract` 的 `lease_home` 改用 `lease_dorm`；`economy` 的 `rent` 換成住宿費 ¥200，`utilities` 換成手機通訊費 ¥60（這幾個的 id 都不變，靠同 id 取代）；`inventory` 的兩個容器搬到宿舍（id 不變，衣物不用動）；`phone` 的聯絡人；`relations`：兩位室友，`roommate_zhou` 寫 `null` |

只勾 `student` 時照舊住老小區合租房，周以寧還在。

## 驗收條件

- 世界資料檢查沒有問題；選修的時段都看得懂，任意兩門最多撞一次。
- 三種開局（都不勾、學生、學生加宿舍）都開得起來：住處、衣櫃、房租、室友、聯絡人對得上；`old_compound` 在住宿舍時不是住處。
- 都不勾時的開局和現在一字不差。
- 移除任一位室友不丟錯。
