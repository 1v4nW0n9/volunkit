# 微信云端验收与依赖复核

在新的云环境或 SDK 版本投入使用前，请分别记录适用后端的结果。仓库自动化只覆盖本地模拟、真实 SDK 初始化、模拟传输下的事务重试与函数构建。请在团队自己的隔离环境执行真云验收。

## 两种后端各跑一遍

1. 准备独立的经典文档数据库环境与 PG Document 环境。经典数据库需要已有可用环境。每次只在当前测试环境中新建 `volunkit_contract` 集合，关闭小程序客户端直接读写。正式的 `volunkit` 集合不参与测试。执行产生云函数和数据库用量。
2. 在仓库根目录运行 `npm ci --ignore-scripts`、`npm run contract:build`，再运行 `npm ci --prefix .local/cloud-contract --omit=dev --ignore-scripts`。将 `.local/cloud-contract` 单独部署为 **仅供控制台测试** 的临时函数，使用受支持的 Node 运行时及足够的超时设置，例如 90 秒。禁止开放 HTTP 触发器或公共调用。该函数不包含在正式安装包。
3. 在函数环境变量中设置 `VOLUNKIT_CONTRACT_ENV` 为当前 `TCB_ENV` 对应的测试环境 ID，`VOLUNKIT_CONTRACT_BACKEND` 为 `document` 或 `pg-document`。后者是操作员填写的记录标签，请在控制台确认实际类型。函数拒绝来自小程序账号的调用。没有匹配配置时返回 `NOT_CONFIGURED`。
4. 保持 `VOLUNKIT_CONTRACT_CASE` 未设置或填 `bookings`。从云端控制台用 `{}` 运行。每次会使用随机文档名。函数调用真实数据库及生产事务代码，在服务端注入不同的虚构家庭身份。`lastPlace` 让 12 户竞争最后一个名额，必须 1 次成功、11 次 `FULL`。`openPlaces` 让 30 户竞争 30 个名额，必须全部成功。两轮都要求成功数、实际记录、独立账号数和版本增量相符，同一请求重放后不重复记账。仅核对最终余量会漏掉多户都收到成功答复的问题。
5. 若需要承载大项目，另行设置 `VOLUNKIT_CONTRACT_CASE=shards`，重新部署测试配置并用 `{}` 单独运行。该项会增加云端读写用量。它在函数内生成 2,000 行虚构登记及历史备注，模拟迁出后接回约 2 MiB 的项目。第一次在最终提交前主动抛错，核对主文档和八个分片位置均保持原状。第二次用相同请求重试，核对接回内容，执行撤回并验证原内容、原暂停状态和旧分片清理。结果中 `live`、`undo` 应各为 4，`rollback`、`restored`、`cleanup` 和 `passed` 均应为真。`timingsMs` 记录各步骤的耗时，含处理逻辑和数据库调用。失败时用 `step` 和 `abortReached` 判断失败阶段，核对集合残留。此项不经过小程序传输链路。
6. 至少重复三轮，记录实际后端、SDK、函数时限、日期、各轮汇总和耗时。`passed` 为假、权限不符、超时或接口不兼容时，暂停试点并核对数据库事务的冲突语义。不可改用无事务写入。函数会尝试删除本次测试文档。超时后检查残留，并在测试结束后移除临时函数及专用测试集合。
7. 再按[真机验收](deploy.md#真机验收)验证真实多账号、小程序链路、隐私与大文件。此探针无法验证端到端微信身份、真机网络或端侧上传限制。

| 后端           | 抢名额 | 分片回滚 | 真机   | 记录                     |
| -------------- | ------ | -------- | ------ | ------------------------ |
| 经典文档数据库 | 待实测 | 待实测   | 待实测 | 填入测试日期、版本与结果 |
| PG Document    | 待实测 | 待实测   | 待实测 | 填入测试日期、版本与结果 |

## 锁文件与 SDK

`npm ci --prefix cloudfunctions/volunkit --omit=dev --ignore-scripts` 后执行 `npm run check:sdk`。脚本加载真实 `wx-server-sdk`，初始化数据库，核对实际解析到的依赖版本，试用 XML 解析器与 HTTP 客户端。该命令不访问业务数据，也不要求真实凭据。

2026-12-30 用 npm 公共公告服务复核了 `wx-server-sdk@4.0.3`、`@cloudbase/node-sdk@3.19.1`。在独立临时目录中去掉覆盖、只解析锁文件后，以下公告适用于默认依赖树。覆盖项超出了该版 SDK 的声明范围，更新前需重新运行上述冒烟测试和真云验收。

| 覆盖项                | 默认解析 | 锁定版本 | 理由                                                                                                                                                                                                                                                                      |
| --------------------- | -------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@cloudbase/database` | 1.4.3    | 1.5.1    | 避开 `lodash.set`、`lodash.unset` 旧版本，见 [GHSA-p6mc-m468-83gw](https://github.com/advisories/GHSA-p6mc-m468-83gw)、[GHSA-f23m-r3pf-42rh](https://github.com/advisories/GHSA-f23m-r3pf-42rh)、[GHSA-xxjr-mmjv-4gpg](https://github.com/advisories/GHSA-xxjr-mmjv-4gpg) |
| `axios`               | 0.27.2   | 0.36.0   | 旧版本涉及请求转发和凭据保护等公告，完整编号见下                                                                                                                                                                                                                          |
| `fast-xml-parser`     | 4.5.7    | 5.12.2   | [GHSA-474x-hrwr-fgx4](https://github.com/advisories/GHSA-474x-hrwr-fgx4)、[GHSA-7cfw-w2rf-f3jc](https://github.com/advisories/GHSA-7cfw-w2rf-f3jc)                                                                                                                        |

### Axios 0.27.2 关联公告

[GHSA-wf5p-g6vw-rhxx](https://github.com/advisories/GHSA-wf5p-g6vw-rhxx)、[GHSA-jr5f-v2jv-69x6](https://github.com/advisories/GHSA-jr5f-v2jv-69x6)、[GHSA-3p68-rc4w-qgx5](https://github.com/advisories/GHSA-3p68-rc4w-qgx5)、[GHSA-w9j2-pvgh-6h63](https://github.com/advisories/GHSA-w9j2-pvgh-6h63)、[GHSA-pmwg-cvhr-8vh7](https://github.com/advisories/GHSA-pmwg-cvhr-8vh7)、[GHSA-xhjh-pmcv-23jw](https://github.com/advisories/GHSA-xhjh-pmcv-23jw)、[GHSA-m7pr-hjqh-92cm](https://github.com/advisories/GHSA-m7pr-hjqh-92cm)、[GHSA-5c9x-8gcm-mpgx](https://github.com/advisories/GHSA-5c9x-8gcm-mpgx)、[GHSA-vf2m-468p-8v99](https://github.com/advisories/GHSA-vf2m-468p-8v99)、[GHSA-pf86-5x62-jrwf](https://github.com/advisories/GHSA-pf86-5x62-jrwf)、[GHSA-6chq-wfr3-2hj9](https://github.com/advisories/GHSA-6chq-wfr3-2hj9)、[GHSA-xx6v-rp6x-q39c](https://github.com/advisories/GHSA-xx6v-rp6x-q39c)、[GHSA-43fc-jf86-j433](https://github.com/advisories/GHSA-43fc-jf86-j433)、[GHSA-fvcv-3m26-pcqx](https://github.com/advisories/GHSA-fvcv-3m26-pcqx)、[GHSA-62hf-57xw-28j9](https://github.com/advisories/GHSA-62hf-57xw-28j9)、[GHSA-hfxv-24rg-xrqf](https://github.com/advisories/GHSA-hfxv-24rg-xrqf)、[GHSA-p92q-9vqr-4j8v](https://github.com/advisories/GHSA-p92q-9vqr-4j8v)、[GHSA-j5f8-grm9-p9fc](https://github.com/advisories/GHSA-j5f8-grm9-p9fc)、[GHSA-3g43-6gmg-66jw](https://github.com/advisories/GHSA-3g43-6gmg-66jw)、[GHSA-898c-q2cr-xwhg](https://github.com/advisories/GHSA-898c-q2cr-xwhg)、[GHSA-pjwm-pj3p-43mv](https://github.com/advisories/GHSA-pjwm-pj3p-43mv)、[GHSA-mmx7-hfxf-jppx](https://github.com/advisories/GHSA-mmx7-hfxf-jppx)、[GHSA-7q8q-rj6j-mhjq](https://github.com/advisories/GHSA-7q8q-rj6j-mhjq)、[GHSA-9fr6-4gfg-395g](https://github.com/advisories/GHSA-9fr6-4gfg-395g)、[GHSA-26pv-57r2-4g6r](https://github.com/advisories/GHSA-26pv-57r2-4g6r)。

首次安装和升级时分别执行 `npm audit`、`npm audit --prefix cloudfunctions/volunkit` 及 `npm audit --prefix labs/reuse/probes`。优先使用支持覆盖规则和锁文件的 npm，禁用包括 `protobufjs` 和 `core-js-pure` 在内的安装阶段脚本。若托管平台会重新安装依赖，需要在测试环境再次核对实际版本。上游发布已解决问题的兼容版本后，再逐项评估移除覆盖。
