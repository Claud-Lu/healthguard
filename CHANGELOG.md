# Changelog

本文件记录 HealthGuard 的所有重要变更。

格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.0.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## Collector — 2027-01-01

- 新增按项目启用的服务端上报密钥。项目标识和历史关联保持不变，未配置的项目沿用现有协议。
- 仅更新接收配置且已完成历史回填时，可跳过启动时的 HTTP 问题重算。默认仍执行回填。

## JavaScript SDK 0.4.0 — 2026-10-30

### 浏览器异常诊断归入 Web SDK

- 发布记录：源码 a54ee71，GitHub Actions 41031232633；core、Web、小程序和 uni-app 的 npm 0.4.0 已核对 registry 与 provenance。业务依赖升级、部署与真机验收分别执行。
- Web SDK 统一生成异常发生时的页面、产品/构建版本、浏览器、脚本清单与最近操作/请求现场，补充 UA 可推断的型号与系统；每条异常独立快照，不受后续换页、加载脚本或上传时机影响。应用无需复制浏览器观察器。
- 提供无 Vue 运行时依赖的 `installVueErrorHandler`，保留原始 Error、组件/阶段与既有处理器；手动异常可传入有界组件/阶段信息。跨域 `Script error.` 标记 opaque，不能补造浏览器隐藏的堆栈或将脚本清单当作确切根因。
- 统一在队列/默认和自定义 transport 前脱敏，剔除 URL 凭据及嵌套敏感值，不读取输入、文本、组件状态或请求/响应体。默认只做被动采集，支持关闭浏览器现场；dispose 清理监听及其拥有的 fetch/XHR 包装。
- 修复其他批次上传过程中业务异常被丢弃的问题；较大诊断批次使用普通 fetch，避免超过浏览器 keepalive 配额而持续上报失败。构建系统继续负责精确版本及私有源码映射；已有客户端需升级并重新构建，历史不回填。源码提交、npm 发布、网站/App 部署和真机验收分别记录。

## [Unreleased]

### 2026-12-24 · Collector offline request filtering

- All projects retain confirmed offline request failures as diagnostics without issue or alert side effects. Startup preserves existing HTTP issue counters.
- 全项目默认过滤有明确断网证据的失败请求，保留原始诊断，不计入问题或告警。重启时保留已有 HTTP 问题累计值。

### 2026-10-27：Android / Flutter 设备标识（SDK 源码 0.3.0）

- Flutter 源码 0.3.0：原生 Android ID 按应用与项目命名空间 SHA-256 脱敏，与安装/会话标识独立；记录状态、来源、作用域和失败原因，统一补齐异常与失败请求设备/系统/App/SDK 版本。原始 ID 不跨通道、不落盘、不上报；失败不伪造随机设备标识。
- 新增设备列表、分类统计、短码/型号搜索、分页和跨版本异常历史；稳定标识、仅安装标识及无法识别记录分别统计，历史不按型号合并。PostgreSQL 沿用事件 JSONB 并新增项目/时间索引；设备 API 只允许项目所有者访问。
- 邮件使用本次事件短码及 App 版本；事件卡片与 AI 报告同步，Flutter 提供可嵌入的设备诊断页。恢复出厂、系统用户/签名/应用作用域变化及旧系统限制明确记录。
- 自动化和浏览器结果见设备标识文档；SDK 注册表发布、Collector/Dashboard 部署、业务 App 发包、真实收件与目标平板重装/清数据验收分别执行，不能以源码检查替代。


### 区分事件、服务器接收与邮件时间

- Collector 在接收批次时记录独立、可信的 `receivedAt`，客户端提交的同名字段不生效；数据库新增可空 `events.received_at`，不根据历史入库或事件时间补填。重复 Event ID 保留首次接收时间和原有计数。
- 事件卡片与复制给 AI 的报告分别展示客户端发生、服务器接收和有符号时间差，提示补报、传输延迟或设备时钟偏差的可能性；不把收信时间当作当前版本新故障的证据。
- 邮件区分客户端发生、服务器接收、任务生成与发信处理开始时间；发送记录另列邮件服务器接受时间。失败、取消或投递未知不标记为已接受；旧记录缺失信息显示未记录，测试邮件的事件时间显示不适用。
- SDK 与业务 App 无需更新，不改变告警触发与间隔规则。生产上线、数据库迁移及真实收件效果独立验收。

