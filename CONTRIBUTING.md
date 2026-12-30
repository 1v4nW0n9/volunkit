# 开发与验证

[配置手册](docs/configuration.md) · [架构与扩展](docs/architecture.md) · [数据与安全](SECURITY.md)

## 反馈问题或分享模板

欢迎用内置样例复现问题，在 Issue 中写明版本、使用方式、角色、操作步骤、预期和实际结果。分享业务模板时，请附上虚构的演练数据、处理例外的方法，以及一条其他团队能独立验证的验收步骤。

Issue、PR、附件和提交历史对所有人可见。请勿上传真实名单、地址、邀请链接、登录码、交接文件、数据库、私有配置或未脱敏的截图。提交前也请检查 Git 作者邮箱，想隐藏个人邮箱的贡献者可以使用 [GitHub 的 noreply 地址](https://docs.github.com/zh/account-and-profile/how-tos/email-preferences/setting-your-commit-email-address)。安全问题请按[私密报告说明](SECURITY.md#报告问题)处理。

## 开始开发

建议安装 Node.js 24 LTS 和随附的 npm。首次安装依赖需要访问 npm 仓库。根目录、云函数和[可选的第三方实验](labs/reuse/README.md)各自拥有锁文件。

```sh
npm ci --ignore-scripts
npm ci --prefix cloudfunctions/volunkit --ignore-scripts --omit=dev
npm run check:sdk
npm run check
npx playwright install chromium
npm run test:ui
```

[自动化检查](.github/workflows/check.yml)验证三份锁文件、真实 SDK 初始化、微信测试函数构建、业务与浏览器回归，并对比公共离线入口。真实数据库验证步骤见[云端验收](docs/cloud-contract.md)。

只验证公共代码时，无需创建 `private/`。如要修改团队配置，先执行 `npm run init`。浏览器测试只用 [examples/](examples/) 中的虚构数据，在 `.local/` 中构建独立的临时工程，结束后清理。测试和截图不会读取已有的 `dist/` 团队页面。

### 协作工具包

`npm run build` 同时生成团队定制入口 `dist/VolunKit.html`、独立协作服务 `dist/web/` 和下表中的活动工程。需要准备对外分发的样例时使用单独的 `kit` 命令。

| 命令              | 范围                                                           |
| ----------------- | -------------------------------------------------------------- |
| `npm run kit`     | 隔离构建仅含公共样例的 `start/VolunKit.html`，用于仓库首页下载 |
| `npm run preview` | 仅提供样例 HTML，不接收业务数据                                |
| `npm run web`     | 构建后在本机运行团队网页，默认数据目录为 `private/web`         |

### 活动工程和验证

| 命令                  | 范围                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------- |
| `npm test`            | Node 测试，覆盖规则、云端事务模拟、独立构建和编译后的微信页面处理逻辑                 |
| `npm run build`       | 输出本地小程序和两个单文件网页                                                        |
| `npm run review`      | 单独生成使用内置示例的研究页 `dist/reuse.html`，无需安装实验依赖                      |
| `npm run check:mini`  | 编译 `dist/local/miniprogram` 中的 WXML 和 WXSS                                       |
| `npm run lint`        | 使用 Oxlint 检查源码、工具和测试的正确性规则                                          |
| `npm run typecheck`   | TypeScript 检查业务核心、服务端、文件读写和客户端适配器的 JavaScript 类型，不输出程序 |
| `npm run check`       | 顺序执行静态和类型检查、Node 测试、本地构建与小程序编译                               |
| `npm run test:ui`     | Playwright 交互回归、配置导入导出、多宽度与基础无障碍检查                             |
| `npm run format`      | 格式化项目代码和文档                                                                  |
| `npm run build:cloud` | 读取私有配置，生成团队云端工程，不执行部署                                            |

离线浏览器测试通过拦截请求读取本地 HTML，团队网页测试启动临时的回环服务并模拟独立会话。完整套件需要本机回环端口和子进程权限。已有 Chromium 时可设置 `CHROMIUM_PATH` 代替 Playwright 下载。需要保留虚构示例的截图、打印件和测试工程时，可将 `VOLUNKIT_SHOTS_DIR` 指向仓库外的受控目录。

```sh
CHROMIUM_PATH=/usr/bin/chromium npm run test:ui
```

原生编译使用锁定的 `miniprogram-compiler` 所附 `wcc` 与 `wcsc`。Linux 和 macOS 的对应程序为 x86-64，Apple Silicon 可使用 Rosetta。其他架构请在兼容环境运行完整套件。`tests/native.js` 使用编译后的模板函数及模拟的 `wx` API 检查事件处理和可见文字。它无法验证真实设备上的排版、账号、分享和云权限，相关操作见[真机验收](docs/deploy.md#真机验收)。

## 变更规则

`npm run preview` 在本机 `http://127.0.0.1:3000` 提供仓库公共样例，适合试用并保存离线版。它只提供 `start/VolunKit.html`，没有业务接口。要自行提供免安装体验，也可以将这个文件单独放到受控静态站点。更新入口后重启预览服务。不要托管仓库根目录或团队的私有构建。

- 改业务规则先写一条可重现的场景测试。按钮显隐放在视图与呈现层，服务端在每次写入时独立校验。
- 新增配置项时同步更新校验器、示例、配置器、导入导出、测试与文档。确保旧活动仍能依据自身快照运行，必要时提供迁移方案。
- 变更容量或参与状态时覆盖重放、并发、资质变化、取消、补招、历史记录和数据最小化。变更 UI 时至少验证键盘操作和手机宽度。
- 更新 SDK 或工具时检查锁文件与安全公告。云函数安装依赖后可单独运行 `npm audit --prefix cloudfunctions/volunkit --omit=dev`。
- 修改公共源码，在 `dist/` 验证构建结果。团队自己的名称、素材、数据、AppID、导出文件和调试日志不进入提交。
- 修改入口、规则、服务包、素材、样例、安装指引或版本后，先运行 `npm run kit`。不要将 `dist/` 下的团队工程复制到 `start/`。打包测试会重建公共入口并比较内容，还会用定制插图、缺失文件和不一致配置验证微信工程。修改单文件打包时保留随包许可证。
- [项目规则](core/work/) 与 [微信活动](core/engine.js) 共享 [服务约束](core/service.js)。新增场景先判断能否用现有模块和模板表达，再按[扩展指引](docs/architecture.md#增加一个场景)补充校验、无障碍检查和交接回归。

## 提交前

```sh
git status --short
git diff --cached --check
git diff --cached --stat
npm run check
npm run test:ui
```

说明变更影响的角色、模板、已执行测试和仍需真机确认的事项。涉及隐私或安全问题时，按[安全说明](SECURITY.md)使用私密渠道。
