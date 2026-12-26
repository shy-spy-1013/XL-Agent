# Architecture

Xiaoling pairs a single conversation with independent background workers. A small TypeScript host assembles Cordis services, opens the account home and connects model routes. The [diagram](../README.md#architecture-diagram) shows where requests cross trust boundaries.

| Layer | Source | Responsibility |
| --- | --- | --- |
| Client | `xiaoling-web/` | React PWA, conversation projection, approval cards, progress and settings |
| Entry points | `apps/xiaoling`, `apps/friends` | Single-account composition and optional authenticated gateway |
| Transport | `packages/core-services/event-bus`, `web-auth`, `assistant-channels` | Authenticated commands, session events and WeChat delivery |
| Orchestration | `packages/bundles/assistant` | Context selection, tool visibility, memory and convergence |
| Services | `packages/core-services/` | Storage, model routing, connectors, calendar, tasks, cost and policy |

## From message to result

1. Web and PWA commands enter through authenticated routes. WeChat resolves a bound account. The event bus associates the input with the main session.
2. **First layer of tools.** A small core set and capability descriptions stay available. The model can request a specific group using `load_skill`.
3. **Second layer.** The next step mounts the requested tools for the current turn. Each call still passes service-side scope, taint and approval checks. Disclosure grants visibility only.
4. The model may stream text, call tools or dispatch a longer task. A worker records its progress separately. Approval pauses the affected action until the user acts. Repeated tool calls trigger convergence checks. A transient provider failure can change routes only before output starts.
5. Persistent records let clients rebuild the conversation. Live events update the status orb while work is running. Background results return to the originating conversation. Notification routing considers source, quiet hours, duplicate events and device availability.

## Account storage

SQLite stores below live under one account home. Some are created on demand. The browser interacts through services and never opens database files.

| Store | Data and authority |
| --- | --- |
| `engine.db` | Session events, settings, scheduling and usage. Domain commands mediate state changes. |
| `personal-memory.db`, `assistant-episodes.db` | Personal facts and conversation episodes. Active summaries stay hot, suspended and done items use a short index, archived items are retrieved with FTS5. |
| `assistant-tasks.db`, `assistant-notifications.db`, `assistant-watches.db` | Worker lifecycle, delivery and watch state |
| `assistant-connectors.db`, `assistant-approvals.db`, `assistant-channels.db` | Account metadata, pending actions and channel bindings |
| `assistant-calendar.db`, `assistant-skills.db`, `assistant-daily.db`, `assistant-clippings.db` | Calendar, declarative workflows, tasks and ledger entries, saved material |
| `gateway.db` | Gateway accounts, invitations and access limits in the separate gateway home |

The engine restricts its home to `0700`. Connector secrets use a separate `0600` authenticated vault. Model credentials, attachments and backup snapshots have distinct lifecycles. See [Security](../SECURITY.md) before moving data.

## Deployment

**Single user.** `pnpm xiaoling` builds the PWA and starts a loopback engine. Docker publishes `127.0.0.1:18792` and persists `./data/xiaoling`. The container forwards raw TCP to loopback without rewriting browser origins. The engine's actual port must match the published host port to validate local login. Docker initializes root-owned bind mount directories once per start. The long-running services use the unprivileged `xiaoling` account (UID 1000). Existing directories must be writable by that account.

**Family or team.** The `multi-user` profile adds a gateway on `127.0.0.1:18800` with `./data/friends`. It starts separate child engines on internal loopback ports, enforces account routing and applies sponsored usage limits. The personal engine stays separate. For local development, build the client and run `pnpm friends` with a web passcode and `FRIENDS_DATA_DIR` set to a fresh private directory.

Stop the services before copying an entire home, including SQLite sidecars. Never attach the same writable home to two engines.