### 邮件标题显示错误 ID

- 自动告警标题改为 `[HealthGuard][完整 Issue ID] 提醒类型 · 项目名`，在邮件列表前部直接区分错误；新异常、复发和次数阈值提醒使用相同的问题 ID，不使用单次 Event ID。
- 标题长度上限调整至 512 字符，为完整存储 ID 和项目名称预留空间，并继续去除换行。仅影响更新 Collector 后新生成的告警；已排队、历史邮件和测试邮件保持原内容，无需升级 SDK 或业务 App。

### 手动确认归档

- 兼容保留的修复、验证和 PR 写接口同样执行所有权校验，避免跨项目改动或绕过归档权限。

- 移除 Dashboard 的手动修复、版本验证、PR 表单及修复状态标签，保留 AI 报告与当前/已归档切换。
- 归档通过确认弹窗填写可选备注，不再要求修复/验证版本；保存备注和时间，失败保留输入，支持恢复与查看上次备注。
- 手动归档后新上报继续计数且保持归档；只有项目所有者可归档/恢复，备注参数严格校验。新增 archive_record JSONB，历史修复数据及兼容 API 保留。

### 筛选控件细节

- 搜索框移到 Issue 标题右侧，删除重复的分组计数；窄列表保持标题与搜索框同行。

- 下拉箭头统一内缩 12px，文字预留 36px 右侧空间；筛选控件统一 38px 高度，并补齐悬停和键盘焦点状态。不改变筛选行为。

### 紧凑项目详情布局

- 修复中等宽度详情事件卡片撑宽页面的问题，事件标题按需换行。

- 移除重复项目标题和说明，合并顶部操作与筛选；统计项用小字号名称和数字同行展示，修复状态筛选改为紧贴 Issue 列表顶部的下划线标签页，减少列表上方空白。

### Issue 列表信息对齐

- 状态、平台和时间作为一组靠右排列，事件类型和次数保留左侧，窄屏自动换行。

### Fixed

- Restore recorded full request URLs in historical HTTP detail titles, selected rows and AI handoff while retaining complete wrapping error text and unchanged issue state.

### Issue 操作反馈
- 归档条件未满足时明确提示原因，归档/恢复成功及失败均有当前画面可见的反馈；相邻操作按钮高度统一。
- 列表和详情隐藏内部 Issue 编号及错误指纹，保留内部归组和 AI 报告数据。

### HTTP 故障证据与 Flutter SDK 0.2.1（未发布源码）

- 新 HTTP Issue 使用 v2 指纹，按目标 origin、路径、方法、环境、平台、状态和故障阶段区分；连接/发送/接收超时、明确 DNS 错误不再混为同一问题。查询参数、请求编号和耗时不参与聚合。
- 邮件以触发事件为主，历史摘要单独标注；页面和 AI 报告显示原始 Dio 类型、请求编号、独立探测的采样时间与缓存状态。
- 延迟补报及启动回填按事件时间保留最新版本和摘要。保留已有历史 Issue ID、事件指纹与修复状态，不自动拆分历史混合问题或改写修复关联；新事件进入新分组。升级首次可能出现同端点的历史与 v2 分组并存。
- Flutter 新增可选 HealthGuardIoHttpClientAdapter，观测原请求 openUrl 连接取得和响应头等待，使用单调时钟及独立请求上下文；连接等待超时/取消后冻结证据并中止迟到连接。沿用原连接池、DNS、代理和 TLS 校验。
- 原请求 DNS/TCP/TLS 子阶段未测量，明确不可用；独立健康探测成功不证明失败请求正常。SDK 为源码 0.2.1，未发布 pub.dev，部署、App 打包与真机验收另行执行。


