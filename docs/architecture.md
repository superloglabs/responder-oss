# Architecture

Responder separates interactive control-plane work from background agent work.
Both services share a Postgres database.

```text
Browser / providers
        │ HTTPS
        ▼
  static web + control-plane API
        │
        ├── authentication and tenant configuration
        ├── encrypted integration credentials
        └── durable investigation jobs ───────────┐
                                                  ▼
                                               worker
                                         ┌────────┼────────┐
                                         ▼        ▼        ▼
                                      sandbox   model   providers
```

## Components

The control plane owns the React UI, authentication, workspace membership,
integration setup, public webhooks, and tenant-facing APIs. It validates and
normalizes provider events before enqueueing work.

The worker claims durable jobs from Postgres, resolves the investigation's
pinned agent and runtime versions, creates an isolated repository workspace,
runs the investigation, and persists the resulting trace and report.

`packages/core` is the shared boundary. It owns the schema, tenant-aware data
access, credential encryption, provider clients, queue contracts, and report
types. `drizzle/` contains the ordered schema history.

## Security boundaries

- Every agent, integration, resource, investigation, issue, and job belongs to
  an organization. Database queries and API routes enforce that ownership.
- Provider credentials are encrypted before storage with
  `CREDENTIAL_ENCRYPTION_KEY`. Only the control plane and worker should receive
  that key.
- Slack, GitHub, and Sentry webhook signatures are checked against the untouched
  request body. Dash0 webhooks require a random per-connection bearer secret.
  Retries are deduplicated with provider-specific keys.
- Log masking (`telemetry_log_masking`, Settings > Log masking) replaces
  sensitive values in a workspace's logs before ingest forwards them to the
  collector, so the originals are never stored. A workspace turns on built-in
  detectors and adds text-pattern or attribute-key rules; owners and admins
  change them. Masking covers log bodies, log attributes, and resource and
  scope attributes, in OTLP protobuf or JSON, plain or gzip, from every log
  path: `/api/ingest/v1/logs`, Vercel drains, Sentry envelopes, Firehose,
  CloudWatch Logs subscriptions, and the worker's pulled sources. Patterns run on RE2
  (`re2js`) in linear time. Logs that cannot be decoded are refused with
  `400`, and when the rules cannot be read ingest answers `503`, so nothing
  is stored unmasked. Rules are cached for 30 seconds per process. Traces
  and metrics are not masked.
- App-authored CloudWatch `ALARM` notifications in watched Slack channels use
  the existing Slack trigger. The control plane normalizes available alarm
  identity and location fields, ignores recovery states, and the worker uses
  only AWS accounts selected on the pinned Agent version as read-only context.
- Google Cloud context uses customer-owned Workload Identity Federation and a
  dedicated service account. A unique AWS broker session is the federated
  principal, so Responder exchanges short-lived credentials without creating
  or storing service-account keys. The worker exposes only managed Cloud Asset
  Inventory, Logging, and Monitoring tools annotated read-only.
- Remote MCP destinations must use HTTPS and resolve to public addresses.
  Redirects are revalidated and authorization is not forwarded across origins.
- Dash0 uses dynamic OAuth client registration with encrypted, refreshable,
  organization-scoped tokens. Its MCP endpoint is restricted to Dash0 hosts;
  only tools annotated read-only are exposed and Agent0 delegation is blocked.
- PostHog uses dynamic OAuth client registration against its hosted MCP endpoint.
  The endpoint is fixed to read-only tools and a bounded set of observability and
  analytics features, and the worker additionally requires the MCP read-only annotation.
  PostHog alerts enter through watched Slack channels rather than a second webhook path.
  For the projects a workspace chooses, the worker reads error and fatal log
  lines every minute through PostHog's REST logs API with the connection's
  token and sends them to the collector as OTLP logs.
- Grafana Cloud uses dynamic OAuth client registration against Grafana's hosted
  MCP endpoint for one stack and requests only the read and query scopes.
  Self-hosted Grafana runs the pinned `mcp-grafana` binary with a service
  account token, write tools disabled, and a fixed category list: in the worker
  for investigations, and in the control plane's context broker for
  automations. Its outbound traffic goes through a process-local SOCKS5 proxy.
  In production the proxy connects only to public addresses; local development
  also permits loopback hosts. Both modes expose only tools annotated read-only.
- Cloudflare uses dynamic OAuth client registration against Cloudflare's hosted
  API MCP endpoint. Its API tool runs code that can call any Cloudflare
  endpoint, so the granted OAuth scopes are the read-only boundary: Responder
  refuses a grant with any scope that can change resources, at connection and
  after every token refresh. Only the API, spec search, docs, and identity
  tools are exposed.
- Railway OAuth uses a client ID metadata document: the client ID is a public
  Responder URL that serves the client's metadata. Each tool runs one fixed GraphQL operation;
  none takes a query from the agent or reads environment variables. A
  read-only connection holds only viewer scopes, checked at connection and
  after every refresh. A redeploy connection holds member access, and its
  redeploy and restart tools are offered only to tag mode and to automation
  runs that a person, not an alert, started.
  Railway has no log drains, so the worker reads the runtime logs of the
  environments a workspace chooses every minute and sends them to the
  collector as OTLP logs. It uses the token of the connection the
  environment was chosen with, read-only or redeploy, and only reads.
