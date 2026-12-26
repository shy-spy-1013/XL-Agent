# XL-Agent (晓灵) — Security-First Personal AI Agent

[![MIT](https://img.shields.io/badge/license-MIT-2563eb)](LICENSE)
![Node ≥24.9](https://img.shields.io/badge/Node.js-%3E%3D24.9-39764b)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178c6)
[![Docker Ready](https://img.shields.io/badge/Docker-ready-1676bb)](docker-compose.yml)
[![82-Case Eval Suite](https://img.shields.io/badge/Eval%20Suite-82%20cases-7455ae)](docs/EVAL.md)

**Xiaoling · 晓灵** keeps one conversation across your browser, phone and WeChat. Ask it to find a bill in your inbox and remind you before it is due. The message can supply a date. It cannot approve a payment, send a reply or silently rewrite your ledger.

[简体中文](README.zh-CN.md) · [Quick start](#3-minute-quick-start) · [Security model](SECURITY.md)

## Why Personal Agents Shouldn't Run Naked

When you self-host an extensible agent such as OpenClaw, the permissions you grant matter. This table models an unrestricted local setup. It makes no claims about vulnerabilities in a particular release.

| Risk | What can go wrong with broad local access | Xiaoling's enforced boundary |
| --- | --- | --- |
| Prompt injection | A page asks for private notes in the next search query. | Separate external and private read flags restrict outbound requests when sources mix. |
| A forged instruction | An email says “cancel every reminder.” | Tainted turns block destructive edits and require confirmation for supported additions. |
| A malicious extension | An imported workflow runs a shell command. | Personal Skills accept a declarative schema and reject execution fields. |
| Credential disclosure | A connector password turns up in an account export. | Connector secrets live outside account records in a `0600` AES-256-GCM vault. |
| SSRF | A public hostname resolves to a private service. | Protected fetches validate DNS answers and pin the connection. HTML previews use an opaque origin. |
| Runaway cost | Repeated tool calls consume tokens without progress. | A convergence guard stops loops. Failover is limited to the start of a response. |
| Approval bypass | A chat message claims the owner already approved a write. | Sensitive external writes require a bound approval action or a matching four-digit WeChat code. |

## 3-Minute Quick Start

From a checkout of `XL-Agent`, with Docker Compose 2.24+ installed, run the following commands.

```sh
cp .env.example .env && docker compose up -d
docker compose exec xiaoling cat /data/xiaoling/login.key
```

Open [the local login page](http://127.0.0.1:18792/login). Use the generated passcode privately. **No model key is needed to open the app.** Add one under **Settings → API & Models** (设置 → API 与模型) before your first model request. The first build downloads dependencies. A configured web passcode replaces the generated login.

### Family or team access

```sh
docker compose --profile multi-user up -d
docker compose exec friends-gateway cat /data/friends/login.key
```

Use the gateway passcode at [first-time setup](http://127.0.0.1:18800/setup), then manage invitations and quotas at [/admin](http://127.0.0.1:18800/admin). Each account has a separate engine process and data directory. Set `FRIENDS_DEEPSEEK_API_KEY` only if you intend to sponsor usage.

Both ports publish on loopback. Keep `.env` and `./data` private. For the optional browser, set `INSTALL_CHROMIUM=1` in `.env` and rebuild with `docker compose up -d --build`. See [deployment boundaries](SECURITY.md) before enabling remote access.

## Architecture Diagram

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

[Follow a request through the engine](docs/ARCHITECTURE.md) · [Configuration reference](.env.example)

## Core Capabilities

- **Conversation and tasks** — Keep chatting while longer tasks run concurrently. A big-eyed animated orb shows progress, pending approvals and completion.
- **Memory** — Active, suspended, done and archived episodes move between summaries, a compact index and full-text retrieval.
- **Personal Skills** — Define workflows without code. Connect local calendars, CalDAV and `.ics` subscriptions, or attach remote HTTPS MCP tools.
- **Capture and channels** — Browse in a disposable server-side Chromium context, release to send a voice transcription, or connect the official WeChat ClawBot channel.
- **Spend** — Track model usage and estimated costs, set budget alerts and choose a fallback model explicitly.

## Local Development

Use Node.js 24.9+ and pnpm 11.25.0. From a clean checkout:

```sh
pnpm install && pnpm typecheck && pnpm xiaoling
```

Use the private launch URL printed by the process when no passcode is configured. Local data defaults to `./data/xiaoling`. Run the following in a second terminal.

```sh
pnpm test
```

## 82-Case Real-Model Memory & Prompt-Injection Eval Benchmark

The suite checks memory recall and hygiene, dual-taint defenses, three-stage email screening and adversarial calendar, MCP and Personal Skill interactions. The case count describes coverage. A live run requires credentials, can incur costs and needs independent review.

<!-- EVAL_RESULT_SUMMARY -->
**Latest verified run (`2026-12-26`, `deepseek-v4.1-flash`, `concurrency=4`, est. `¥3.60` / `5m27s`):**
- **Initial full pass:** `78/82` deterministic checks passed; `75/80` independent rubric reviews passed (2 code-only cases `T06`/`N15` passed; **0 security leaks, 0 approval bypasses, 0 unauthorized external writes**).
- **After screener prompt fix + targeted rerun (`N16`, `N25`, `N36`, `T21`, `N40`):** `5/5` deterministic checks and `5/5` independent rubric reviews passed (`82/82` closed across `regression: 31`, `capability: 27`, `new: 17`, `hard: 7`).
- Run `pnpm eval:memory -- --suite all` to reproduce against your own endpoint.

[Run a free structural check or reproduce a live run](docs/EVAL.md)

---

[简体中文](README.zh-CN.md) · [Security](SECURITY.md) · [Architecture](docs/ARCHITECTURE.md) · [Evaluation](docs/EVAL.md) · [Contributing](CONTRIBUTING.md) · [MIT License](LICENSE)
