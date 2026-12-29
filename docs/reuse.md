# 志愿服务项目复用评估

[首页](../README.md) · [岗位试算与迁移设计](positions.md) · [依赖实测和复现步骤](../labs/reuse/README.md)

**建议先扩展岗位模型，保留现有报名事务、工时审核和独立部署方式。** 第一项值得引入的库是管理员名单预检用的 `csv-parse`。待团队明确需要多工作表导出时，再评估引入 ExcelJS。没有必要为这几项功能移植完整业务系统。

本次对照 VolunKit `0.2.0-dev`，截至 2026 年 12 月 29 日。12 个候选中，9 个有 MIT 文本且未见明显相反声明，2 个未见项目级授权，1 个仓库说明与许可文件冲突。对业务系统评估的是规则和用户操作能否独立实现。没有验证跨系统账号互认、接口兼容、原库迁移或商业关系。

**可直接验证**　在根目录执行 `npm ci`、`npm run review`，用浏览器打开 `dist/reuse.html`。切换助教人数、急救证有效期和本人意愿，再走一次调岗、审核、预约、减员及恢复。第二页可按许可状态筛选项目。研究页只读取内置示例。当前小程序仍为一场一班一岗。

## 十二项决策

点击项目名打开本次核验的 Git 树，许可列与证据列指向同一提交。npm 发布包另见[实测记录](../labs/reuse/README.md)，同名仓库的默认分支与发布包可能不同。