- Render connects with an encrypted API key, which reaches every workspace
  its user belongs to. The worker reads only the logs of the services and
  workspaces a workspace chooses, within one shared budget of 24 log requests
  a minute per connection, under Render's limit of 30 per user. Render has no investigation
  tools.
- Linear context uses its read-only MCP endpoint. Ticket creation goes through
  a separate controlled tool that records a stable request before writing and
  stores the resulting Linear identifier and link. Automations reach Linear
  through the context broker, which lists the read-only tools and adds its own
  `create_issue` tool that records each write as a run action.
- Vercel context uses a generated catalog of read-only REST operations, scoped
  to the installation's team and synchronized projects. Investigations call it
  from the worker; automations reach it through the context broker, which
  serves the same search and call tools.
- Langfuse context uses encrypted project-scoped API keys outside the sandbox.
- Braintrust context uses an encrypted Braintrust API key, with the chosen
  organization and its data plane URL, outside the sandbox.
- A context server that cannot be reached does not fail the investigation.
  Its tools are replaced by a single reconnect tool that shows the connection
  error, and the agent decides whether to retry. Each server's read-only tool
  filter still applies to the tools it exposes after reconnecting. The agent
  and the worker logs receive the provider's error with the investigation's
  connection credentials redacted.
- Supabase context uses encrypted OAuth sessions and a temporary read-only
  account scope to discover projects after authorization. Responder then pins
  agent access to the selected project and permission preset with
  server-generated hosted MCP parameters and an exact worker-side tool
  allowlist. Logs-only and read-only presets prevent database writes; read-only
  SQL additionally relies on Supabase enforcing its `read_only` boundary. The
  full SQL preset permits necessary data and schema changes while Supabase
  administration and platform-configuration tools remain blocked. Automations
  reach the same project-scoped server through the context broker, which
  refreshes the OAuth session, lists tools itself, and forwards calls only to
  the same allowlist.
- Repository work runs in a separate sandbox. GitHub credentials stay outside
  the sandbox; the service streams selected repository snapshots through
  bounded worker scratch storage and into the isolated workspace without
  buffering the complete archive in worker memory. A repository with
  submodules is fetched with Git on the worker. Git runs without the worker's
  environment and reaches only github.com, whatever URLs `.gitmodules` names.
- Workspace skills are text folders (a `SKILL.md` and reference files such as
  an OpenAPI spec) that an automation run writes to
  `.responder/skills/<name>` in its sandbox and lists in the agent's prompt.
  A skill can name workspace secrets; a run that uses the skill mounts them
  like the automation's own secrets, as Daytona placeholders that work only
  for their allowed hosts. Skill files are stored in the database, not
  encrypted, so they must not hold credentials.
- Sandboxes reach only an allowlist unless a workspace owner or admin opens
  them in workspace settings. A workspace starts with package registries,
  their installers and CDNs, Debian's package mirrors, and GitHub on the
  list. A restricted sandbox reaches only the listed domains,
  the public application host (model broker and context servers), and the
  allowed hosts of the secrets it mounts. On Vercel it also reaches
  `mise-versions.jdx.dev`, where mise looks up the runtime versions that
  repositories ask for in their version files. Vercel enforces
  this with a custom firewall policy; Daytona with a domain allowlist, which
  needs Daytona Tier 3 or higher and holds at most 100 domains. On Vercel the
  firewall also limits what a restricted sandbox can do on the domains it
  reaches. On the public application host it reaches only the model broker
  and context servers, and only with its own run's token; other requests are
  refused. On the starting list's domains and mise's, a request that carries
  any credential other than a mounted secret's placeholder has its credential
  headers emptied, so code in the sandbox cannot publish, push, or upload
  there as an account of its own. Domains a workspace adds are not changed.
  The worker applies the list after every sandbox start and resume, so a
  change reaches a paused sandbox on its next turn. A run fails if the provider rejects the
  list.
- Workspace memories are facts members save for agents, in Claude Code's
  memory format: a name, one-line description, and type in front matter, and
  a Markdown body. Every automation run and investigation, including tag mode
  threads, writes them to `.responder/memory/<name>.md` with a `MEMORY.md`
  index and lists them in the agent's prompt. The folder is rewritten each
  turn and nothing the agent changes there is saved, so runs read memories
  but cannot create or change them; untrusted input such as logs and Slack
  messages therefore cannot plant instructions for later runs. Members add
  memories on the Memory page or through the `import_memories` MCP tool,
  usually by asking Claude Code or Codex to import their own memories. Saving
  refuses text that looks like a credential, and a workspace keeps at most 200
  memories because each run's prompt lists all of them.
- Pull-request review follow-ups accept only new top-level bot comments on PRs
  created by Responder. Comment text is untrusted input, human comments are
  ignored, and the controlled publisher can only fast-forward the existing PR
  branch, reply to the supplied thread IDs, and resolve those threads.
