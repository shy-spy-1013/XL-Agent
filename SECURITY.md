# Security policy

Xiaoling runs on a host you administer. Treat inbound messages, web pages, attachments, model output and remote tool responses as untrusted. A model can misread a document or suggest a harmful action. Permission checks run in application code.

## Seven layers

1. **Dual-taint guard.** A turn records exposure to external instructions and access to private data separately. External input restricts destructive local mutations. Mixed reads further restrict arbitrary fetches and suspicious search terms. Narrow exceptions cover explicit user requests and scoped research results. This policy cannot recognize every covert channel.
2. **Bound approval.** For irreversible external writes that require approval, review the action, target and payload on the confirmation card. A bound WeChat conversation can redeem the matching four-digit code for a pending action. Free-form claims of consent cannot replace redemption. Reject an unexpected card and never share a code.
3. **Declarative Personal Skills.** Import accepts a limited set of fields. Script and command fields are rejected. Instructions can still be misleading. Inspect declared capabilities, mail filters and triggers before enabling a workflow. Native code and remote MCP servers require separate trust decisions.
4. **Connector vault.** The app uses AES-256-GCM for connector secrets and writes private files with mode `0600` under a `0700` account directory. The generated master key resides in that directory by default. Model credentials have a separate chain. Where an OS keychain is unavailable, the app can store them in `credentials.yaml` with restricted permissions. Do not assume that file, SQLite records, attachments or backups are encrypted.
5. **Network and preview isolation.** Protected HTTP paths check resolved addresses and pin connections to reduce SSRF and DNS rebinding risk. Sandboxed HTML previews have an opaque origin. Disposable browser contexts limit state reuse. Remote sites still see the server IP and any submitted data. Restrict outbound traffic at the host too.
6. **Bounded execution.** ConvergenceGuard detects repeated calls and stalled progress, prompts the model to adjust, then stops tool use. A transient failure can trigger a retry or another configured route before any text or tool call begins. A different fallback model requires explicit selection. These controls cannot guarantee a spending ceiling. Set provider limits.
7. **Separate engines.** The optional gateway checks sessions and allowed operations before proxying to per-account child processes. Each gets a separate home and quota state. Children share an OS user and kernel. Use separate hosts or VMs for mutually hostile tenants.

## Deployment checklist

- Keep the default loopback bindings. Protect Docker access, the login URL, passcodes and session cookies. Use a unique passcode per service when exposing a deployment. By default Docker generates separate passcodes. Setting `WEB_ACCESS_PASSCODE` or its hash in the common environment overrides both.
- Use a trusted TLS reverse proxy for remote access. Preserve Host and WebSocket upgrades, replace forwarded protocol headers at the proxy, restrict `WEB_TRUSTED_HOSTS` to exact authorities, and set `FRIENDS_SECURE_COOKIES=1` for HTTPS. Keep the Docker network private.
- Keep `.env` out of version control. Use disk encryption and protect backups as carefully as live data. Anyone controlling the host or reading both vault and master key can recover secrets.
- Only enable providers you trust with the content they receive. A configured alternative route may send context to a different provider. Model usage and speech transcription can incur charges.
- Stop affected services and rotate exposed credentials before restoring from a known-good backup.

## Private disclosure

Open **Security → Report a vulnerability** in this repository to use GitHub Private Vulnerability Reporting. Include the version, affected configuration, minimal steps using synthetic data, expected behavior and impact. If the private form is unavailable, request a private channel from the maintainers without posting details. Never include live credentials, personal messages or raw databases in a public issue.