| 项目                                                                                                                              | 项目级许可                                                                                                              | 推荐用法和边界                                                                                                                 | 一手依据                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [ephios](https://github.com/ephios-dev/ephios/tree/a9e5ddcd9666e700bf5b1f8da8286eb5acea478d)                                      | [MIT](https://github.com/ephios-dev/ephios/blob/a9e5ddcd9666e700bf5b1f8da8286eb5acea478d/LICENSE)                       | **先实现岗位模型**。拆分岗位、报名方式和开放条件。 规则可移植。保留微信原生、JavaScript 与现有核时机制，无需 Django 或 SciPy。 | [报名与班次](https://github.com/ephios-dev/ephios/blob/a9e5ddcd9666e700bf5b1f8da8286eb5acea478d/docs/user/events/signup.rst#L4-L85) · [岗位缺口](https://github.com/ephios-dev/ephios/blob/a9e5ddcd9666e700bf5b1f8da8286eb5acea478d/src/ephios/plugins/baseshiftstructures/structure/named_teams.py#L142-L215) |
| [WebVol](https://github.com/dongdaxiaofeizao/WebVol/tree/a23fe9c81be233159acfa88e38da67b7e21db9e6)                                | [未见项目级许可](https://github.com/dongdaxiaofeizao/WebVol/tree/a23fe9c81be233159acfa88e38da67b7e21db9e6)              | 独立设计统计、名单和积分。 当前数据可做部分统计。历史发布和入队时间需要补字段，商城暂缓。                                      | [公开功能](https://github.com/dongdaxiaofeizao/WebVol/blob/a23fe9c81be233159acfa88e38da67b7e21db9e6/README.md#L9-L26) · [局部 ISC](https://github.com/dongdaxiaofeizao/WebVol/blob/a23fe9c81be233159acfa88e38da67b7e21db9e6/cloudfunctions/mcloud/package.json#L10)                                            |
| [paddy-helper](https://github.com/chonpszhou/paddy-helper/tree/ba122752011b58e124d5d1b21474ea3ac298498d)                          | [MIT](https://github.com/chonpszhou/paddy-helper/blob/ba122752011b58e124d5d1b21474ea3ac298498d/LICENSE)                 | 借鉴用户授权、通知和任务归属。 新建活动群发与退出后单独提醒不同。保留本场权限、站内信和人工联络。                              | [通知与权限](https://github.com/chonpszhou/paddy-helper/blob/ba122752011b58e124d5d1b21474ea3ac298498d/cloudfunctions/activity/index.js#L49-L128) · [任务认领](https://github.com/chonpszhou/paddy-helper/blob/ba122752011b58e124d5d1b21474ea3ac298498d/miniprogram/utils/store.js#L1225-L1252)                 |
| [CheckIn](https://github.com/nh511/CheckIn/tree/390c96e9b01aa8b23b8a83993ea7bbbceb66e1e5)                                         | [MIT](https://github.com/nh511/CheckIn/blob/390c96e9b01aa8b23b8a83993ea7bbbceb66e1e5/LICENSE.md)                        | 借鉴名单预检、分组和补签流程。 用稳定身份和审核留痕替代按姓名认领。不引入 Spring Boot、Redis 或默认定位。                      | [导入](https://github.com/nh511/CheckIn/blob/390c96e9b01aa8b23b8a83993ea7bbbceb66e1e5/server/src/main/java/com/checkin/service/NameListService.java#L18-L50) · [唯一约束](https://github.com/nh511/CheckIn/blob/390c96e9b01aa8b23b8a83993ea7bbbceb66e1e5/server/src/main/resources/schema.sql#L50-L58)         |
| [wechat-booking-miniprogram](https://github.com/h300579/wechat-booking-miniprogram/tree/ca02566530d0985a16bda8a250c7591f2903a8d5) | [许可冲突](https://github.com/h300579/wechat-booking-miniprogram/blob/ca02566530d0985a16bda8a250c7591f2903a8d5/LICENSE) | 独立验证并发占位、撤销、重放。 时段占用可类比名额占用。家庭要同时锁定儿童与总人数，继续使用现有事务。                          | [预约行为](https://github.com/h300579/wechat-booking-miniprogram/blob/ca02566530d0985a16bda8a250c7591f2903a8d5/README.md#L22-L26) · [许可矛盾](https://github.com/h300579/wechat-booking-miniprogram/blob/ca02566530d0985a16bda8a250c7591f2903a8d5/README.md#L100-L102)                                        |
| [WXAPP-REGISTER](https://github.com/TCloudBase/WXAPP-REGISTER/tree/01db2c95ea2d53866a4d2494bfcec398bc5e2016)                      | [未见项目级许可](https://github.com/TCloudBase/WXAPP-REGISTER/tree/01db2c95ea2d53866a4d2494bfcec398bc5e2016)            | 保留原生报名和审批，按需增加表单字段。 采用版本化字段白名单和云端校验，不依赖外部模板或数据库。                                | [公开功能](https://github.com/TCloudBase/WXAPP-REGISTER/blob/01db2c95ea2d53866a4d2494bfcec398bc5e2016/readme.md#L3-L12) · [局部 ISC](https://github.com/TCloudBase/WXAPP-REGISTER/blob/01db2c95ea2d53866a4d2494bfcec398bc5e2016/cloudfunctions/quickstartFunctions/package.json#L10)                           |
| [Node CSV](https://github.com/adaltas/node-csv/tree/6d2be8c92db32af397aaad0303c0b0f9ed803ed1)                                     | [MIT](https://github.com/adaltas/node-csv/blob/6d2be8c92db32af397aaad0303c0b0f9ed803ed1/LICENSE)                        | **首选 csv-parse 做只读预检**。 按包引入。现有 CSV 导出够用，不必改写。                                                        | [子包说明](https://github.com/adaltas/node-csv/blob/6d2be8c92db32af397aaad0303c0b0f9ed803ed1/README.md#L13-L31)                                                                                                                                                                                                |
| [ExcelJS](https://github.com/exceljs/exceljs/tree/5bed18b45e824f409b08456b59b87430ded023ab)                                       | [MIT](https://github.com/exceljs/exceljs/blob/5bed18b45e824f409b08456b59b87430ded023ab/LICENSE)                         | 按需用于受控环境的多表导出。 实验已通过。默认依赖有告警，暂缓任意 XLSX 上传，不进入前端。                                      | [读写缓冲区](https://github.com/exceljs/exceljs/blob/5bed18b45e824f409b08456b59b87430ded023ab/README.md#L2161-L2190)                                                                                                                                                                                           |
| [TDesign MiniProgram](https://github.com/Tencent/tdesign-miniprogram/tree/be3e036837647f6d97338c217049bcc727a4a6e2)               | [MIT](https://github.com/Tencent/tdesign-miniprogram/blob/be3e036837647f6d97338c217049bcc727a4a6e2/LICENSE)             | 先评估日期时间选择器。 保留原生基础控件和品牌配置器。核实包体、外部字体和离线适配成本后再接入。                                | [组件说明](https://github.com/Tencent/tdesign-miniprogram/blob/be3e036837647f6d97338c217049bcc727a4a6e2/README-zh_CN.md#L41-L65)                                                                                                                                                                               |
| [wxml2canvas-2d](https://github.com/ChrisChan13/wxml2canvas-2d/tree/99c432e9791d8a98ceff32aa4490ec8f30e2a0fb)                     | [MIT](https://github.com/ChrisChan13/wxml2canvas-2d/blob/99c432e9791d8a98ceff32aa4490ec8f30e2a0fb/LICENSE)              | 纪念卡保存图片有需求时试用。 优先前台画布，失败时保留原卡片。仍需跨机型实测。                                                  | [绘制与导出](https://github.com/ChrisChan13/wxml2canvas-2d/blob/99c432e9791d8a98ceff32aa4490ec8f30e2a0fb/README.md#L98-L130) · [设备限制](https://github.com/ChrisChan13/wxml2canvas-2d/blob/99c432e9791d8a98ceff32aa4490ec8f30e2a0fb/README.md#L340-L345)                                                     |
| [miniprogram-simulate](https://github.com/wechat-miniprogram/miniprogram-simulate/tree/3ac907bfc583f3aa6c657503c033a16431ffefc3)  | [MIT](https://github.com/wechat-miniprogram/miniprogram-simulate/blob/3ac907bfc583f3aa6c657503c033a16431ffefc3/LICENSE) | 只用于自定义组件的开发测试。 当前主要是页面。保留原测试，待有正式组件且依赖兼容后再纳入默认流程。                              | [模拟方式](https://github.com/wechat-miniprogram/miniprogram-simulate/blob/3ac907bfc583f3aa6c657503c033a16431ffefc3/README.md#L10-L14)                                                                                                                                                                         |
| [微信官方小程序示例](https://github.com/wechat-miniprogram/miniprogram-demo/tree/80d190027983e549c229c34558dce1fe959eda90)        | [MIT](https://github.com/wechat-miniprogram/miniprogram-demo/blob/80d190027983e549c229c34558dce1fe959eda90/LICENSE)     | 参考接口和交互顺序。 使用自有模板，在用户点击后逐个检查模板授权，不照搬示例标识或通知参数。                                    | [订阅示例](https://github.com/wechat-miniprogram/miniprogram-demo/blob/80d190027983e549c229c34558dce1fe959eda90/miniprogram/packageAPI/pages/api/subscribe-message/subscribe-message.js#L10-L47)                                                                                                               |

## 优先级和验收

1. **先验证多岗位。** 一场亲子导赏中，领队 1 人、助教 3 人、摄影 1 人，仍可能缺安全保障。用[四岗示例](../labs/reuse/scenario.json)验证缺口、本人意愿、复核和原预约不丢失。进入正式版本前，须打通模板版本、命令、授权、原生界面与离线配置器。
2. **再做台账与名单。** 先上线只读人数核对和 CSV 预检。如果团队确实需要多个工作表，再单独评估 ExcelJS 的维护与内存成本。补签和工时核定必须分开审计。
3. **按团队能力接入微信提醒。** 需要可用模板、用户授权、受控的收件地址和人工兜底。缺一项就维持站内消息，避免把“已请求”显示成“已送达”。
4. **由产品需求触发扩展。** 复杂表单、纪念卡保存和组件级测试分别评估。积分、商城、定位和跨团队共享均无须作为基础部署条件。

## 各业务流程怎样兼容

### 岗位与资质

ephios 的[命名团队](https://github.com/ephios-dev/ephios/blob/a9e5ddcd9666e700bf5b1f8da8286eb5acea478d/src/ephios/plugins/baseshiftstructures/structure/named_teams.py#L147-L189)按组分别统计，适合领队、助教、摄影和安全保障。[资质组合](https://github.com/ephios-dev/ephios/blob/a9e5ddcd9666e700bf5b1f8da8286eb5acea478d/src/ephios/plugins/baseshiftstructures/structure/qualification_mix.py#L60-L125)和[排班算法](https://github.com/ephios-dev/ephios/blob/a9e5ddcd9666e700bf5b1f8da8286eb5acea478d/src/ephios/core/services/matching.py#L123-L215)适合分析能否补位。把两者组合时应保留“已确认”和“可以这样安排”两种不同的结果。建议只能展示给授权人员，不能占用岗位或启用邀请。

ephios 的[工时统计](https://github.com/ephios-dev/ephios/blob/a9e5ddcd9666e700bf5b1f8da8286eb5acea478d/src/ephios/core/views/workinghours.py#L68-L101)包含已确认参与的时段和手动记录，[审批处理](https://github.com/ephios-dev/ephios/blob/a9e5ddcd9666e700bf5b1f8da8286eb5acea478d/src/ephios/core/consequences.py#L85-L165)另有工时及资质处理机制。VolunKit 保留签到后由负责人核定实际分钟的口径。详细规则、旧模板兼容方式和试算边界见[岗位设计](positions.md)。

### 月报、积分与自定义报名

WebVol 的[公开功能](https://github.com/dongdaxiaofeizao/WebVol/blob/a23fe9c81be233159acfa88e38da67b7e21db9e6/README.md#L9-L26)可转成以下报表定义。统一采用 UTC+8 的半开月份区间，以同一时点的数据生成，明确标注是当前有效量还是期间发生量。

| 指标       | 可用记录                                                            | 易误读之处                                                                     |
| ---------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| 入队与活动 | `members.at` 为当前申请时间，`events.createdAt` 为创建时间          | 退回重提会更新申请时间。不能代替首次入队或首次发布。准确月报需保留这些独立事件 |
| 岗位报名   | `shift.participants` 的提交时间、成员标识和状态                     | 区分提交次数、去重人数、待审和当前有效人次。取消重报可有多条记录               |
| 家庭预约   | 已确认的 `shift.bookings`                                           | 按户、成人、儿童、总人数分列。取消后的有效名单不含该户，不采集儿童姓名         |
| 签到与工时 | `checkedAt` 按参与记录计次，`records.approvedAt` 按核定月份汇总分钟 | 同一个月可以签到但没有核定。跨月核定要能和活动月份分开查看                     |

积分如果启用，应由有效核定结果产生单独流水，按结果编号去重，更正时写反向流水。人工奖励需记录来源、操作者与原因，兑换要单独检查余额和库存。不可修改已核定分钟来调整积分，排行榜也不宜默认公开。

WXAPP-REGISTER 的[公开功能](https://github.com/TCloudBase/WXAPP-REGISTER/blob/01db2c95ea2d53866a4d2494bfcec398bc5e2016/readme.md#L3-L12)适合复用为“填写、提交、审核、退回、重提”的操作规范。现有入队与活动审核可继续使用。若需自定义报名，给每个字段定义稳定键、类型、长度、必填条件和可见角色，随模板快照固定。云端按白名单拒绝额外字段，限制导出范围，表单不得授予身份、权限或资质。避免从配置运行任意脚本。

### 抢位、重试与取消

预约项目的[预约行为](https://github.com/h300579/wechat-booking-miniprogram/blob/ca02566530d0985a16bda8a250c7591f2903a8d5/README.md#L22-L26)可作为验收目标。现有[服务适配器](../cloudfunctions/volunkit/service.js)在事务内读当前状态，由[规则](../core/rules.js)同时检查邀请、开放状态、身份互斥、成人和儿童数量。取消改变原记录状态，余量由有效记录计算。

[本地事务模拟](../tests/cloud.test.js)先占 7 个儿童名额，再由 50 户各申请 1 个。1 户成功，49 户满额，成功请求重放不会重复占位。取消后下一户可报名，重放旧取消指令不会释放新名额。测试只验证事务逻辑，未测云端吞吐量。

下一步应在[命令处理](../core/engine.js)中强化幂等键。当前按账号与请求编号重放，同时核对操作类型和场次，未校验同一场同一操作的全部参数。修改人数时客户端必须更换编号。扩展时应校验规范化请求的一致性，不把邀请、签到码或表单原文额外写入审计。现阶段仍受单文档 **800 KiB** 写入保护限制，扩大试点前见[部署验收](deploy.md)。

### 名单、签到与补签

CheckIn 的[导入](https://github.com/nh511/CheckIn/blob/390c96e9b01aa8b23b8a83993ea7bbbceb66e1e5/server/src/main/java/com/checkin/service/NameListService.java#L18-L50)按工作表行读取名单与分类，[签到](https://github.com/nh511/CheckIn/blob/390c96e9b01aa8b23b8a83993ea7bbbceb66e1e5/server/src/main/java/com/checkin/service/CheckInService.java#L24-L85)包含名单归属、姓名比对和补签条件，[唯一约束](https://github.com/nh511/CheckIn/blob/390c96e9b01aa8b23b8a83993ea7bbbceb66e1e5/server/src/main/resources/schema.sql#L50-L58)按活动和名单项控制重复。VolunKit 应继续使用可信身份与参与记录。同名、换昵称、代报名和跨团队导入时，姓名都不能单独证明身份。

- 导入先给管理员显示预检结果。已有成员需核对本团队标识和称呼。没有标识的旧名单进入待人工核对区，不能自动创建账号、授予角色、生成签到或核定工时。
- 现场按班次、岗位和分组查看名单。按参与记录保证签到唯一，保留现有短时签到码和尝试上限。默认不采集定位。
- 补签可单独建申请，保存参与编号、原因、申请人、时间与必要凭据引用。限本场已确认成员，禁止自审，重复申请、已有签到或已结算时拦截。通过后追加有来源的更正记录，保留原事实。负责人另行核时，历史更正需独立审计。**本次只验证名单预检，没有启用补签。**

### 通知、邀请与筹备任务

paddy-helper 的[通知与权限](https://github.com/chonpszhou/paddy-helper/blob/ba122752011b58e124d5d1b21474ea3ac298498d/cloudfunctions/activity/index.js#L49-L128)按圈子过滤订阅者，查询上限为 100，[通知时机](https://github.com/chonpszhou/paddy-helper/blob/ba122752011b58e124d5d1b21474ea3ac298498d/cloudfunctions/activity/index.js#L189-L193)对应新建活动。它的[任务认领](https://github.com/chonpszhou/paddy-helper/blob/ba122752011b58e124d5d1b21474ea3ac298498d/miniprogram/utils/store.js#L1225-L1252)和[海报](https://github.com/chonpszhou/paddy-helper/blob/ba122752011b58e124d5d1b21474ea3ac298498d/miniprogram/pages/poster/poster.js#L409-L430)也可以拆成独立需求。VolunKit 的场次、家庭邀请、参与和任务需要不同权限。物料认领要在服务端确认唯一负责人，不能靠客户端覆盖整场活动，认领也不产生服务分钟。

微信[订阅示例](https://github.com/wechat-miniprogram/miniprogram-demo/blob/80d190027983e549c229c34558dce1fe959eda90/miniprogram/packageAPI/pages/api/subscribe-message/subscribe-message.js#L10-L47)演示接口调用。实际应遵循官方类型定义中的[用户触发和模板限制](https://github.com/wechat-miniprogram/api-typings/blob/f0ebbc3392b6abd50d1edf5f7bd1784d4f62137f/types/wx/lib.wx.api.d.ts#L31069-L31083)与[逐模板返回值](https://github.com/wechat-miniprogram/api-typings/blob/f0ebbc3392b6abd50d1edf5f7bd1784d4f62137f/types/wx/lib.wx.api.d.ts#L31102-L31113)。本次未能直接读取开发者文档站，接入前须按当时的模板资质、一次性或长期订阅规则和真机表现复核。

实验只针对普通一次性模板，接受 `accept`。`reject`、`ban`、`filter` 都不能发送。语音和强提醒模板另有成功状态 `acceptWithAudio`、`acceptWithAlert`，本实验未接入，不能把普通模板的判断泛化到它们。

1. 领队主动点击订阅，逐模板核对返回结果。仅对允许的模板、用户和团队登记发送资格。一次性授权按最多一次机会处理，接口返回成功不代表用户同意，客户端标记不能证明可投递。
2. [现有云端](../cloudfunctions/volunkit/service.js)保存由 AppID 和 OpenID 生成的内部标识，无法用它直接推送。真实发送前需建立单独的服务端收件映射，限定访问、加密存储、保留期限和撤回清理，避免向小程序或日志暴露原标识。实际收件人取自本场负责人的可信绑定。
3. 取消岗位和站内通知在同一事务提交。若同时触发暂停，可保留两条站内消息，微信按同次取消、同场、同收件人合并成一项。提交后再由发送端重新检查权限、时效和授权，原子认领，事务重试中不调用外部 API。
4. 无授权或不可达就保留站内通知。请求失败或超时保留结果待核对，避免不确定时重复发送。不能因为通知异常回滚取消和暂停。紧急减员需要人工群内补招或电话联络，避免公开成员信息。

[通知实验](../labs/reuse/notification.js)只演示去重、认领和回执状态。没有收件地址、定时发送器、微信调用或真实送达验证。

## 许可与再分发

- 对明确采用 MIT 的文件，修改、整合或分发时随副本或实质部分保留原版权和完整许可文本，包括免责条款。VolunKit 自身的 [MIT](../LICENSE) 不能代替上游声明。CheckIn 保留的署名格式为 `[2026] [czw]`，miniprogram-simulate 的版权行仅有年份。如需抽取，保留原文并核对归属。
- WebVol 与 WXAPP-REGISTER 在本次完整文件树及根说明中未找到覆盖全项目的许可。两个云函数各自的 `package.json` 标有 ISC，不据此推断其他文件可分发。参见 [GitHub 的无许可证说明](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/licensing-a-repository)。
- 预约项目锁定 `h300579/wechat-booking-miniprogram`，因为其说明与给出的冲突特征一致。同名仓库的结论不可混用。[MIT 文件](https://github.com/h300579/wechat-booking-miniprogram/blob/ca02566530d0985a16bda8a250c7591f2903a8d5/LICENSE)和[未指定许可的说明](https://github.com/h300579/wechat-booking-miniprogram/blob/ca02566530d0985a16bda8a250c7591f2903a8d5/README.md#L100-L102)同时存在，本次不裁定效力。三项存疑项目均只取公开描述的业务目标，用自己的规范、代码和测试实现，暂不复制、翻译或改写其源文件、页面、文案、图标、样例数据和素材。若要抽取，先取得明确覆盖目标版本、文件和再分发用途的书面许可。
- 发布前按实际安装包和最终产物核实版本、完整性、嵌套依赖、字体、图标、图片、商标与外部服务条款。按分发路径整理第三方声明并包含在交付包中。记录上游、修订、文件范围、改动、许可与复核人。本分支没有移入第三方业务源码或素材，候选库只在独立实验中由使用者安装。

这是工程选型记录。涉及授权争议、品牌使用或用户数据迁移时，需结合实际用途另行确认法律与隐私要求。