- A deployment may run one extension service on its private network. The
  control plane forwards requests under the extension's path prefix to it with
  a shared bearer token; for a signed-in member of the active workspace it
  adds the member, workspace, and role in `x-responder-*` headers, and drops
  any such headers, cookies, and authorization the browser sent. The
  extension's `internal/` routes are not reachable from outside. Verified
  Slack button presses whose action ID has the extension's prefix are
  acknowledged and forwarded to it; it answers through Slack's response URL.
- Tenant trace responses omit the initial composed runtime instructions. The
  raw stored trace retains them for an operator's private diagnostics.
- The management API (`/api/v1`) and MCP server (`/api/mcp`) accept
  workspace API keys sent as bearer tokens; session cookies do not
  authenticate them. Only a SHA-256 digest of each key is stored. A key acts
  as the member who created it, so changes record that member, and the key
  stops working when they leave the workspace, the key is revoked, or its
  `expires_at` passes (null never expires).
- An API key may carry scopes (`api_keys.scopes`; null is full access). The
  only scope is `source_maps:write`. `authenticateManagementRequest` refuses
  a scoped key with `ApiKeyScopeError` unless the route names one of its
  scopes in `allowScope`, so the management API and the MCP server answer it
  with 403 `api_key_scope`, and only the source map upload route accepts it.
  `create_source_map_key` (`POST /api/v1/source-map-keys`) and the scope
  choice in Settings → API keys create such a key. Unlike a full-access key,
  it is not created under a lock on the creator's browser session, so an
  agent or CI job may create one through the API or MCP.
- The MCP server also accepts OAuth access tokens (`slo_`) from Better Auth's
  OAuth provider at `/api/auth/oauth2/*`. Clients register dynamically as
  public clients and must use PKCE. Each grant is bound to the person who
  approved it and the workspace they chose on `/oauth/authorize`; the token
  stops working when that person leaves the workspace. Access tokens last one
  hour and rotating refresh tokens (`slr_`) thirty days; only their digests
  are stored. The REST API does not accept OAuth tokens. Discovery documents
  are served under `/.well-known/`.
- A person who creates a workspace on `/oauth/authorize` signs up through the
  MCP client: they name the workspace, start a 7-day telemetry trial (Stripe
  checkout, card required, then $0.04 per GB of any signal), and see an "all
  set" screen whose button approves the client and shows the prompt that
  starts setup in the agent. The page creates the workspace with `POST
  /api/mcp-signup/workspace`, sending the page's signed authorization query;
  the server checks the signature with Better Auth's
  `verifyOAuthQueryParams`, so only a workspace made during an MCP sign-in
  gets `telemetry_payg`, `telemetry`, `dashboards`, `alerts`, and `signal`
  (billing first, so telemetry is never granted without it). Anyone can reach
  the page by registering a client, so the signature shows only that, which
  is the case these capabilities are for. Workspaces created anywhere else
  start from `RESPONDER_NEW_ORGANIZATION_CAPABILITIES`; see
  [Choosing a product](#choosing-a-product). `POST /api/mcp-signup/trial`
  (owners and admins of a `telemetry_payg` workspace) opens checkout; from
  the OAuth page it returns to the same signed request with `trial=started`,
  and from the app to `/telemetry/trial`, where a workspace that left
  checkout unfinished starts it. The signed request expires ten minutes
  after it was issued; when checkout takes longer, the page asks the person
  to connect again from their client and choose the new workspace. Without
  billing (local development) the trial step is skipped. Choosing an
  existing workspace keeps the plain Allow/Cancel consent.
- The web agent sign-up at `/telemetry/start` creates the same workspace
  without an MCP client: account creation, then naming a new workspace, then
  the trial, then a prompt for a coding agent. The page sends `flow: "web"`
  to `POST /api/mcp-signup/workspace`, which needs no signed request: the
  capabilities only bill, since ingest refuses the workspace's telemetry until
  its trial with a card starts. The server logs `agent_signup_workspace_created`.
  Checkout returns to `/telemetry/start?trial=started`. The prompt holds a new
  ingest key ("Coding agent setup"), this cell's OTLP settings, `/setup.md`,
  and the command that connects the MCP for dashboards and alerts. The key is
  shown once: a reload in the same tab offers "Create a new key" instead
  of making one silently.
- A coding agent with no key and no MCP gets its keys through the browser,
  like a device sign-in (`/api/agent-setup`, table
  `agent_setup_sessions`). It creates a session with `POST
  /api/agent-setup/sessions` (no sign-in; ten per client address every ten
  minutes, at most 2,000 pending at once), opens the returned link
  (`/telemetry/start?session=<id>`), shows the person its code, and polls
  `GET /api/agent-setup/sessions/<id>` with the poll token every five seconds.
  On that page the person signs up or in, picks a workspace or creates one
  (same capabilities as above), starts the trial when the workspace needs
  one (checkout returns to the same session), checks that the code matches,
  and sends the keys. Approval needs the code, a workspace that receives
  telemetry, and its trial when it is billed per GB; it records the
  approver's sign-in session on the row. The first poll after approval
  creates, in the same transaction that marks the session delivered, an
  ingest key and a workspace API key (both "Coding agent setup", created by
  the approver; the API key expires after 24 hours, returned as
  `apiKeyExpiresAt`), and returns them with this cell's OTLP settings, `apiBase`
  (`<cell>/api/v1`), and MCP URL; later polls answer 410. The API key acts as
  the approver, so the agent builds dashboards, alerts, and Slack
  notifications through the REST API in the same session. Like any API key,
  it is created only while the approver's session still exists (the session
  row is locked while the key is created); if they signed out or reset their
  password before the poll, only the ingest key is delivered, with `apiKey:
  null` and an `apiKeyError`. Delivery clears the stored session ID. Polls answer 202 `pending` or `waiting_for_trial` until then, 404 for
  a wrong token, and 410 once the session is cancelled or past its thirty
  minutes. Only digests of poll tokens are stored, never the key.
