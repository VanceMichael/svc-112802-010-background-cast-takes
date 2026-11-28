# 制片服务：招募、工时、送版与结款对到同一场戏

`lib/service.mjs` 的 `ProductionService` 是业务核心，`lib/server.mjs` 提供 HTTP 接口，
`lib/seed.mjs` 用 `fixtures/` 的来源资料装配演示场景（缺少的演练字段在 seed 内注明，不改来源文件）。

```shell
npm run serve   # 启动 HTTP 服务（默认 8080，载入演示数据）
npm run demo    # 打印全流程演练
npm test        # 规则测试
```

## 业务规则

### 招募
- 邀约（call）含准确的工作日期、驻场计酬约定（受理时指定劳务约定版本）和可使用影像的范围；
  演员对 `workDate` / `payTerms` / `imageScope` 三项**分别确认**，三项齐全才关闭"邀约待确认"。
- 确认影像范围即生成该轮拍摄（`shootOf` = 邀约编号）在这些用途上的授权。
- 补拍重新征集：原演员可接新单，也可由别的招募方（`group`）派人，规则相同。
- 排班取消只关闭未发生的待办（邀约待确认）；已发生的考勤与已结款项不受影响。

### 实到工时
- 签入/签出/到场等候重建为区间；到场等候与入镜工作同样计酬，未入镜不影响。
- 同一演员的同一分钟只计酬一次：跨邀约重叠时，分钟归属现场确认在先的区间
  （区分原组加班与新组已开始等待），另一方记"重叠不计"。
- 迟到的工时更正先核对已有签入签出：结构冲突或涉及已结算班次的更正不直接生效，
  留"工时更正待签认"给现场制片签认（批准/驳回）。
- 未闭合区间（有签入无签出等）记"考勤待补签"，未闭合的班次不能结算。

### 剪辑送版
- 送版按用途（电视剧/宣传片）提交镜头清单；发行责任人可查出清单中
  缺授权的可公开辨认表演者（`GET /submissions/:id/missing-authorizations`）。
- 补拍替换只作用于指定送版：正片换了新镜头，仍在宣传片里的原演员授权要求不变，
  新演员的授权不能顶替原演员。
- 授权只覆盖明确适用的拍摄与用途：后补同意必须指明先前哪次拍摄（`takes` 或 `shootOf`）
  及哪个用途；登记新版本条款本身不为另一轮拍摄或另种用途开绿灯。
- 出演记录更正后自动重核所有相关送版，缺口待办随之开立或关闭。
- 已交外部发行方的送版稽核发现仍有未授权画面：状态转"停投"（禁止再次投递）并记
  "待换版"（等待发行方），对方确认替换后才关闭。稽核同时报告"交付当时"的授权状态。

### 结款
- 付款 = 驻场保底（`minimumCents`）+ 超时分钟 × `overtimePerMinute`，凭据保留到人和班次。
- 签过另计使用费条款的，按各发行用途实际采用的镜头和授权分别计算
  （费率取该演员约定此用途的最新条款版本）；未授权的画面不计使用费。
- 换版不追扣已发生的基础工时；另计报酬变化时生成差额调整（`refreshUsageFees`），
  对原付款解释差额，基础部分不变。
- 全部与他组重叠、可计酬分钟为零的班次不能重复结算。

### 角色视图
- 演员：`GET /people/:person/statement?callRef=` 按邀约查实际工时、作品用途和应收。
- 剪辑：`GET /takes/:id/disposition` 只可见素材授权处置，不含计酬。
- 制片主管：`GET /pending` 按等待对象（演员/剪辑/发行方/现场制片）分组定位待办。

演示未做身份鉴别；各角色应只使用对应视图端点。

## HTTP 接口

| 方法与路径 | 说明 |
| --- | --- |
| `POST /calls` | 发邀约（scene、workDate、dayClass、plannedMinutes、group、imageScope） |
| `POST /calls/:id/accept` | 演员接单（person、agreementRef） |
| `POST /calls/:id/confirm` | 逐项确认（person、item ∈ workDate/payTerms/imageScope） |
| `POST /calls/:id/cancel` | 取消排班（只关闭未发生的待办） |
| `POST /attendance` | 现场考勤（workRef、person、kind ∈ 签入/签出/到场等候、signedAt） |
| `POST /attendance/corrections` | 迟到的工时更正（可带 corrects 指明更正对象） |
| `GET /scenes/:scene/people/:person/reconciliation` | 同一场戏下按邀约核对实到工时 |
| `POST /takes` | 登记镜头（appears、shootOf、references 等） |
| `POST /takes/:id/appearance` | 出演记录更正（自动重核相关送版） |
| `GET /takes/:id/disposition` | 剪辑视图：素材授权处置 |
| `POST /submissions` / `POST /submissions/:id/submit` | 建送版（usage、takes）并提交 |
| `POST /submissions/:id/replace` | 补拍替换镜头（只影响本送版） |
| `POST /submissions/:id/deliver` | 交付外部发行方 |
| `POST /submissions/:id/audit` | 稽核已交付送版（必要时停投并记待换版） |
| `POST /submissions/:id/confirm-replacement` | 发行方确认替换后关闭待办 |
| `GET /submissions/:id/missing-authorizations` | 发行责任人查缺授权 |
| `POST /consents` | 后补同意（person、usage、takes 或 shootOf、agreementRef） |
| `POST /payments` | 按班次结算（callRef、person） |
| `POST /payments/:id/refresh` | 重核另计报酬，对原付款解释差额 |
| `GET /people/:person/statement?callRef=` | 演员视图 |
| `GET /pending` / `POST /pending/:id/resolve` | 制片主管待办板与签认 |

时间输出统一为 UTC ISO 字符串；金额单位为分。