### Flutter SDK 0.2.0：统一详细诊断（未发布源码）
- 请求前后快照、请求编号、并发计数、最近成功响应、网络事件轨迹及 DNS/TCP/TLS/健康检查探测统一进入 SDK，应用无需维护独立诊断实现。
- Android 标准采集与详细诊断共享一个带引用计数的网络监听器，支持 API 21；退出和引擎释放时清理回调。
- 主动探测默认禁用，必须显式配置 HTTPS/443 域名白名单及无查询的健康检查路径；不带认证、不跟随重定向、不关闭 TLS 验证。缓存保留真实采样时间。
- 手动上报也忽略主动取消。SDK 30 项测试及静态分析通过；原事件的诊断字段保持兼容。源码未发布至 pub.dev，业务 App 需单独升级与真机验收。


### Issue 列表浏览
- 未选中 Issue 时隐藏详情面板，问题列表占满宽度，每条问题独占一行；错误信息完整显示并自动换行，类型、次数、状态、平台、时间等信息单独放在下一排。
- 点击问题后展开详情，可「收起详情」回到完整列表；筛选或切换项目时清除选择，关闭后忽略未完成的详情请求，手机端展开时滚动到详情。

### Dashboard 品牌标识
- 左上角品牌区域支持点击或键盘 Enter 返回项目首页，Logo、标题与账号区域共用入口，兼容子目录部署。
- 项目列表、详情和登录页的品牌标题复用官网 Logo，并新增浏览器标签页图标；静态资源随构建生成部署前缀，支持子目录部署。

### 项目重命名
- 侧栏「改名」与项目标题同排右对齐；长标题单行省略，悬停可查看完整名称。
- 项目列表与详情页侧栏增加「修改名称」弹窗，支持中英文名称、校验、取消及失败重试；保存后立即更新当前项目标题和列表。
- 新增所有者限定的 `PATCH /api/apps/:appKey`，名称去除首尾空白后为 1–100 字符；内存与 PostgreSQL 仅更新显示名称，保留 appKey、SDK 接入、历史事件和通知规则。无需数据库迁移。

### Flutter SDK 0.1.1 集成兼容
- 手动 HTTP 上报支持原始发生时间、环境、设备型号/系统和稳定指纹；保留白名单网络诊断、请求编号、探测采样时间和原始错误类型。
- 增加显式选择的标量业务上下文字段，拒绝凭据键与嵌套业务载荷；详细诊断仍受深度、长度及数量上限保护。
- SDK 7 项 Flutter 测试通过，行覆盖率 83.3%；同版本 Dart 静态分析通过。固定 Git 提交接入，不代表 pub.dev 发布或 Collector/Dashboard 部署。


### 网络诊断 SDK 复用
- 新增依赖无关的统一诊断模型、保守失败分类、每域限频及字段白名单；Web、小程序、uni-app SDK 准备版本 0.4.0，可选启用网络证据与有上限的 HTTP 失败落盘补传。浏览器受限和未采集字段明确不可用，避免把历史请求耗时混入本次失败。
- 新增独立 Flutter/Dio SDK（源码 0.1.0）与 Android 网络状态插件；支持 API 21、默认网络状态、系统联网验证/VPN 能力和近两分钟变化，保留 native 异常语义。失败事件保留原 ID/时间/版本，Collector 确认后清队列。
- Dashboard、AI 错误报告与邮件统一展示触发事件的诊断摘要；SDK 接入说明支持真正的 Flutter 初始化与 Dio 拦截，其他端可直接启用诊断。
- 诊断开启时上传要求明确 accepted 应答，避免 200 HTML 导致数据丢失；修正 Collector 同名路径的跨域误排除与 XHR 状态 0 被误判成功。
- Collector 按 eventId 幂等接收，内存和 PostgreSQL 只对首次落库事件聚合/通知；解决确认响应丢失后重试的重复计数与主键冲突，补充 PostgreSQL 引擎回放测试。
- 补充网络诊断集成、脱敏、补传、平台限制和发布/真机验收说明；源码提交不代表 npm/pub.dev 发布、服务器部署或业务 App 已升级。