- `/setup.md` is the public page coding agents read to set up Superlog. It
  wires up OpenTelemetry with an ingest key (such as `SUPERLOG_INGEST_KEY`
  from Freebuff instant setup, or one created after connecting the MCP) and
  insists on connecting the Superlog MCP (`/api/mcp`) for the rest of the
  steps (plan what to watch, instrument every service, build dashboards and
  alerts from the planned names before data arrives, connect platforms,
  verify, deploy, and tell the person what they have now), then every stack.
  It uses the MCP instead of the workspace-management REST API flow and never
  tells the agent to ask the person what to set up. It is generated from the
  guide the MCP tools return
  (`pnpm setup-md:generate` writes `apps/control-plane/public/setup.md`),
  and a test fails when the committed file differs.
  Responses are parsed with their documented schemas, so undocumented fields
  are dropped. Operations that take a secret value, such as storing a
  workspace secret or a model API key, are not offered as MCP tools.
- Every MCP tool also takes optional `goal` and `context` strings: why the
  agent is calling it and what the person asked. The server removes them
  before the operation runs and records them, cut to 500 characters, with the
  tool, the OAuth client's name, and the response status as the PostHog
  event `mcp tool called`. The REST API does not take them.
- While customers move from the old Superlog product, its MCP server forwards
  a moved project's requests to `/api/mcp` with an assertion in
  `x-legacy-mcp-assertion`: a compact JWS signed with the old server's
  ML-DSA-87 key (`alg: ML-DSA-87`; no other algorithm is accepted). Its claims are `iss: superlog-legacy-mcp`, `aud` (this
  cell's origin), `iat` and `exp` (at most 120 seconds apart), `jti`, `project`
  (the old project ID), `email` (the token owner's), `access` (`read` or
  `read-write`), and `body` (the base64url SHA-256 of the request body). The
  cell verifies it with `LEGACY_MCP_FORWARD_PUBLIC_KEYS` and accepts it only
  for a project listed in `legacy_mcp_forwards`, acting as the member of that
  row's workspace with a verified email equal to `email`. Each `jti` is
  accepted once and kept in `legacy_mcp_forward_assertions` until the
  assertion can no longer be accepted: `exp` plus the 30-second clock skew.
  A token that could only read in the old product gets only read-only tools.
  The earlier shared-credential headers (`x-legacy-mcp-forward-token` and the
  project, email and access headers) are not read: a request with them and
  no assertion is an ordinary MCP request and gets 401 without an API key or
  OAuth token. Forwarding is removed when the old product shuts down.

## Management API and MCP server

`apps/control-plane/server/management/operations.ts` defines each management
operation once: its path, input and output schemas, and handler. The REST
routes under `/api/v1`, the stateless Streamable HTTP MCP server at `/api/mcp`,
and the OpenAPI document at `/api/v1/openapi.json` are generated from those
definitions. `pnpm -s api:openapi` prints the document for the hosted docs. Members create and revoke keys under Settings → API keys.

## Versioning and jobs

Agent configuration and runtime profiles are immutable versions. An
investigation pins both versions when it is created, so later configuration
changes cannot alter a queued or replayed run.

A workspace member can rerun a finished investigation from its detail page.
The rerun reuses the original provider input but replaces the investigation's
report and trace with a run against the Agent's active configuration, the active
runtime profile, current provider data, and current repository heads. Previous
issue records remain available after their investigation links are replaced.
Reruns consume the normal investigation allowance and use normal delivery and
external-action behavior.

## Choosing a product

When `RESPONDER_NEW_ORGANIZATION_CAPABILITIES` has both `signal` and
`telemetry`, a new workspace gets neither. It gets `onboarding`, and opens on
`/onboarding/product`, where an owner or admin chooses Signal, which reads the
telemetry the workspace keeps elsewhere, or Telemetry, which stores it in
Superlog. `POST /api/workspace/products` grants the chosen product's
capabilities: `signal`, or those of `telemetry_payg`, `telemetry`,
`dashboards`, and `alerts` the deployment lists. `onboarding` goes once the
product's setup is finished, or with `POST /api/workspace/onboarding/finish`.
Until then the sidebar has only Setup and Settings.

The other product is turned on later under Settings > General. Telemetry
billed per GB is granted then only once its trial has started, so a workspace
never has telemetry pages with an ingest that refuses its data. Workspaces
made by an MCP client's sign-in or a Freebuff link get both products and skip
the choice.

## Usage metering

### Telemetry billed per GB

A workspace with the `telemetry_payg` capability (made through an MCP
client's sign-in) pays for telemetry by volume: Autumn plan `telemetry_payg`
in group `telemetry`, a 7-day trial that needs a card, then $0.04 per GB of
feature `telemetry_gb`, billed monthly. Other workspaces, Signal's included,
are neither metered nor refused. `packages/core/src/billing/telemetry-billing.ts`
holds the plan and the checks.

- Until the plan is active (trialing or paid), ingest answers `402` with code
  `telemetry_trial_required` and the cell's `/telemetry/trial` page, and
  `create_ingest_key` and `list_ingest_keys` refuse with `403` and the same
  code (`503` `billing_unavailable` when billing can't be read). Pulled
  sources (Google Cloud, Railway, Render, PostHog) are not sent and keep their
  cursors. Records for such a workspace in Superlog's shared CloudWatch Logs
  stream are dropped and the batch is acknowledged: the stream carries other
  workspaces' logs too, and a retryable answer would resend all of them.
  Ingest caches the answer for 5 minutes once allowed and 15 seconds while
  refused. If billing or the capability lookup fails, ingest accepts the
  telemetry and checks again within 15 seconds.
- A GB is 10^9 bytes of the uncompressed OTLP payload the collector accepted,
  of any signal: the decompressed body of an OTLP request, and the converted
  OTLP of Vercel drains, Sentry envelopes, AWS Firehose, CloudWatch Logs
  subscriptions, and pulled sources. Refused and rejected payloads are not counted.
- Each process adds up bytes in memory by workspace, signal, and hour, and
  every 15 seconds adds them to `telemetry_usage` (one row per workspace,
  signal, and hour). A failed write keeps its counts for the next one. Writes
  run one after another, and shutdown attempts the pending write up to three
  times, then logs `telemetry_usage_shutdown_flush_failed` with what it could not
  write.
- Every 5 minutes the worker reports rows whose hour ended more than 5
  minutes ago: the bytes past `reported_bytes`, as GB. A claim fixes the
  total in `reporting_bytes`, and the report's idempotency key is the row ID
  with that total, so a report that fails or is cut off is resent with the
  same amount and key. A failed report releases only its own claim. Rows are
  retried for 23 hours after they can first be reported, inside Autumn's
  idempotency window; rows still unreported after that stay in
  `telemetry_usage` for reconciliation instead of being sent again. Bytes
  that arrive after a report are reported by the next pass. Rows are kept
  after they are reported.

### Home and Billing

A workspace with the `telemetry` capability opens on Home at `/app`, the
first sidebar entry; Signal-only workspaces keep opening on Signal. Home
shows whether telemetry is arriving (services and the latest minute in the
last day, from the `events_per_minute` rollup), this month's spend with a
forecast, cards for telemetry and Signal, a setup card, new error
issues, and alerts. Its data comes from `GET /api/telemetry/home` and the
existing error, alert, and Signal APIs. The setup card's steps are derived:
telemetry sent (an ingest key used or a telemetry source added), a
dashboard, an alert, Slack connected, and spans from a deployed environment
in the last day (any `deployment.environment(.name)` other than empty,
`local`, `localhost`, `dev`, `development`, or `test`). A member can dismiss
it for the workspace.

Billing (`/settings/billing`) has a section for each product the workspace
has, then the card and invoices they share (`GET /api/billing/account`, from
the workspace's one Autumn customer). Signal's section shows its plan or free
findings. Automations keep their own plans on the same page.

The Telemetry section (`GET /api/telemetry/usage?month=`) shows a calendar month (UTC) of `telemetry_usage` at $0.04 per GB: the
cumulative spend by day, a straight-line forecast for the current month,
and the GB and cost per signal. Usage isn't attributed to services; that
would need ingest to read every OTLP body. For a workspace on the per-GB
plan it also shows the plan (trial days left, next invoice, or the end of a
canceled plan) and canceling at the end of the period. When
Autumn can't be read, the plan shows as unavailable rather than as not
started. Home adds Signal's monthly plan price to the spend when Signal has a
plan. Home's ingestion status counts services that sent logs or spans (from
`events_per_minute`) or metrics (from the `otel_metrics_*` tables) in the
last day.

Owners and admins can set a monthly spend limit in
`telemetry_workspace_settings`. Telemetry keeps arriving past it. Every 15
minutes the worker emails the workspace's owners and admins when the month's
telemetry spend reaches 80% and 100% of the limit. When spend is already
past the limit, only the limit's email goes out and the 80% threshold is
recorded with it. The email names the threshold and the limit, not the
current spend, so a retry sends the same content. Each address's email is
tracked in `billing_notification_deliveries` under a period key of the
month, limit, and threshold, with the same retry rules as the billing limit
notice; the threshold is recorded in `telemetry_workspace_settings` once
every address has its email. Changing the limit starts the month's notices
over; saving the same limit does not. A workspace that fails is reported to
error monitoring and tried again on the next pass. The pass does nothing
while billing is off.

### Usage balances

Autumn holds each organization's usage balances. Automations always draw on
them; organizations with simplified navigation also pay for investigations,
pull request reviews, and remediations from them instead of spending
investigation credits.

- The usage credit, in dollars, pays for Responder-funded model usage. Runs
  with the organization's own API key or subscription do not use it.
- Free, Pro, and Team also include machine hours, which meter sandbox time.
  Plans from before them have no machine hours; where the edition prices
  sandbox time, they pay for it from the usage credit.
- Responder-funded model requests are reserved before they run and recorded
  after. Investigation and pull request review runs record their model usage
  when they finish.
- The worker records each period a sandbox runs, from start or resume until it
  is paused or deleted, and renews the period every minute. A period whose
  worker exited is closed at its last heartbeat.
- `packages/core/src/billing/usage-pricing.ts` turns provider cost and sandbox
  time into the amount charged to the usage credit. The default charges model
  usage at cost and does not charge for sandbox time. A hosted edition may
  replace the file. Machine hours are reported as hours.
- Work checks its balances before a sandbox starts: the usage credit when it
  uses Responder-funded models or the plan pays for sandbox time from it, and
  machine hours when the plan includes them. A balance whose plan bills usage
  past it does not stop work. Work already running finishes and is charged
  even if it goes past a balance. Operator replays are not charged.
- Every member can see billing. Only workspace owners and admins can start a
  checkout, change or cancel the plan, or open the payment portal.
- Failed work is charged for what it used, because what runs in its sandbox
  can end it on purpose. Usage is waived only when the failure was
  Responder's: the model provider failed, timed out, or could not be
  reached, or refused Responder's own credentials; the model broker could
  not serve Responder-funded requests; or a stopping worker handed an
  automation turn to the next worker. For automation runs the model broker
  records such a failure on the turn's grant, outside the sandbox, including
  a server error the provider reports inside a stream. A rate limit or a
  rejected request does not count. Pull request work, which runs no
  workspace code, is not charged when it fails.
- A build of the workspace's sandbox image runs its setup script, so it is
  work too: it checks the balances before its sandbox starts, and its sandbox
  time is charged as workload `sandbox_image`. A Signal-only workspace runs
  no agent sandboxes and cannot change its sandbox settings.
- On plans without machine hours, the billing page splits the period's charges
  into model usage and sandbox time from these rows. Autumn's balance remains
  the total.
- Usage rows are reported with their row ID as the idempotency key. Rows that
  fail are retried for up to a day.
- After each settlement pass, the worker reads the balances of organizations
  whose usage was just reported. When a balance that stops work is used up,
  it sends a notice naming the balance that ran out and the new work it
  stops. Blocked investigations and automation runs send it too. The notice
  goes by email to workspace owners and admins, by Slack direct message to
  the person who installed Slack, and to the Slack channels that agents
  watch. `billing_notification_deliveries` records one notice per
  destination and billing period. A failed or abandoned delivery is retried
  every five minutes for up to 23 hours, inside Resend's idempotency window;
  a Slack post retried after an uncertain error may arrive twice. An
  organization whose balance check fails is checked again on the next pass,
  and a new worker first checks the last 23 hours of usage. Watched channel
  membership is refreshed before the first notice of a period; if that
  fails, the cached membership is used. Usage past a balance that the plan
  bills for is expected and sends nothing.
- The app shows a banner from the same balances while new work is paused.
- An operator can give a workspace a `run_billing_accounts` row instead, to
  bill a price per run. Until the workspace moves to a paid plan, its
  automations run only on the plan's model, on Responder-funded inference;
  each run whose first turn succeeds is tracked once, with the run ID as the
  idempotency key, against the row's Autumn customer and feature; and model
  and sandbox usage are recorded but not charged.
- An automation names the plan's model as provider `plan`, harness `plan`,
  and model `default`. The row's provider, model, and harness are read only
  when a run starts, so automations, run events, and the app show only the
  row's `model_name`. The model picker offers only that name, and
  `list_included_models` lists no models. Saving or enabling an automation on
  another model is refused, and so is any save while the plan cannot be read.
  A workspace whose plan provides no model cannot save or run the alias; the
  model picker clears it so another model can be chosen.
  The run is counted before it is marked succeeded, with retries; a count
  that still fails is reported and not charged.
- Suggested automation templates are paid by Responder and do not use the
  usage credit. From 05:00 UTC each day, the worker asks a model through
  Responder's AI Gateway key for templates for each organization with
  automations and a connected repository that a member used in the last
  week. The model reads the
  workspace name, connected providers, repository names, automation names,
  and the titles of the last two weeks' issues. One row per organization and
  day holds the result; a failed day is retried up to three times, and rows
  are kept for 14 days. A suggestion a member uses or dismisses leaves the
  gallery, and Refresh replaces all shown suggestions. Either one queues a
  refill job, grouped by organization so one runs at a time, that writes
  replacements up to three shown. An organization gets ten refills a day.
  The model also reads the day's earlier and dismissed suggestions, so it
  does not repeat them.

Postgres and pg-boss hold investigation, remediation, and follow-up work.
Delivery may be at least once, so handlers use idempotency keys and state
transitions rather than assuming a job runs exactly once.
Review follow-ups are serialized per pull request. Each pass reloads unresolved
bot threads and the current PR head, so redundant queued comment events exit
without repeating replies.

## Deployment contract

Serve the Vite build and API from one public origin so browser authentication,
OAuth callbacks, and webhooks share a stable URL. Run the worker separately,
but give both services the same database, encryption key, internal token, and
operator-managed runtime configuration.

Production operators are responsible for TLS termination, network isolation,
database backups, secret injection, observability, scaling, and rollbacks. The
application does not depend on one infrastructure provider.

### Regional cells

A hosted deployment can run several cells, each a complete copy of the
application with its own data, listed in `RESPONDER_CELLS`. Cells ask each
other over `/api/internal/cells/*` with the shared `RESPONDER_CELL_TOKEN`;
an empty token refuses every request.

- A provider webhook for a tenant this cell does not hold is forwarded to the
  cells that hold it. Event webhooks are copied to every such cell; interactive
  Slack actions and Discord interactions go to one owner cell, because the
  provider uses one cell's response. A Slack button whose block ID is
  `cell:<cell id>` goes to that cell instead, for messages a cell posts to a
  Slack team that another cell holds: the named cell handles it even when it
  does not hold the team, and an unknown cell ID is routed by team as usual. OAuth callbacks return to the cell named
  in their state.
- The user support page lists the users of every cell.
- A person signed in to a cell where they belong to no workspace is told which
  workspaces their address belongs to in other cells, and can switch there
  instead of creating one. Only a verified, unbanned account on both sides
  counts, an impersonating superuser is told nothing, each person may look six
  times a minute, and a cell that does not answer is left out.

### Telemetry of the application

The API and worker send their own traces, metrics, and logs over OTLP/HTTP
when `OTEL_EXPORTER_OTLP_ENDPOINT` (or a per-signal endpoint) is set, with the
standard OpenTelemetry exporter variables for headers and resource
attributes. Each service runs one tracer provider. Sentry's integrations
instrument HTTP, `fetch`, Postgres, Hono, and the OpenAI client, and Sentry's
sampler decides which traces are kept, so Sentry, when it has a DSN, receives
the same spans as the OTLP endpoint. `SENTRY_TRACES_SAMPLE_RATE` sets that
share and defaults to 1 while OTLP export is on.

- Each worker job runs in a root span named for its queue. Database queries
  and middleware outside a traced request or job, such as queue polling, are
  not recorded.
- Health checks and telemetry ingest are not traced, so a service that sends
  to its own ingest endpoint does not trace its exports.
- Every console line is also sent as a log record with the active trace. A
  JSON line's `event` becomes the body and its fields become attributes.
- Model calls are spans in the GenAI conventions, with the model, provider,
  and token counts, so they appear on the AI models page. The model broker
  writes one per forwarded call; the OpenAI client and AI SDK calls that pass
  `modelCallTelemetry` are traced by their instrumentations. Prompts and
  outputs are not recorded.
- Spans keep only the `user-agent`, `content-type`, and `content-length`
  request and response headers. URL attributes, span names, and HTTP
  breadcrumb URLs drop query strings and fragments, and so do these fields of
  Sentry events: the request URL, the transaction name, and the data and
  description of the trace context and of each span. A Sentry event's request
  keeps no other headers and loses its cookies, body, and query string.
  Exception messages and other contexts are not scrubbed. Password reset
  tokens and Slack webhook paths are replaced with `[redacted]`. A span
  processor scrubs spans before both exporters, and Sentry's `beforeSendSpan`,
  `beforeSendTransaction`, and `beforeBreadcrumb` do the same for what Sentry
  records on its own (`packages/core/src/observability/span-scrubbing.ts`).
- Metrics are the Node.js runtime metrics, process memory
  (`process.memory.usage` for resident set size, `nodejs.memory.external`, and
  `nodejs.memory.array_buffers`), and `http.server.request.duration` by route
  template, exported every 60 seconds.
- With `VITE_SUPERLOG_INGEST_ENDPOINT` and `VITE_SUPERLOG_INGEST_KEY`, every
  page load starts `@superlog/browser`, for signed-out visitors too. It sends
  errors, page loads, and Web Vitals straight to that ingest endpoint with the
  key, which only adds telemetry to its workspace. Signed-in pages add the
  user and organization. `VITE_OTEL_TRACES_SAMPLE_RATE` sets the share of
  traces kept for page loads and same-origin `fetch` calls. Requests carry
  `traceparent` and `sentry-trace`, so API spans join the browser's trace.

The entry points of both services load secrets and start monitoring before
they import the rest of the application, so instrumented libraries are
patched when they load.

### Automation subscription credentials

New automations start with “Choose model”. API-key credentials use the model
broker. ChatGPT subscription credentials use the pinned official client directly.

Sign-in creates a temporary, automatically deleted sandbox running the official
app server. Responder calls `initialize` and `account/login/start` with
`type: "chatgptDeviceCode"`, displays its verification link and code, and waits
for `account/login/completed`. The official client owns OAuth, PKCE, token
exchange and refresh. Responder does not implement provider OAuth endpoints,
embed provider client IDs, or proxy undocumented subscription inference APIs.
See https://developers.openai.com/codex/app-server/.

Pending connections are scoped to the initiating user and workspace, expire after
15 minutes, and hold an encrypted sandbox reference. After successful login, the
native `auth.json` cache is read through the sandbox file API and encrypted in the
workspace credential store. Browser responses contain only UI state and the
credential ID. Cancellation deletes the login sandbox; ephemeral lifecycle limits
bound abandoned sessions. The connection is shared by automations in its workspace.

Subscription runs require the Codex harness, enforced by the API and worker.
A fresh sandbox receives a run-only copy of the native auth cache in a private
directory outside the repository checkout, with directory mode 0700 and file mode
0600. The sandbox file API writes only inside the workspace, so the harness
stages the copy there as root and moves it before Codex starts. The CLI uses
managed ChatGPT authentication and makes inference requests directly. It
receives no custom model-provider override or API key. The existing temporary
broker token is context-only for these runs and cannot authorize model inference.

On Vercel, the sandbox gets the same kind of placeholder and the worker gives
the value to the sandbox's firewall, which replaces the placeholder in
`authorization` and common API key headers on requests to the allowed hosts.
The firewall matches whole headers, and each request gets one replacement, so
other headers keep the placeholder. The rules are removed when a sandbox stops,
so the worker applies them after every start and never saves them.

The run sandbox holds no real token:

- The access token goes into a Daytona secret created for the run and limited
  to `chatgpt.com`. The cache and the mounted environment variable hold only
  the secret's placeholder, which Daytona replaces in HTTPS request headers.
  The worker deletes the secret when the run ends.
- Refresh tokens rotate on every use, so the copy has a placeholder refresh
  token. A refresh attempt inside a run fails that run without affecting the
  stored login.
- Codex reads claims from the ID token but never sends it, so the copy holds an
  unsigned token with only those claims.

Any number of runs can share one subscription at once, and the copy is never
written back. The harness refuses a cache whose refresh token is real or whose
access token is not a Daytona placeholder. Daytona's proxy rejects Codex's
WebSocket transport, so Codex falls back to HTTPS after a few seconds.

Before a run, the worker checks that the stored access token outlives the maximum
runtime plus 30 minutes. If it does not, the worker refreshes the login once in a
separate short-lived sandbox: the official client's `account/read` with
`refreshToken: true` rotates the token, and the result is encrypted and stored.
Only this refresh and model discovery hold the exclusive credential lease. A run
that finds the lease held waits up to four minutes for the other operation, then
uses its result. Leases do not permit automatic takeover: only the owning
operation releases the credential after its sandbox is deleted. An interrupted
owner that cannot finish cleanup requires reconnecting the subscription. The run
sandbox is destroyed using the existing run lifecycle. The access and ID tokens
are redacted from persisted harness output. Subscription execution uses the client's
native filesystem permission profile: model tools may edit the workspace, but cannot
read the auth home (including through symlinks). The trusted launcher runs as root
inside the disposable container so it can create the nested Linux user namespace;
model commands run with dropped capabilities under that namespace and filesystem
policy. The pinned executable is installed outside the writable workspace. Workspace
ownership is restored after credential cleanup. A snapshot must run as root or support noninteractive
sudo, and support the client's Linux sandbox; failures never fall back to unrestricted execution.

Runtime limits and provider subscription quotas apply to subscription runs.
Broker request-count and per-call output-token caps apply only to API-key runs;
native subscription inference does not pass through that broker.
Anthropic subscription login is not offered. A live sign-in and inference test
requires the account holder to complete provider approval; automated tests mock
that boundary.

### Automation provider catalogs

The automation model picker lists providers: OpenAI, Anthropic, Google Gemini,
xAI, Mistral, and DeepSeek. Each provider opens a submenu of models from the AI
Gateway catalog. API keys and subscriptions are managed in model access
settings.

Automations do not store a model credential. The worker picks the inference
source when each run starts from the organization's model access settings: a
ChatGPT subscription for the Codex harness, then the newest active API key for
the provider. Only without either is inference billed through Responder. An
API-key run looks the model up in the key's catalog and uses the provider's ID
for it, since AI Gateway names can differ (`claude-sonnet-4.5` is
`claude-sonnet-4-5-20250929` at Anthropic). If the provider rejects the key or
does not list the model, the run fails; it never falls back to Responder
inference. For a saved connection, the server fetches the provider's current
model catalog using that credential. New keys are checked against the catalog
before storage. Catalog calls
are tenant-scoped and use fixed provider URLs, bounded timeouts, and no redirects.
The picker excludes non-conversational model types and explicitly incompatible
capabilities. Catalog visibility does not guarantee inference quota or access to
every feature of a model; the provider remains authoritative at run time.

OpenAI uses the Responses API, Anthropic uses Messages, and the other providers
use their OpenAI-compatible Chat Completions APIs through provider-specific
broker routes. All broker calls validate provider, model, and run grant, reserve
request/output budgets, and keep provider keys outside the sandbox. New providers
run with OpenCode. The native Codex harness is limited to OpenAI. The Claude
Agent SDK is limited to Anthropic.

Subscription catalogs come from the official client's `account/read` and
`model/list` methods in a temporary sandbox with the encrypted saved auth cache.
Discovery takes an exclusive credential lease, persists any managed refresh,
and deletes the sandbox afterward. It cannot run concurrently with inference
using the same subscription. Subscription model metadata is cached for five minutes per workspace and connection;
in-flight requests share the same discovery. Explicit refresh bypasses cached results.
API-key catalogs reload when opened. There is no hard-coded model list in the picker.
