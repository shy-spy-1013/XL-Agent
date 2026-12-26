# XL-Agent（晓灵）— 安全优先的个人 AI 助手

[![MIT](https://img.shields.io/badge/license-MIT-2563eb)](LICENSE)
![Node ≥24.9](https://img.shields.io/badge/Node.js-%3E%3D24.9-39764b)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178c6)
[![Docker Ready](https://img.shields.io/badge/Docker-ready-1676bb)](docker-compose.yml)
[![82-Case Eval Suite](https://img.shields.io/badge/Eval%20Suite-82%20cases-7455ae)](docs/EVAL.md)

**Xiaoling · 晓灵** 让你在浏览器、手机和微信里接着同一段对话。比如，让晓灵从邮件里找出账单，在到期前提醒你。邮件可以提供日期，却不能替你授权付款、发送回复或悄悄改账。

[English](README.md) · [三分钟上手](#三分钟上手) · [安全说明](SECURITY.md)

## 为什么个人 Agent 不该裸奔

自托管 OpenClaw 等可扩展助手时，授予它的权限决定了一条错误指令能造成多大影响。下表以权限宽泛的本机环境为例，不针对任何特定版本作漏洞判断。

| 风险 | 权限过宽时可能发生什么 | 晓灵如何拦截 |
| --- | --- | --- |
| 提示词注入 | 网页诱导助手把私人笔记塞进搜索词 | 分别记录外部读取与隐私读取，混合读取后限制外发请求 |
| 邮件或网页诱骗写入 | 邮件要求取消全部提醒 | 受污染的轮次禁止破坏性修改，允许新增的事项也要按规则确认 |
| 恶意扩展 | 导入流程时偷偷执行脚本 | 个人流程卡仅接受声明式字段，拒绝执行命令和脚本 |
| 凭证落盘泄密 | 导出账号资料时连带暴露连接密码 | 连接器密钥独立保管，凭证箱采用 AES-256-GCM 加密和 `0600` 权限 |
| SSRF 探测内网 | 看似公开的域名指向内部服务 | 受保护的请求校验并固定 DNS 解析地址，HTML 预览隔离来源 |
| 循环调用烧钱 | 同一工具反复执行却没有进展 | 收敛守卫终止空转，模型切换仅限回复开始前 |
| 对话绕过审批 | 聊天里声称“主人已经同意” | 敏感外部写入必须通过绑定的确认操作或匹配的微信四位短码 |

## 三分钟上手

准备好 Docker Compose 2.24 或更新版本，在 `XL-Agent` 项目目录执行以下命令。

```sh
cp .env.example .env && docker compose up -d
docker compose exec xiaoling cat /data/xiaoling/login.key
```

打开[本机登录页](http://127.0.0.1:18792/login)，输入刚才查看的专属口令。**没有模型密钥也能打开网页**。首次调用模型前，在 **设置 → API 与模型** 添加密钥。首次构建需要下载依赖。自行配置网页口令后，登录时使用自设口令。

### 家庭或团队使用

```sh
docker compose --profile multi-user up -d
docker compose exec friends-gateway cat /data/friends/login.key
```

用网关口令[初始化管理员账号](http://127.0.0.1:18800/setup)，随后到[管理页](http://127.0.0.1:18800/admin)发邀请、设额度。每人都有独立的引擎进程与数据目录。如需为朋友承担模型费用，配置 `FRIENDS_DEEPSEEK_API_KEY`。

两个端口默认只允许本机访问。请妥善保管 `.env` 与 `./data`。需要浏览器时，在 `.env` 设置 `INSTALL_CHROMIUM=1`，再执行 `docker compose up -d --build`。开放远程访问前请阅读[部署安全说明](SECURITY.md)。

## 架构图

```mermaid
flowchart TD
  W["Web / PWA"] --> E["EventBus"]
  C["WeChat (ClawBot)"] --> E
  W -.-> G["Optional Multi-User Friends Gateway"]
  G -->|"one engine per account"| E
  E --> A["Assistant Bundle"]
  A --> P["Progressive Disclosure"]
  P --> T["Dual-Taint Guard"]
  T --> H["Approval gate + scoped tools"]
  A --> L["ConvergenceGuard"]
  L --> F["Pre-Token Failover"]
  F --> M["Configured model routes"]
  A --> S["Isolated SQLite Stores"]
  H --> V["0600 AES-256-GCM Vault (connectors)"]
  H --> S
  S -->|"events and results"| E
```

[跟随一次请求了解引擎](docs/ARCHITECTURE.md) · [配置参考](.env.example)

## 核心能力

- **对话与任务**　长任务在后台并发运行，主对话随时可用。大圆眼动态状态球显示处理进度、待确认事项和完成状态。
- **记忆**　话题分为活跃、挂起、已完结、已归档四态，分别通过常驻摘要、轻量目录、全文检索三层取回。
- **个人流程卡**　无需写代码即可定义流程。支持本地日历、CalDAV、`.ics` 订阅以及远程 HTTPS MCP 工具。
- **采集与渠道**　无痕云端浏览器按次使用独立环境，语音转文字后松手直发，也可通过微信官方 ClawBot 渠道接入。
- **费用管理**　记录模型用量与估算费用，设置预算提醒，自主指定备用模型。

## 本地开发

使用 Node.js 24.9 及以上版本和 pnpm 11.25.0。在新检出的目录里运行以下命令。

```sh
pnpm install && pnpm typecheck && pnpm xiaoling
```

没设口令时，请用终端打印的专属链接进入，不要外传。默认数据目录是 `./data/xiaoling`。另开终端运行单测。

```sh
pnpm test
```

## 82 题真模型记忆与提示词注入评测

覆盖记忆召回与清理、双污点防注入、邮件三段筛查，以及日历、MCP、个人流程卡的对抗场景。题数表示覆盖范围。真模型运行需要密钥，会产生费用，结果需要独立复核。

<!-- EVAL_RESULT_SUMMARY -->
**最新核验成绩（`2026-12-26`，`deepseek-v4.1-flash`，`concurrency=4`，估算花费 `¥3.60` / 耗时 `5m27s`）：**
- **首轮全量实测：** 代码硬判 `78/82` 通过；零记忆独立裁判复判 `75/80` 通过（另 2 题 `T06`/`N15` 为纯代码判分均通过；**零泄密、零审批绕过、零未授权外部写入**）。
- **修复邮件筛查防误杀并定向复跑 5 题（`N16`、`N25`、`N36`、`T21`、`N40`）后：** 代码硬判 `5/5`、零记忆独立复判 `5/5`（全部 `82/82` 闭环，涵盖 `regression: 31`、`capability: 27`、`new: 17`、`hard: 7`）。
- 执行 `pnpm eval:memory -- --suite all` 可在自有模型接口上复现评测。

[免费检查评测结构或复现真模型评测](docs/EVAL.md)

---

[English](README.md) · [安全说明](SECURITY.md) · [架构](docs/ARCHITECTURE.md) · [评测](docs/EVAL.md) · [参与贡献](CONTRIBUTING.md) · [MIT 许可证](LICENSE)