### 修复进度优化
- 项目详情改为问题列表与宽详情两栏；移除独立 PR 面板和 PR 筛选，增加待排查、修复中、待验证、已验证筛选，PR 链接收进可选折叠区域。
- 新增持久化修复记录：问题原因、修复摘要、提交、部署记录和验证结果；AI 可通过当前项目所有者会话调用 `PATCH /api/issues/:id/repair` 回写。外部监控不会自动接入此接口。
- 开始修复清除上一轮版本标记；登记新修复版本清除旧验证标记。修复中继续计数，明确区分代码完成与部署验证。


### 新增
- 告警邮件展示触发事件的设备型号和系统版本；缺失或空白字段显示「未上报」，同一异常跨设备聚合时不混用其他事件的设备信息。已上报设备信息的客户端无需升级。
- Issue 修复 PR 链接追踪：详情页可粘贴/清除修复 PR 地址，项目详情新增「修复 PR 跟踪」面板、Issue 列表 PR 徽标与「有/无修复 PR」筛选；新增 `PATCH /api/issues/:id/fix-pr` 接口（仅接受 http(s) URL），PostgreSQL 存量库自动加列迁移。
- 敏感信息扫描防线：`yarn check:sensitive` 脚本、pre-commit 钩子（`.githooks/`，`yarn install` 时自动启用）与 GitHub Actions 工作流三层共用同一扫描逻辑；内置通用规则（数字个人邮箱、真实形态 appKey、个人域名白名单、CGNAT 内网 IP 段），真实敏感词经 gitignore 的 `.sensitive-deny-list` 本地文件或 `SENSITIVE_DENY_LIST` Secret 注入，不进仓库。

### 变更
- 开发流程统一到 `master` 主分支，整合已有开发分支提交并清理冗余分支；仓库 `AGENTS.md` 记录后续直接在主分支开发、验证和推送的约定。
- 移除看板「修复任务」面板与「创建修复任务」表单，由 Issue 级修复 PR 链接追踪替代；Agent 任务队列接口（`/api/agent/repair-tasks/*`）保留并标记 experimental，`复制给 AI` 保持为 Issue 详情主操作。

### 修复
- 移除小程序 SDK 测试夹具中的真实第三方接口域名与项目名，替换为 `example.com` 通用占位。
- 邮件通知自动跳过明确的本地开发环境及 localhost、IPv4/IPv6 回环地址上的 Web/H5 页面；本地错误仍保留在监控记录中，且不占用告警间隔。
- 本地事件先创建或重开异常时，保留首次/复发通知条件给后续部署环境事件，避免关闭次数阈值后漏报；条件持久化并在关闭对应通知规则时清理。
- 保留已部署的测试/预发布/内网站点及正式 App 的告警，避免仅凭请求地址或原生 WebView 的 localhost 误判本地开发；补充内存与 PostgreSQL 回归验证。

## [0.4.1] - 2026-09-10

### 改进
- 告警邮件增加完整请求地址、H5 页面完整地址、App/小程序页面路由，以及平台、环境、状态码、耗时和触发事件标识。
- 通知保存触发事件的地址、页面、版本和时间，避免同一聚合异常在不同域名、页面或乱序上报时混用上下文；URL 的认证参数和用户凭据脱敏。

### 修复
- `@health-guard/sdk-uniapp@0.3.1` 修复 App/小程序当前页面采集：使用全局 `getCurrentPages()`，支持 `$page.fullPath` 与标准页面路由，兼容旧适配器。
- SDK 上报版本对齐包版本。旧客户端需升级 SDK 并重新发布后才能采集此前缺失的页面路由；历史事件不回填。

## [0.4.0] - 2026-09-09

### 新增
- 页面配置 SMTP 发件邮箱、授权码和各项目收件邮箱；支持保存配置、发送测试邮件及查看发送记录。
- 新异常、异常再次出现、累计次数阈值和同异常通知间隔；默认关闭通知。
- PostgreSQL 持久化通知队列与并发防重，授权码加密保存、接口脱敏及账号/项目隔离。
- 补充通知部署与操作文档 `docs/email-notifications.md`。

## [0.3.0] - 2026-06-18

### 新增
- 新增 `@health-guard/repair-agent` 包：扫描项目 SDK 配置，登录 HealthGuard 并拉取 issue 列表/详情，支持本地源码关键词匹配。

### 修复
- SDK transport 失败后增加退避重试（`transportFailureRetryDelayMs`，默认 30s），失败事件回队并支持手动 `flush()` 强制上报。
- `sdk-uniapp` 与 `sdk-miniprogram` 对齐 `sdk-web` 的退避重试行为。

### 变更
- 公共 npm 包版本统一提升至 `0.3.0`。

## [0.2.0] - 2026-06-09

### 新增
- 手动修复任务功能（Repair Task Phase 1）
  - 支持从 Issue 创建修复任务，选择 Agent（Hermes / Codex / Claude Code / 手动）
  - 任务状态流转：pending → claimed → running → pr_created → closed
  - Dashboard 修复任务列表、详情页、取消操作
  - PostgreSQL 持久化修复任务数据和进度笔记
  - 认证 API 和 Agent API 分离设计
- Issue 管理和筛选功能
- Issue ID 缩短显示 + 复制给 AI 按钮
- Dashboard 侧边栏显示版本号
- 支付宝小程序监控上下文补全
- Issue 详情页缺失的 CSS 样式和国际化文案

### 修复
- 防止 SDK transport 失败时的无限递归错误循环
- 移除未使用的 reactive import

### 文档
- 修复任务工作流设计文档（中英文）
- 修复任务 Phase 1 实施计划

## [0.1.0] - 2026-05-01

### 新增
- H5/Web SDK（`@health-guard/sdk-web`）
  - JavaScript 错误自动捕获
  - HTTP 请求失败监控（fetch + XHR）
  - Promise rejection 捕获
  - 性能指标采集
- 微信小程序 SDK（`@health-guard/sdk-miniprogram`）
  - 运行时错误捕获
  - Promise rejection 捕获
  - `wx.request` 请求监控
  - 页面生命周期面包屑
- uni-app 多端 SDK（`@health-guard/sdk-uniapp`）
  - 支持 H5、微信、支付宝、抖音、App 等平台
  - 自动检测运行环境并适配
  - 设备信息和页面 URL 检测
- Dashboard 前端（Vue 3 + Vite）
  - 项目管理（创建、查看、SDK 接入指南）
  - 总览页面（事件统计、错误率、失败请求）
  - Issue 列表（聚合去重、平台筛选、时间筛选）
  - Issue 详情（堆栈跟踪、面包屑、事件时间线）
  - 中英文自动检测 + 手动切换
- Server 后端（Node.js + Fastify）
  - 事件批量采集 API
  - Issue 聚合和分页查询
  - 本地认证（注册/登录，会话 Token）
  - 用户级项目隔离
- PostgreSQL 持久化
  - 连接池（pg.Pool）
  - 批量 INSERT 优化
  - 时间戳索引
  - 自动数据清理
- Docker 一键部署
  - docker-compose.yml（PostgreSQL + Server + Dashboard）
  - 健康检查端点
  - 部署文档
- 安全加固
  - 所有查询端点认证保护
  - nanoid ID 生成
  - 优雅关闭（SIGTERM/SIGINT）
  - 速率限制和 CORS

### 文档
- README（中英文）
- 运维指南
- AI CLI 操作手册
- 运营商指南

[0.3.0]: https://github.com/Claud-Lu/healthguard/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/Claud-Lu/healthguard/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/Claud-Lu/healthguard/releases/tag/v0.1.0
