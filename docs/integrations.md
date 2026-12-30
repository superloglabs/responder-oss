# Integration setup

Set `RESPONDER_PUBLIC_URL` to the stable HTTPS origin of your deployment, for
example `https://responder.example`. Replace `<public>` below with that origin.

Provider application credentials belong in the deployment secret environment.
Customer installations and refreshable credentials are tenant-scoped in
Postgres and encrypted before storage. Configure the same base64-encoded
32-byte `CREDENTIAL_ENCRYPTION_KEY` for the control plane and worker.

## Connect from MCP or the management API

Use `list_available_integrations` to discover configured providers, then
`start_integration_connection` with the selected `provider`. The REST equivalents
are `GET /api/v1/integrations/available` and `POST /api/v1/integrations/connect`.

Slack, GitHub, Sentry, Discord (only in workspaces with the `automations` capability),
Vercel, Linear, Google Cloud, Axiom, PostHog, Cloudflare, and Railway normally return a provider
consent URL. Railway connected this way is read-only. Sentry may recover an existing installation and return `connected` without
another consent prompt. The person opens the consent link, approves access, and
returns to chat. The browser must be signed into the same Superlog user and
workspace that authorized the MCP client; callback identity checks are unchanged.
Links expire after ten minutes, and requesting a new link invalidates the previous
flow for that user, workspace, and provider. Do not log or share the URLs.

After consent, call `list_integrations` to verify the connected account and select
resources. Use `refresh_integrations` to reload Slack channels or GitHub
repositories when needed. Google Cloud may also need project selection and setup
in the provider callback flow. A returned URL is not proof of a connection.

Providers with additional configuration or credential entry return
`connectionType: secure_setup` and a setup link instead of a consent URL. Never
collect their API keys or other secrets in the conversation. Provider application
credentials remain server configuration, not tool arguments.

## Manage a connection in Signal setup

Each connected Signal source has a manage page in setup. It shows what the
connection is, from the non-secret metadata saved when it connected, and opens
the connect form again to replace keys or sign in again. The AWS page chooses
the regions whose CloudWatch error lines Superlog receives (see CloudWatch Logs
subscriptions), or, where the deployment has no log destinations, adds the
CloudWatch telemetry source. The Google Cloud page adds the project's
telemetry source, the Railway page chooses the environments whose logs
Superlog reads, the Render page chooses the services and workspaces whose logs
Superlog reads, the PostHog page chooses the projects whose error logs
Superlog reads, and the Vercel page creates or removes the installation's
drains (see Telemetry sources). Either way Signal reads new errors as
they arrive rather than only during an investigation.

**Disconnect** calls `DELETE /api/integrations/<provider>/accounts/<id>`, where
`<provider>` is `aws`, `axiom`, `braintrust`, `datadog`, `gcp`, `grafana`, `jira`, `langfuse`, `linear`, `posthog`,
`railway`, `render`, `sentry`, or `vercel`. It deletes the stored credentials but does not revoke access on the
provider's side; each manage page says what to revoke there. A Vercel
connection's drains are deleted and their ingest key revoked first; while
Vercel refuses to delete a drain, the connection stays and the request fails
with `502`. A drain Vercel answers with `401` or `403` counts as gone, since
uninstalling the integration removes its drains. Responder refuses
with `409` while an active automation still uses the connection, or while
records of Linear tickets created with it remain. OpenTelemetry has no connection to
remove: services send data with ingest keys, managed in **Settings → Ingest
keys**.

## Runs that alerts start

An alert's text comes from outside the workspace, so a run or investigation
that an alert started only reads its connections, whatever access level they
were connected with. Alerts here are runs started by Sentry, error issues,
Axiom, SigNoz, Honeycomb, Better Stack, the webhook trigger, and Slack
messages that an app posted, such as telemetry alerts and synthetic checks.
Such a run:

- gets only the tools of PostHog, Datadog, Honeycomb, SigNoz, Better Stack,
  Sentry, and ClickStack that declare themselves read-only, or that declare
  nothing and whose names do not say they write;
- gets Axiom's read tools, with its query tools called without saving their
  results;
- gets only the custom MCP tools that declare themselves read-only
  (`readOnlyHint`);
- opens a full-access Supabase project with `read_only=true`;
- is not offered Railway redeploy or restart;
- reads its Slack context channels but posts, uploads, and reacts only in the
  thread that started it.

It still reports through the automation's notification channels and can file a
Linear ticket or open a pull request. Runs a person starts, such as a Slack
message from a person, tag mode, or a scheduled run, keep each connection's
access level.

## Linear

Create a Responder-owned Linear OAuth app. Responder requests the `read`,
`write`, `app:mentionable`, and `app:assignable` scopes:

- OAuth callback: `<public>/api/integrations/linear/callback`
- Webhooks: enabled, with URL `<public>/api/webhooks/linear` and the
  **Agent session events** category
- Environment: `LINEAR_CLIENT_ID`, `LINEAR_CLIENT_SECRET`, and
  `LINEAR_WEBHOOK_SECRET`, the app's webhook signing secret
- Optional: `LINEAR_ISSUE_LABEL`, the label added to every issue Responder
  creates. It defaults to `Responder`.

New connections authorize this app and record its client ID in their
metadata. Connections made through an earlier app keep working when
`LINEAR_ADDITIONAL_APPS` lists it as JSON,
`[{ "clientId": "…", "clientSecret": "…", "webhookSecret": "…" }]`. A
connection's token is refreshed with the app it records, or the default app
when it records none. Connections made before Responder recorded the app carry
no client ID and follow `LINEAR_CLIENT_ID`. Before changing the default app,
set `metadata.clientId` to the current client ID on every Linear connection
that lacks one; otherwise their token refreshes fail and their agent sessions
go unanswered. Linear rotates the refresh token on every refresh, so
only one deployment may refresh a given connection's token. A webhook is
accepted when it verifies with any listed app's webhook secret, and an agent
session is answered only by a connection of the app whose secret signed it.

While customers move from another product that uses the same Linear app, an
entry in `LEGACY_WEBHOOK_FORWARDS` for `/api/webhooks/linear` names that app by
its client ID, which Linear sends as `oauthClientId` in agent session events.
Each such event goes to one product: Responder when a workspace whose
telemetry notifications are not paused holds the Linear workspace through a
connection of that app, otherwise the other product, so one session never gets
two answers.

Responder authorizes the app with `actor=app`, so Linear shows the app, not the
person who connected it, as the creator of each issue. Settings asks
connections made before this change to reconnect. Every created issue also
carries the workspace label from `LINEAR_ISSUE_LABEL`. Responder creates the
label on first use. If Linear refuses the label, the issue is still created
without it.

Signal can file its findings in a Linear team with the same connection, from a
button or for every finding. Those issues carry the `Signal` label instead.
Signal follows each issue it filed by reading the issue's state, so no extra
webhook category is needed: a completed issue resolves its finding and a
canceled one marks it irrelevant.

People can mention Responder in a Linear issue or comment, or delegate an
issue to it. Linear opens an agent session, and Responder runs the request as
a tag mode turn with tag mode's model, instructions, repositories, and
integrations. With simplified navigation, it works as an assistant that can
open pull requests and change the workspace; otherwise it investigates.
Responder posts progress, the reply, and any failure to the session. Replies in
the session continue the same turn history and sandbox. Tag mode must be on;
otherwise the session shows an error. Connections made before mentions existed
must reconnect to grant the app scopes. When one Linear workspace is connected
to several Responder workspaces, the most recent connection through the
session's app answers. Responder
verifies `Linear-Signature` and rejects deliveries signed more than a minute
earlier.

Add the connected Linear workspace to an agent's context to let investigations
inspect teams, projects, and existing issues. Agent context uses Linear's
read-only MCP endpoint. The only write path is Responder's controlled
`create_linear_ticket` tool.

When **Create Linear tickets for issues** is enabled, report submission creates
a pending ticket request only for issues first found by that investigation.
Recurrences do not create a request. A separate follow-up lets the agent choose
the Linear team and optional project, creates the ticket, then stores its Linear
ID, identifier, and URL on the Responder issue.

The editable Markdown description template supports `{{issue_id}}`,
`{{issue_url}}`, `{{title}}`, `{{description}}`, `{{severity}}`,
`{{evidence}}`, and `{{remediation}}`. Responder renders the template before
the controlled creation tool writes to Linear.

Automations can add a Linear connection as a connector. The automation context
broker serves one MCP server for it: Linear's read-only tools (issues,
projects, teams, users, labels, and workflow states) and a `create_issue`
tool. `create_issue` takes the team, title, and Markdown description, and
optionally an assignee, labels, priority, project, workflow state, and parent
issue. The broker makes the write itself, records it as an action of the run,
and uses the action attempt ID as the Linear issue ID, so a retry does not
create a second issue. The agent picks the assignee itself, for example by
reading a commit's author through `github_api` and matching them to a Linear
user.

## Jira

Jira is offered only to workspaces with Signal, which files findings as Jira
issues. It connects in one of two ways:

- **Atlassian sign-in**, when `JIRA_CLIENT_ID` and `JIRA_CLIENT_SECRET` are
  set. Create an OAuth 2.0 (3LO) app in the Atlassian developer console with
  resource-level access, the Jira API classic scopes `read:jira-work` and
  `write:jira-work`, and the callback `<public>/api/integrations/jira/callback`.
  Responder also requests `offline_access` for a refresh token. Set the app's
  distribution to Sharing so other Atlassian sites can authorize it. Issues
  are created as the person who connected, through
  `https://api.atlassian.com/ex/jira/<cloud ID>`. When the Atlassian account
  has granted the app more than one site, the member picks one in Signal's
  Jira page. Atlassian rotates the refresh token on every refresh, so tokens
  are refreshed under the credential lease, and a refused refresh marks the
  connection as failed until it is reconnected.
- **API token**, always available: a `*.atlassian.net` site, an Atlassian
  email, and an API token. Issues are created as the token's account, which
  suits a service account.

Each site is one connection, so connecting a site again either way replaces
its stored credentials.

## Slack

Configure a distributed Slack app with:

- OAuth redirect: `<public>/api/integrations/slack/callback`
- Events request URL: `<public>/api/webhooks/slack`
- Interactivity URL: `<public>/api/webhooks/slack/actions`
- Bot events: `app_home_opened`, `app_mention`, `message.channels`,
  `message.groups`, and `message.im`
- Bot scopes: `app_mentions:read`, `channels:history`, `channels:join`,
  `channels:read`, `chat:write`, `chat:write.public`, `files:write`, `groups:history`,
  `groups:read`, `im:history`, and `reactions:write`
- User scope: `search:read`
- App Home: turn on the **Messages Tab** and allow users to send messages
  from it
- Environment: `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, and
  `SLACK_SIGNING_SECRET`

New connections install this app. Connections made through an earlier app
keep working when `SLACK_ADDITIONAL_APPS` lists it as JSON,
`[{ "appId": "A…", "signingSecret": "…" }]`. Requests signed by any listed app
are accepted, and each event is handled only by connections of the app it was
sent to (`api_app_id`), so a workspace with both apps installed runs once.
Reconnecting moves a connection to the default app.

While customers move from another product that uses the same Slack app,
`LEGACY_WEBHOOK_FORWARDS` passes that app's requests on to it, as JSON:
`[{ "path": "/api/webhooks/slack", "appIds": ["A…"], "url": "https://…" }]`,
with a second entry for `/api/webhooks/slack/actions`. Events go to both
products, and the other product's answer is returned, so Slack retries when it
misses one. An interaction goes to the other product unless a workspace whose
telemetry notifications are not paused holds the Slack workspace.

Connecting Slack turns tag mode on with its starting settings, unless the
workspace has already saved tag mode settings.

### Slack Connect channel

When `SLACK_CONNECT_HOST_TOKEN` is set, connecting Slack shares a Slack
Connect channel named `<workspace>-superlog` between the operator's Slack and
the workspace's, once per workspace. A worker job does this:

1. The operator's bot creates the channel and invites the members listed in
   `SLACK_CONNECT_HOST_USER_IDS`. A failed invitation is logged and the
   channel is still shared; add those members by hand.
2. It invites the workspace's Slack app to the channel. The app accepts and
   adds the member who connected Slack. If the workspace requires an admin to
   approve Slack Connect channels, the job retries adding the member for about
   four hours.
3. If the app can't accept, for example because the connection predates the
   Slack Connect scopes or the workspace's plan doesn't allow it, the member
   who connected Slack gets a Slack Connect invitation by email instead.

The host token is a bot token from a Slack app installed in the operator's
Slack, with `channels:manage`, `channels:write.invites`, and
`conversations.connect:write`. The operator's Slack must be on a paid plan.
While the token is set, Slack connections also ask for
`channels:write.invites` and `conversations.connect:write`, so add both to
the Slack app's bot scopes before setting it. The table
`slack_connect_channels` records each workspace's channel and its status.

A mention in a thread reads the thread's earlier messages with the bot token,
so a request such as "look at this" refers to the alert above it. The turn
gets at most 50 of those messages and 30,000 characters: the thread's first
message and the newest replies, with a note of how many were left out. A later
mention in the same thread reads only the messages posted since the last turn
that read the thread, minus the replies tag mode posted itself. When Slack
refuses the read or takes longer than 15 seconds, the turn answers from the
mention alone, and the next mention reads those messages again.

A direct message to the app works like a mention. Tag mode answers in the
message's thread, and a reply in that thread continues the same conversation.
A new message starts a new conversation. When tag mode is off, the app replies
that an admin has to turn it on. The first time a person opens the app's
Messages tab, the app sends them a welcome message once.

Tag mode answers mentions and direct messages from members of the connected
Slack workspace only. Messages from guests and from people in another Slack
organization, such as in a Slack Connect channel, are ignored. Within an
Enterprise Grid org, members of its other workspaces are answered in channels
not shared outside the org. Automations that watch a channel still see every
message in it.

When more than one Superlog workspace connects the same Slack workspace, a
mention in a channel goes to the workspaces whose automation or agent chose
that channel. Otherwise, and for every direct message, it goes to the
workspace that connected Slack first.

Responder searches Slack on demand through Slack's `search.messages` Web API
method with the connecting user's token. Search accepts Slack's search syntax,
such as `from:`, `after:`, `has:`, and quoted phrases, except `in:`: Responder
sets the channel constraint itself, so Slack searches, counts, and pages only
allowed channels and never the connecting user's direct messages; any result
from another channel is also dropped. An investigation searches one of its
selected channels per call. An automation with Slack as context can search up
to 50 of its channels in one call, or every channel when it has 50 or fewer,
page through results, and sort by time or relevance. Each result includes text
from message attachments, where alert bots put their content, and the thread it
belongs to. Identical investigation searches share one in-memory request and
result within an investigation; message content is not cached across
investigations. Reconnect existing installations after changing scopes. The connecting user must be able to search each selected channel, and
private channels also require the bot to be invited.

A Slack connection that only triggers an automation gives its runs the
thread that started the run: they can read it, reply in it, and react to the
message that started the run and the thread's first message. Add the same
connection as a connector to give runs search, channel history, and posting in
its channels. The same applies to other triggers: a Sentry connection gives
Sentry tools only when it is also a connector.

A person's reply in a run's thread continues the run only when it mentions the
app. A reply that does not mention the app is left to the people in the thread,
unless it is also sent to the channel: then it is a new message and can start a
run of its own.

An automation's agent can add up to five buttons to a Slack message it posts,
through `post_notification` or `slack_post_message`. Each button carries the
run ID, and the run's action attempt for the message records the button labels
and the Slack connection that posted it. A press reaches the interactivity URL,
which accepts it only when that run posted the message through a connection to
the same Slack workspace. The press is stored as a message on the run, which
then starts its next turn and answers in the message's thread. The first press
on a message is the choice: the buttons are replaced with who pressed which
one, and later presses are refused. Anyone who can see the message can press
a button. A paused run's sandbox is deleted after 24 hours, so a later press
continues the conversation in a new sandbox, where the agent repeats any
changes it had not pushed.

Runs started by Sentry, Axiom, SigNoz, or Honeycomb alerts share an issue
catalog per automation, when the automation reports to Slack. Before it
investigates, the agent searches the issues the automation already reported
(`find_issues`, by embedding similarity and text) and lists the automation's
runs that are going or finished in the last 30 minutes (`list_runs`). A repeat
of a known issue is counted on it with `attach_issue` and not posted. When
earlier runs are handling the same problem, the run ends quietly and the
earliest run reports for all of them. A run that reports calls `file_issue`
with the number of later runs it saw for the same problem. The Slack posts and
pull requests a run makes are recorded on the issue it filed or attached to.
The agent decides what counts as the same problem.

Watched channels accept app-authored CloudWatch alarm notifications from AWS
and Amazon Q Developer in chat applications. Responder starts investigations
only for `ALARM` notifications, normalizes the alarm name, region, state, and
CloudWatch link when present, and ignores `OK` and `INSUFFICIENT_DATA`
notifications. Add the matching AWS account as Agent context so the worker can
inspect the exact alarm, metric history, affected resource, and related logs.

## Discord

Create a Discord application with a bot and enable **Requires OAuth2 Code Grant**.
Configure:

- OAuth redirect: `<public>/api/integrations/discord/callback`
- Interactions endpoint: `<public>/api/webhooks/discord`
- Installation scopes: `identify`, `applications.commands`, and `bot`
- Bot permission: View Channels
- Environment: `DISCORD_APPLICATION_ID`, `DISCORD_BOT_TOKEN`,
  `DISCORD_CLIENT_SECRET`, and `DISCORD_PUBLIC_KEY`

Connecting Discord installs the application into one server, synchronizes its
text and announcement channels, and registers a guild-scoped `/automate`
command. Automations can watch selected channels. Invoking `/automate` starts
every matching enabled automation, with the optional `context` argument added
to the trigger payload. Interaction signatures are verified before the guild
and channel are matched, and retries are deduplicated by interaction ID.

## DevRev

DevRev is an automation trigger, available in workspaces with the `automations`
capability. Connect it from Settings or from a DevRev trigger card with a
personal access token from a DevRev admin. Responder reads the organization with
`dev-orgs.get`, stores the token encrypted, and registers a `work_created`
webhook for the connection:

```text
<public>/api/webhooks/devrev/<connection>
```

The endpoint answers DevRev's verify challenge, then checks each event's
`X-DevRev-Signature`, the HMAC-SHA256 of the raw body under the secret DevRev
returned for the webhook. Only new tickets start runs; other work items are
ignored. Each ticket starts each matching automation once, so redelivered
events do not start a second run. Reconnecting the same DevRev organization
registers a new webhook and tries to delete the old one. If that fails, the
old webhook keeps sending events, which are refused because their signature
no longer matches; delete it in DevRev.

When a run's first turn ends, Responder posts its final reply, or the failure,
as an internal comment on the ticket, so the customer does not see it. Comments
are posted as the person who created the token. A comment that cannot be posted
is recorded as a `devrev_comment_failed` run event. Follow-up turns continue on
the run page.

## Sentry

Create a public Sentry integration with:

- External installation URL:
  `https://sentry.io/sentry-apps/<SENTRY_APP_SLUG>/external-install/`
- Redirect URL: `<public>/api/integrations/sentry/callback`
- Webhook URL: `<public>/api/webhooks/sentry`
- Resource subscriptions: `issue.created` and `issue.unresolved`
- Permissions: Organization read, Project read, and Event read
- Verify install: enabled
- Environment: `SENTRY_APP_SLUG`, `SENTRY_CLIENT_ID`, and
  `SENTRY_CLIENT_SECRET`

Responder validates `Sentry-Hook-Signature`, synchronizes visible projects,
and triggers only agents whose installation and project match.

Metric issues, which Sentry opens and reopens each time an alert rule fires,
do not start agents or automations. The rule counts errors that already arrive
as their own issues.

An automation's Sentry trigger can leave out environments. The webhook
payload has no environment, so Responder reads it from the issue's first event
for a new issue and from its latest event for a regression, after replying to
Sentry. An issue whose environment every matching trigger leaves out does not
start a run. When the environment cannot be read, the run starts. Sentry sends
`issue.created` once per issue, so an issue first seen in a left-out
environment does not start a run when it later reaches another environment.

## GitHub

Configure a public GitHub App with:

- Installation target: any account
- Request user authorization during installation: enabled
- OAuth redirect URI: `<public>/api/integrations/github/callback`
- Setup URL: leave unset
- Repository-access updates can return to the OAuth redirect URI with
  `setup_action=update` and no OAuth code. Responder preserves the installation
  and completes an explicit OAuth authorization before synchronizing it.
- Repository permissions: Contents read/write, Pull requests read/write,
  Metadata read, and read-only Actions, Checks, Commit statuses, and Issues.
  Automation agents read pull request CI state and issues on private
  repositories, and public user profiles, through the worker's `github_api`
  tool.
- Account permission: Email addresses read-only
- Webhook URL: `<public>/api/webhooks/github`
- Subscribe to: Pull request and Pull request review
- Environment: `GITHUB_APP_ID`, `GITHUB_APP_SLUG`,
  `GITHUB_APP_PRIVATE_KEY`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, and
  `GITHUB_WEBHOOK_SECRET`

A connection stores every repository its installation covers, so Responder
connects an installation only when the authorizing user can see all of its
repositories. A GitHub organization owner or admin, or someone with access to
every repository of that installation, connects it.

New connections install this app. Connections to installations of an earlier
app keep working when `GITHUB_ADDITIONAL_APPS` lists it as JSON,
`[{ "appId": "…", "privateKey": "…", "webhookSecret": "…" }]`. Responder
creates an installation's tokens with whichever configured app owns it, and
accepts webhooks signed by any of them. An entry in `LEGACY_WEBHOOK_FORWARDS`
for `/api/webhooks/github` names GitHub Apps by their numeric ID; their events
go to both products, and GitHub gets the other product's answer. GitHub does
not retry a failed delivery; it can be redelivered from the app's advanced
settings or its deliveries API.

When that app's setup URL points at `/api/integrations/github/callback`,
`LEGACY_GITHUB_SETUP_URL` names the other product's setup address. A callback
whose state Responder created continues in Responder. A callback without state,
which GitHub sends after someone changes an installation on GitHub, stays in
Responder when the signed-in user has a GitHub connection pending or their
active workspace holds the installation. Otherwise it goes to the cell the
browser last used, when that is another cell. Every other callback is
redirected to the other product with its query unchanged. Where a callback
without state goes depends only on the browser's own session and cookies.

The private key never enters the investigation sandbox. Responder creates a
short-lived installation token and materializes only selected repositories.
A review on a pull request that a tag mode thread or an automation run opened
continues that thread or run. The review must come through the GitHub
installation and repository, by GitHub ID, that the thread's or run's
workspace holds; merges are matched the same way. GitHub sends one
`pull_request_review` event per review. Responder reads the review's inline comments and passes the review and
its comments to the thread or run as one message, on the pull request's latest
commit. Comments that do not fit in the message are left out, and the message
says how many. The agent checks each comment, pushes fixes with `update_pull_request`,
and answers each comment with `reply_to_pull_request_comment`. A tag mode
thread answers in its Slack thread or Linear session; an automation run shows
the turn on its run page.

- Reviews from bots, and from people GitHub lists as the repository's owner, a
  member of its organization, or a collaborator, start a turn. Other people's
  reviews and the app's own replies are ignored.
- Bot reviews start at most five turns per pull request, so a reviewer that
  comments on every commit cannot keep the agent pushing.
- Pushes are fast-forward only, so commits pushed by someone else are never
  overwritten.
- Starting a review turn replaces the repository's checkout with the pull
  request's latest commit. Earlier changes in that checkout are saved as a
  patch file beside it.
- Pull requests from remediation and suggestion jobs are not continued.

### Pull request author

By default the GitHub App opens pull requests, so GitHub shows its bot account
as their author. Review bots such as CodeRabbit and Greptile bill per pull
request author, and some charge extra for a bot author. A member can choose
**Use my account** under **Settings → Workspace → Pull requests** to have
Responder open the workspace's pull requests from their GitHub account
instead. GitHub then shows the member as the author, opened through the app.

- The member authorizes the GitHub App on GitHub. Responder keeps the
  resulting user access token encrypted, with its refresh token, and
  refreshes it before it expires. Enable **Expire user authorization tokens**
  on the GitHub App so the token can be refreshed; a token that does not
  expire also works.
- The member's GitHub account must reach one of the workspace's GitHub App
  installations. A user token can only do what both the member and the app
  may do.
- Before opening a pull request, the worker checks that the member can push
  to the repository. Otherwise, or when the token cannot be loaded, the
  GitHub App opens it as before. When GitHub rejects the token, the setting
  shows **Reconnect** and the app opens pull requests until a member
  connects again.
- Only opening the pull request and its first commit use the member's
  account. Later pushes and review replies come from the app, so the app's
  replies are still ignored as reviews.
- The setting stops applying when the member leaves the workspace. The member
  or a workspace admin can switch back to the app with **Use the app**.

### Pull request triggers

In workspaces with the `automations` capability, a GitHub trigger starts a run
when a pull request is opened, merged, or both, in the repositories the trigger
selects. The trigger uses the same `pull_request` webhook and needs no other
subscription.

- A draft counts as opened when it is marked ready for review. A pull request
  starts each automation at most once per event, even when GitHub delivers the
  event again or the pull request goes back to draft.
- On a public repository, a pull request starts a run only if GitHub lists
  its author as the repository's owner, a member of its organization, or a
  collaborator. This applies to merged pull requests too.
- Pull requests the app opens do not start a run when opened, so an
  automation that opens pull requests cannot start itself. Their merges do
  start runs. Without `GITHUB_APP_SLUG`, opened pull requests do not start
  runs, because the app's own cannot be told apart. A pull request Responder
  opens from a member's account is recognized by its branch, which Responder
  records before creating it.
- The agent is told to treat the pull request's title, body, diff, and
  comments as untrusted data.
- The run's trigger payload is the pull request as it was when the event
  arrived. The agent's `github_api` tool can read the pull request's
  repository even when the automation does not check it out. The run cannot
  change that repository unless the automation checks it out.
- The agent can post one review on the pull request that started the run with
  `review_pull_request`: a summary and inline comments on lines of its diff.
  The review only comments; it never approves or requests changes. The tool
  is offered only to runs that a pull request started, and it posts only on
  that pull request. A repeated call with the same review returns the review
  already posted.
- Runs report to the automation's Slack notification channels, like scheduled
  and Sentry runs.

## Datadog

Connect Datadog from Settings and choose the matching Datadog site. Alerts can
arrive through a watched Slack channel, while investigations use Datadog's MCP
endpoint for the connected site.

## Dash0

Connect Dash0 from Settings with the organization MCP endpoint shown under
**Organization settings → Endpoints → MCP**. Responder dynamically registers an
OAuth client, redirects the member through Dash0 consent, and refreshes the
short-lived organization-scoped tokens outside the investigation sandbox. The
OAuth callback is:

```text
<public>/api/integrations/dash0/callback
```

No deployment-level Dash0 client ID, secret, or static auth token is required.
Each Dash0 organization is a separate integration account. The worker exposes
only MCP tools explicitly annotated as read-only and blocks Agent0 delegation
tools, so investigations query Dash0 telemetry directly without consuming
Agent0 investigation credits.

After OAuth completes, copy the generated webhook URL and Authorization header
from Responder into a Dash0 **Webhook** notification channel under
**Organization settings → Notification Channels**. Assign that channel directly
to check rules or route alerts to it by labels. Responder authenticates the
channel with a per-connection bearer secret and starts agents configured for
that Dash0 account only when it receives `alert.ongoing`; resolved, superseded,
and closed notifications are acknowledged without starting investigations.

## PostHog

PostHog gives investigations, tag mode, scans, and automations its alerts,
dashboards, error tracking, events, insights, logs, replay, replay vision, SQL,
tracing, and web analytics. Connect it from Settings, the agent or tag mode
settings, or the automation editor. Settings and the automation editor ask for
an access level:

- **Read only** uses PostHog's read-only tools mode.
- **Read and write** turns PostHog's read-only mode off and adds annotations,
  cohorts, experiments, feature flags, notebooks, and surveys. Automations can
  then change PostHog. Investigations, tag mode, and scans still only read.

Responder dynamically registers an OAuth client against PostHog's hosted MCP
endpoint and refreshes the project-scoped tokens outside the investigation
sandbox. The OAuth callback is:

```text
<public>/api/integrations/posthog/callback
```

No deployment-level PostHog client ID, API key, or static token is required.
Each connection has one access level, and a read-write connection is named
"PostHog · read-write". Investigations always use the read-only MCP URL, and
the worker also rejects any tool that is not explicitly annotated read-only.

Automations reach PostHog through the run-scoped context broker at
`/api/automation-context-broker/v1/<connection>`. The broker refreshes the
OAuth token and lists tools itself. On a read-only connection it serves and
forwards only tools annotated read-only; on a read-write connection it serves
every tool the read-write MCP URL lists, except to a run an alert started (see
[Runs that alerts start](#runs-that-alerts-start)). PostHog is context only for
automations. Runs start from another trigger, such as a watched Slack channel
or a schedule.

Configure the PostHog alerts Responder should investigate with a **Slack**
notification destination that points to a watched channel. Responder recognizes
messages from the PostHog Slack app, queues the channel's configured agent, and
marks the Slack input as PostHog-originated. Resolved, recovered, auto-disabled, and
errored lifecycle messages are acknowledged without starting investigations.
The connected PostHog project remains read-only investigation context; alert
delivery does not require a second public webhook or shared secret.

## Grafana

Connect Grafana from Settings or the automation editor and choose the
deployment. Grafana is context for investigations and automations; alerts still
arrive through a watched Slack channel or another trigger.

**Grafana Cloud** uses Grafana's hosted MCP server. Enter the stack URL, for
example `https://acme.grafana.net`. Responder derives the stack-scoped endpoint
`https://mcp.grafana.com/mcp/<stack>.grafana.net`, dynamically registers an
OAuth client, and requests only the `grafana:read` and `grafana:query` scopes.
Each stack is a separate integration account. The OAuth callback is:

```text
<public>/api/integrations/grafana/callback
```

No deployment-level Grafana client ID, secret, or API key is required.

**Self-hosted Grafana** uses the open source
[`mcp-grafana`](https://github.com/grafana/mcp-grafana) server, which the worker
runs as a child process. Create a service account with the Viewer role, add a
token, and enter it with the Grafana URL. Responder verifies the token against
`/api/org` and stores it in the encrypted tenant credential envelope. The URL
must use public HTTPS; loopback HTTP is accepted only during local development.

The worker starts `mcp-grafana` with write tools disabled and only the search,
datasource, Prometheus, Loki, Tempo, Pyroscope, Elasticsearch, Graphite,
CloudWatch, alerting, dashboard, folder, annotation, incident, OnCall, Asserts,
Sift, navigation, and query-example categories. Raw API, SQL, rendering,
snapshot, plugin, admin, and provisioning tools stay off. The child process
reaches Grafana through a worker-local SOCKS5 proxy that rejects private,
link-local, and loopback addresses in production. Local development also
permits loopback hosts. The token never enters the repository investigation
sandbox.

In both modes the worker exposes only tools annotated read-only.

Automations can use a Grafana connection as context. The worker gives each run
one server per Grafana connection, served by the run-scoped context broker at
`/api/automation-context-broker/v1/<connection>`. For Grafana Cloud the broker
refreshes the OAuth token, lists tools itself, and forwards calls only to tools
annotated read-only. For self-hosted Grafana the broker starts the same
`mcp-grafana` process, with the same categories and egress proxy, for each tool
call and for listings it has not cached in the last ten minutes, so the service
account token stays in the control plane.

The worker and control plane images install a pinned `mcp-grafana` release and
set `MCP_GRAFANA_BINARY`. Local development downloads the same release into
`.tools/` on the first `pnpm local:dev` or `pnpm dev:worker` start.

## Cloudflare

Cloudflare is read-only context for investigations, tag mode, and automations:
Workers logs and analytics, deployments, and account and zone configuration.
Connect it from Settings or the automation editor. Responder uses Cloudflare's
hosted API MCP server at `https://mcp.cloudflare.com/mcp`, dynamically registers
an OAuth client, and requests only the identity and refresh scopes. Cloudflare's
consent screen then preselects its **Read only** permissions. The OAuth callback
is:

```text
<public>/api/integrations/cloudflare/callback
```

No deployment-level Cloudflare client ID, secret, or API token is required.

The server's `execute` tool runs JavaScript that can call any Cloudflare API
endpoint, so the granted scopes are the read-only boundary. Responder accepts
only scopes that read (`read`, `metadata_read`, `monitoring`, and `report`
scopes, plus `offline_access`). It refuses a grant with any other scope when
connecting, and checks the grant again after every token refresh. If the
person picks other permissions on the consent screen, the connection fails and
asks them to choose read-only permissions.

Each connection belongs to the Cloudflare user who authorized it, so
reconnecting the same user updates that connection. Responder stores the
accounts the user could reach when connecting and passes their names and IDs to
the agent, which passes `account_id` to `execute`. The worker and the context
broker expose only `search`, `execute`, `docs`, and `whoami`. The OAuth tokens
stay outside the investigation sandbox.

Automations reach Cloudflare through the run-scoped context broker at
`/api/automation-context-broker/v1/<connection>`. The broker refreshes the
OAuth token, checks the grant, lists tools itself, and forwards calls only to
the same four tools.

Cloudflare is context only. Runs start from another trigger, such as a watched
Slack channel or a schedule.

## Railway

Railway gives investigations, tag mode, and automations its projects,
deployments, runtime, build, and HTTP logs, and resource and HTTP metrics.
Connect it from Settings, the agent or tag mode settings, or the automation
editor, and choose an access level:

- **Read only** requests `workspace:viewer`.
- **Read and redeploy** requests `workspace:member`. Tag mode and automations
  can then redeploy or restart a deployment when asked. Alert investigations,
  automation runs that alerts start, and scans still only read.

Railway does not register OAuth clients dynamically. Its client ID is the URL
of a client metadata document that Responder serves, so no deployment-level
Railway client ID, secret, or API token is required. Railway must reach both
URLs over public HTTPS:

```text
<public>/api/integrations/railway/client-metadata.json
<public>/api/integrations/railway/callback
```

Railway's consent screen asks which workspaces to share.

Responder refuses a grant with any scope beyond the chosen level, at
connection and after every token refresh. Each Railway user and access level
is one connection, so reconnecting updates it. Responder stores the shared
workspaces and passes their names and IDs to the agent.

The tools are `list_railway_projects`, `list_railway_deployments`,
`get_railway_deployment_logs`, `get_railway_environment_logs`,
`get_railway_http_logs`, `get_railway_metrics`, and `get_railway_http_metrics`,
plus `redeploy_railway_deployment` and `restart_railway_deployment` for
redeploy connections. Each runs one fixed query against Railway's public
GraphQL API; none reads environment variables. The worker serves them to
investigations, and the run-scoped context broker at
`/api/automation-context-broker/v1/<connection>` serves them to automations.
Railway access tokens last an hour; the broker refreshes one before it
expires. The OAuth tokens stay outside the investigation sandbox.

Railway has no log drains. To start runs and Signal from Railway errors, read
a connection's environments into Superlog (see Telemetry sources): their error
lines become error issues, which can trigger automations, alert, and start
Signal. Signal setup lists Railway with the other telemetry sources; it
connects read-only and its manage page chooses the environments.

## Render

Render gives Superlog the logs of the services a workspace chooses, so their
errors become error issues and start Signal. It is offered only with Signal
on and is set up only in Signal setup, which lists it with the other
telemetry sources. It is a telemetry source only: investigations get no
Render tools.

Render has no OAuth for other apps. Connect it with an API key from Render's
Account Settings → API Keys on Signal setup's Render page (`POST
/api/integrations/render/connect` with `apiKey`); its manage page chooses the
services and workspaces to read. Settings sends people there.
Responder checks the key by listing the workspaces it reaches, stores it
encrypted, and never returns or logs it. A Render key reaches every workspace
its user belongs to and cannot be limited; Responder only reads workspaces,
services, and logs with it, and does not set up Render's log streams. Each
Render user is one connection, so a new key for the same person replaces the
old one. From MCP or the management API, Render returns a secure setup link to
Signal setup's Render page.

## Axiom

Connect Axiom from Settings through the hosted MCP server's browser OAuth flow.
Responder stores the OAuth session encrypted, refreshes it outside the sandbox,
and gives runs Axiom tools by run type. Automations and tag mode may call every
Axiom tool, including writes and deletes for datasets, dashboards, monitors,
and notifiers. Alert investigations and scans get only an allowlist of
read-only query, dataset, metrics, dashboard, monitor, notifier, and service
map tools.

Signal setup lists Axiom with the other telemetry sources. Its connect page
starts the same OAuth flow and returns to setup; its manage page reconnects or
disconnects. Signal reads Axiom with the read-only allowlist above.

Agents use Axiom as investigation context. Use a watched Slack channel as the
agent input, then add Axiom under Context so the investigation can query
relevant logs, traces, metrics, dashboards, and monitor history.

Automations can use Axiom both ways. As a connector, the run reaches Axiom
through the run-scoped context broker, which refreshes the OAuth session and
forwards every tool listing and call. As a trigger, an Axiom monitor alert
starts the automation. Each Axiom connection has its own webhook:

```text
<public>/api/webhooks/axiom/<connection>
```

The trigger card's **Set up Axiom notifier** shows the URL, an `Authorization`
header value, and a body template to paste into an Axiom **Custom webhook**
notifier. Add that notifier to the monitors that should start runs. The header
secret is derived per connection from `CREDENTIAL_ENCRYPTION_KEY`, so it
survives OAuth refreshes; reconnecting Axiom as a new connection, or rotating
that key, changes it. Responder starts a run for `Open` alerts and ignores
`Closed` ones. A retried delivery with the same body does not start a second
run. Axiom-triggered automations report to their notification channels.

The hosted Axiom MCP endpoint routes query results through US infrastructure.
Review Axiom's data-routing and query-cost controls before enabling it for
sensitive or high-volume datasets.

## SigNoz

SigNoz is an automation trigger and connector, available in workspaces with
the `automations` capability. Connect it from Settings or the automation
editor with a SigNoz Cloud instance URL, such as
`https://acme.us.signoz.cloud`, and a service account API key. In SigNoz, open
**Settings → Service Accounts**, create a service account, and add an API key.
The Viewer role lets runs read telemetry; Editor also lets them change alerts
and dashboards. Responder verifies the key against
`/api/v1/service_accounts/me` on the instance and stores it in the encrypted
tenant credential envelope. Each instance is a separate integration account.
Only SigNoz Cloud hosts of the form `<tenant>.<region>.signoz.cloud` are
accepted.

As a connector, the run reaches SigNoz through the run-scoped context broker,
which forwards tool listings and calls to the region's hosted MCP server,
`https://mcp.<region>.signoz.cloud/mcp`, with the `SIGNOZ-API-KEY` and
`X-SigNoz-URL` headers. The key never enters the sandbox. The service account
role limits what the tools can do.

As a trigger, a SigNoz alert starts the automation. Each SigNoz connection has
its own webhook:

```text
<public>/api/webhooks/signoz/<connection>
```

The trigger card's **Set up SigNoz channel** shows the URL and a token. In
SigNoz, open **Settings → Alert Channels**, create a **Webhook** channel with
that URL, leave **Username** empty, and paste the token as the **Password**.
SigNoz then sends it as a bearer token. Select the channel in the alert rules
that should start runs. The token is derived per connection from
`CREDENTIAL_ENCRYPTION_KEY`; reconnecting the same instance keeps it, and
rotating that key changes it.

SigNoz sends Alertmanager's webhook body, which can hold several alerts.
Responder starts one run per firing alert, at most 20 per delivery, and
ignores resolved alerts. Alertmanager repeats firing alerts until they
resolve; an alert's fingerprint and start time identify it, so a repeat does
not start a second run. SigNoz-triggered automations report to their
notification channels.

## Honeycomb

Honeycomb is an automation trigger and connector, available in workspaces
with the `automations` capability. Connect it from Settings or the automation
editor with the team's region (US or EU) and a management API key. In
Honeycomb, a team owner opens **Team Settings → API Keys → Management Keys**
and creates a key with read access to **Model Context Protocol** and
**Environments**. Responder verifies the key and its scopes against `/2/auth`
on the region's API and stores the key ID and secret in the encrypted tenant
credential envelope. Each team is a separate integration account.

As a connector, the run reaches Honeycomb through the run-scoped context
broker, which forwards tool listings and calls to the region's hosted MCP
server, `https://mcp.honeycomb.io/mcp` or `https://mcp.eu1.honeycomb.io/mcp`,
with `Authorization: Bearer <key ID>:<secret>`. The key never enters the
sandbox. The key's scopes limit what the tools can do.

Investigations and Signal open the same server from the worker for every
connected Honeycomb team, named `honeycomb-<connection>`. They offer only the
tools that declare themselves read-only or whose names do not say they write.

As a trigger, a Honeycomb trigger or SLO burn alert starts the automation.
Each Honeycomb connection has its own webhook:

```text
<public>/api/webhooks/honeycomb/<connection>
```

The trigger card's **Set up Honeycomb webhook** shows the URL and a shared
secret. In Honeycomb, open **Team Settings → Integrations**, add a **Webhook**
with that URL and secret, and keep the default payload. Add the webhook as a
recipient on the triggers and burn alerts that should start runs. Honeycomb
sends the secret in `X-Honeycomb-Webhook-Token`. The secret is derived per
connection from `CREDENTIAL_ENCRYPTION_KEY`; reconnecting the same team keeps
it, and rotating that key changes it.

Responder starts a run for each `TRIGGERED` notification and ignores `OK`
(resolved) notifications and Honeycomb's test notifications. A retry carries
the same `X-Honeycomb-Webhook-Delivery-ID`, so it does not start a second run.
A trigger set to alert on every evaluation, rather than on change, sends a
new delivery each time it is evaluated, and each one starts a run.
Honeycomb-triggered automations report to their notification channels.

## Better Stack

Better Stack is an automation trigger and connector, available in workspaces
with the `automations` capability. Connect it from Settings or the automation
editor with a global API token from **Better Stack → API tokens → Global API
tokens**. A read-only token is enough for investigations. Responder verifies
the token by initializing a session with Better Stack's MCP server and stores
it in the encrypted tenant credential envelope. A global token covers the
whole Better Stack organization, so a workspace has one Better Stack
connection; connecting again replaces its token.

As a connector, the run reaches Better Stack through the run-scoped context
broker, which forwards tool listings and calls to
`https://mcp.betterstack.com` with `Authorization: Bearer <token>`. The token
never enters the sandbox. The tools cover incidents, monitors, on-call,
logs, metrics, and errors.

As a trigger, a new Better Stack incident starts the automation. Incidents
come from monitors, heartbeats, and telemetry alerts. Each connection has its
own webhook:

```text
<public>/api/webhooks/betterstack/<connection>
```

The trigger card's **Set up Better Stack webhook** shows the URL, a username,
and a password. In Better Stack, open **Integrations → Exporting data**, add an
**Incident webhook** under Outgoing webhooks with that URL, turn on the
**Incident started** event, set basic authentication to the username and
password, and keep the default request body. Responder also accepts the
password as `Authorization: Bearer <password>`. The password is derived per
connection from `CREDENTIAL_ENCRYPTION_KEY`; reconnecting keeps it, and
rotating that key changes it.

Responder starts a run for an incident that is neither acknowledged nor
resolved, and ignores acknowledged, resolved, and comment notifications, and
monitor or on-call webhooks sent to the same URL. The incident ID and start
time identify the incident, so a retry or a reopened incident does not start a
second run. Better Stack-triggered automations report to their notification
channels.

## Upstash

Connect Upstash from Settings with the Upstash account email and a developer
API key. Upstash's developer API authenticates with both values, so the email
is required even though the API key is the secret. Create a dedicated key for
Responder and rotate or revoke it from the Upstash console when needed. No
deployment-level Upstash environment variables are required.

Responder encrypts the account credentials in the tenant credential envelope.
During an investigation, the worker combines two read-only context layers:

- fixed Upstash CLI commands list and inspect Redis, Vector, Search, QStash,
  and team resources;
- a filtered Upstash MCP process provides Redis inspection plus QStash and
  Workflow logs, schedules, and dead-letter queues.

The worker accepts no arbitrary CLI arguments, removes mutation tools, validates
Redis commands against a read-only allowlist, and redacts credential-shaped
fields from provider output. Upstash credentials stay in the worker process and
never enter the repository investigation sandbox.

## Langfuse

Connect Langfuse from Settings with a project public key and secret key. Choose
the matching Langfuse Cloud region or enter the origin of a self-hosted Langfuse
v4 deployment. Each key pair belongs to one Langfuse project, and an agent may
select more than one connected project. No deployment-level Langfuse environment
variables are required.

Langfuse currently authenticates its Public API and MCP server with project API
keys rather than delegated OAuth. Responder verifies the project identity and
required observation tools before encrypting the key pair in the tenant
credential envelope.

During an investigation, the worker connects to Langfuse's Streamable HTTP MCP
endpoint and exposes a fixed read-only allowlist for observations, scores,
metrics, prompts, and alerts. New upstream tools are unavailable until reviewed.
Responder bounds unscoped observation searches to the latest 24 hours, limits
result sizes and concurrency, redacts credential-shaped output, and keeps the
project keys outside the repository investigation sandbox.

Signal setup lists Langfuse with the other telemetry sources. Its connect page
takes the same deployment and project keys and returns to setup; its manage
page shows the project and deployment, replaces the keys, or disconnects.
Signal reads Langfuse with the read-only allowlist above.

## Braintrust

Connect Braintrust from Settings with an API key. Braintrust keys belong to a
person and carry that person's permissions; create one scoped to the
organization the agent should read. Responder signs the key in at
`https://www.braintrust.dev/api/apikey/login`, which names the organizations it
reaches and the API URL of each one's data plane, so US, EU, and self-hosted
data planes need no setting. A key that reaches several organizations needs
the organization's name. Each connection is one organization, and an agent may
select more than one. No deployment-level Braintrust environment variables are
required.

Before encrypting the key with the organization's ID, name, and API URL,
Responder checks that the data plane's MCP server (`<API URL>/mcp`) offers
`sql_query`.

During an investigation, the worker connects to that Streamable HTTP MCP
endpoint with the key as a bearer token and exposes a fixed allowlist of tools
that read: `sql_query`, `infer_schema`, `resolve_object`,
`list_recent_objects`, `summarize_experiment`, `generate_permalink`,
`search_docs`, `search_patterns`, `list_automations`,
`list_monitoring_views`, `get_monitoring_view`, and `get_project_settings`.
Tools that write prompts, datasets, evaluators, experiments, or automations,
and new upstream tools, are unavailable. Responder redacts the key and
credential-shaped fields from tool output, limits result sizes, and keeps the
key outside the repository investigation sandbox. Braintrust caps `sql_query`
at 1,000 rows.

Signal setup lists Braintrust with the other telemetry sources. Its connect
page takes the API key and, when needed, the organization name, and returns to
setup; its manage page shows the organization and data plane, replaces the
key, or disconnects. Signal reads Braintrust with the allowlist above.

## Supabase

Connect Supabase from Settings, the agent or tag mode settings, or the
automation editor by choosing an access level and continuing to Supabase
OAuth. The user authorizes an organization, then Responder discovers
its projects through the hosted MCP server. A sole project is selected
automatically; otherwise the user chooses from a project picker. The hosted MCP
server dynamically registers the OAuth client, so no project ID,
deployment-level Supabase client ID, secret, service-role key, or database
password is required. The OAuth callback is:

```text
<public>/api/integrations/supabase/callback
```

Each project and access-level combination is stored as a separate integration
account. Agents can select one or more of these connections:

- **Logs only** enables the debugging feature and exposes the reviewed Supabase
  log retrieval and query tools available on the hosted server.
- **Logs and read-only data** also enables database tools with Supabase's
  `read_only=true` boundary, exposing SQL queries and schema inspection.
- **Full database SQL access** exposes the same reviewed database tools without
  the read-only parameter, so `execute_sql` can change project data or schema.

Project discovery uses a temporary `features=account&read_only=true` MCP scope
and calls only `list_projects`. Project choices and OAuth credentials remain in
a tenant-bound, ten-minute server-side state while the picker is open. Responder
then constructs the project-scoped hosted MCP URL from the authorized project
and access level; it never accepts that URL from the browser. The worker applies
a second exact tool allowlist and blocks the dedicated migration, Edge Function
deployment, branching, project administration, and every unreviewed tool in all
modes. Because raw SQL can still perform DDL in the full-access preset, blocking
the dedicated migration tool is not a schema-change boundary. OAuth tokens
remain encrypted outside the repository investigation sandbox.

For read-only data access, Supabase's handling of the MCP `read_only` parameter
is the database mutation boundary: Responder cannot independently determine
whether arbitrary SQL is read-only. Treat full database SQL access as production
write access and grant it only to agents whose workflow needs it. Alert
investigations open it read-only.
Supabase recommends using its MCP server with development or test projects; if
you connect production, prefer logs-only or read-only access.

Automations reach Supabase through the run-scoped context broker at
`/api/automation-context-broker/v1/<connection>`. The broker refreshes the
OAuth session, lists tools itself, and forwards calls only to the same
allowlist, so a full-access connection can change data and schema from an
automation too, unless an alert started the run. Each project and access level is one server, and the run is
told which project and access level each server has. The OAuth tokens stay
outside the sandbox.

Supabase is context only. Runs start from another trigger, such as a watched
Slack channel or a schedule.

## ClickStack

ClickStack Cloud uses `https://mcp.clickhouse.cloud/clickstack` with OAuth and
the service ID from its generated MCP configuration.

For self-hosted ClickStack, enter a public HTTPS MCP URL and a Personal API
Access Key. Responder verifies the key against the team API and stores it in the
encrypted tenant credential envelope. Loopback HTTP is accepted only during
local development.

## Vercel

Create a Vercel Integration with:

- External installation URL initiated by Responder:
  `https://vercel.com/integrations/<VERCEL_INTEGRATION_SLUG>/new`
- Redirect URL: `<public>/api/integrations/vercel/callback`
- Read access for Integration Configuration, Deployments, Projects, Teams,
  and Domains. Deployments read covers runtime logs; Vercel has no separate
  logs scope. Deployment Checks read is optional.
- Read/Write access to Drains, which telemetry sources use. Leave the
  deprecated Log Drains scope at None.
- No other write access, and no environment-variable, protection-bypass,
  token, secret, credential, or API-key scopes
- Environment: `VERCEL_INTEGRATION_SLUG`, `VERCEL_CLIENT_ID`, and
  `VERCEL_CLIENT_SECRET`

Responder encrypts each installation token, synchronizes only the projects
visible to that installation, and keeps the token in the worker process. The
investigation sandbox receives two host-side tools: one searches a generated
catalog of safe Vercel GET operations, and one executes a selected operation.
The callback verifies the installation identity, team, and selected-project
set without narrowing the integration's configured read permissions.
Listings that can filter by project must name a shared project, project and
team listings return only the installation's projects and team, and listings
that span the team's projects without a project filter are not offered.
Regenerate the catalog from Vercel's published OpenAPI document after API
updates with `pnpm vercel:generate-api`.

Automations can use a Vercel connection as context. Connect it from Settings or
the automation editor. The run-scoped context broker at
`/api/automation-context-broker/v1/<connection>` serves the same two tools as
one MCP server per connection, so the installation token stays in the control
plane. A run reaches every project the installation shares with Responder.

Signal setup lists Vercel with the other telemetry sources. Connecting from
there (`/api/integrations/vercel/start?mode=drains`) creates the
installation's drains in the callback (see Telemetry sources), where the
workspace can receive telemetry and the installation has none yet, so the
error lines in your deployments' logs and traces become error issues that
start Signal. If Vercel refuses, for example on a Hobby team or before the
team accepts the Drains permission, the connection still completes and the
manage page offers **Create drains**, which shows Vercel's reason. The
callback logs `vercel_drains_after_connect` with the outcome. Signal
investigations read the installation through the same two tools.

### Firewall for Vercel

Where the deployment runs the extension that serves Firewall, a workspace can
block addresses in its Vercel projects' firewalls. Firewall reads requests from
the installation's log drain, so the team needs a Pro or Enterprise plan. The
integration has no firewall permission; a person pastes a Vercel access token
for the team instead, which the extension stores encrypted. Vercel has no token
for the firewall alone, and the setup page says so.

Superlog marks every record of a Vercel log drain with the ID of the ingest key
it arrived with, as the resource attribute `vercel.drain_key_id`. Firewall reads
only records with its own drain's key ID, so someone who only has another key
of the workspace, such as a public browser key, cannot get an address blocked
with made-up logs. Do not show key IDs to people outside the workspace.

Disconnecting Vercel asks the extension to remove its rule,
`superlog-blocked-addresses`, from each project, then deletes the drains. If
either fails, the connection stays. When the access token no longer works,
Superlog cannot remove the rule and the connection is still removed. The
customer then deletes the rule in each project's firewall settings.

## AWS

AWS is optional read-only context for investigations and automations. A
workspace owner enters the 12-digit AWS account ID, reviews the generated
CloudFormation stack, and verifies the connection after the stack reaches
`CREATE_COMPLETE`.

The stack creates a fixed `ResponderInvestigationRole` protected by the
deployment broker ARN and a unique external ID. It attaches AWS-managed
`AIOpsAssistantPolicy`, which applies account-wide and does not restrict
regions. An explicit deny prevents the role from retrieving Secrets Manager
values, SSM parameters, or decrypting KMS ciphertext. Responder obtains and
automatically refreshes temporary credentials through STS; it never asks for or
stores customer access keys.

Every session Responder opens on the role carries session policies: the same
`AIOpsAssistantPolicy` and an inline policy with the same secret-value denies.
AWS gives a session only what both the role and its session policies allow, so
a session stays read-only even when the role was later given more permissions.
The inline policy holds only denies, because session policies add up and an
allow in it would widen what the managed policy allows. Read permissions added
to the role beyond `AIOpsAssistantPolicy` are not used.

The managed AWS MCP client exposes tools explicitly annotated read-only, plus
AWS's sandboxed script runner and task polling tools. AWS marks the script
runner as able to write, because it can call any AWS API; the session policies
are the authorization boundary for its API calls. Automation runs and readers
of a workspace's provider context, which otherwise leave out tools that can
write, both get it. This integration currently supports the commercial AWS
partition (`arn:aws`) only.

### CloudWatch Logs subscriptions

Where the deployment sets `AWS_LOG_SUBSCRIPTION_PRINCIPAL_ARN`,
`AWS_LOG_DESTINATION_NAME`, `AWS_LOG_DESTINATION_REGIONS`, and
`AWS_CLOUDWATCH_LOGS_INGEST_TOKEN` (all four; without the token the API
offers and applies no new subscriptions but still removes existing ones), the
stack also creates
`ResponderLogSubscriptionRole`. Its trust requires the log subscription broker
and the same external ID. It allows `logs:PutAccountPolicy`,
`logs:PutSubscriptionFilter`, `logs:DeleteAccountPolicy`, and
`logs:DeleteSubscriptionFilter`, and denies the two subscription-filter
actions on `log-group` resources. CloudWatch Logs checks an account policy's
subscription-filter permission against the account, not a log group, so the
role manages account-level subscription policies only and cannot add or
remove a log group's own filters. CloudWatch Logs requires a type-specific
permission for every other account policy type, so the role cannot change data
protection, transformers, field indexes, or retention, and it reads no log
data.

Workspace owners and admins choose regions in the connection's "Telemetry from"
row, on its manage page or in settings (`GET` and
`PUT /api/integrations/aws/log-subscriptions/<id>`); adding or removing a
region saves at once. For
each region, the API assumes the role and creates one account-level
subscription policy named `superlog-<region>` that sends error lines to the
deployment's log destination in that region. Superlog owns the filter pattern
(`awsLogSubscriptionFilterPattern`); changing it re-applies every active
subscription. The API also keeps each destination's access policy limited to
the AWS accounts that subscribe there, retries failed subscriptions every ten
minutes (every minute for a region waiting for the stack update, and every
20 seconds while its page is open), and deletes the policies when regions or
the connection are removed.
Only the API assumes this role; agents, the worker, and Signal never receive
its credentials. An AWS account streams to one workspace. A stack created
before the role existed gets it with one stack update. While the role cannot
be assumed, its regions show "Waiting for the stack update" and the page offers
**Update in AWS**. That link opens CloudFormation's update page for the stack,
with the current template chosen (`awsStackUpdateConsoleUrl`; AWS does not
document this console route, which was checked on 2026-11-09). The API finds
the stack with the read-only role: in every commercial region, the stack whose
`ExternalId` parameter is the connection's and whose state allows an update,
which skips a failed earlier attempt left in `ROLLBACK_COMPLETE`. That search
has its own request (`GET .../log-subscriptions/<id>/stack-update`), so the
regions show at once; a found stack is remembered until the role works. When the API cannot find the stack, the link opens the
stacks list in the registration region instead, and the customer selects the
stack and replaces its template there. The shipped template leaves
`LogSubscriptionPrincipalArn` empty: a deployment that fills it in the template
it serves, as the hosted one does, spares customers from typing it, and other
operators enter the broker ARN during the update. The page also offers the
equivalent CLI command. Removing the AWS connection first deletes its
policies; if a deletion fails, the connection stays and the API retries.

AWS allows one account-level subscription policy per account and region. In a
region that already has one, for example from another log forwarder, creating
Superlog's fails and the page says so. Find out what sends logs through the
existing policy before changing it: choose another region, or remove that
policy only if nothing depends on it.

The destination's Firehose stream delivers to
`POST /api/ingest/aws/cloudwatch-logs` with the cell secret as its access key.
The API finds the workspace from each record's owner and the region from its
policy name, drops records without an active subscription, and forwards the
rest to the collector, where error lines become error issues.

### Firewall role

Where the deployment sets `AWS_FIREWALL_PRINCIPAL_ARN` and runs the extension
that serves Firewall, a workspace can let it read access logs and block
addresses in AWS WAF. This needs one more role in the customer's account,
`ResponderFirewallRole`. Its trust requires the Firewall broker and the same
external ID. It can list load balancers, CloudFront distributions, and web
ACLs, read S3 objects named like their access logs, manage IP sets named
`superlog-*`, and update web ACLs. AWS has no permission for a single rule of a
web ACL; Firewall changes only its own, `superlog-blocked-addresses`.

The role is in a second template, `aws-cloudformation-firewall.yaml`, which is
otherwise the same as the connection template. Setting up Firewall uses it for
a new connection, and offers an existing stack an update to it
(`GET /api/integrations/aws/firewall/<id>/stack-update`). Without a Firewall
setup, a connection gets the template without the role. Host the second
template in the same bucket and set its key as
`AWS_INTEGRATION_FIREWALL_TEMPLATE_KEY`.
`GET /api/integrations/aws/cloudformation-template?firewall=true` returns it for
review.

Disconnecting AWS removes the log subscriptions, then asks the extension to
remove its rule and IP sets. If either fails, the connection stays. When the
customer already deleted a role, Superlog cannot remove what that role made, and
the connection is still removed. The customer then deletes these in AWS: the
`superlog-<region>` account-level subscription policies in CloudWatch Logs, and
in AWS WAF the `superlog-blocked-addresses` rule in each web ACL, then the IP
sets `superlog-blocked-ipv4` and `superlog-blocked-ipv6`.

AWS context does not receive native EventBridge or SNS webhooks. CloudWatch
alarms can trigger an Agent when Amazon Q Developer in chat applications
forwards the alarm to a watched Slack channel; the selected AWS account remains
the read-only investigation context. AWS alarm investigations preload the
CloudWatch, messaging, and serverless investigation guides. Typed read-only
tools cover CloudWatch alarm configuration and history, metrics, Logs Insights,
SQS queue attributes, and Lambda configuration and event source mappings. The
managed sandboxed script runner remains available for other read-only AWS API
calls.

Automations can use an AWS connection as context. The worker gives each run
one server per AWS account, served by the run-scoped context broker at
`/api/automation-context-broker/v1/<connection>`. The broker assumes the same
customer role as investigations, signs each request to the managed AWS MCP
server, lists tools itself, and exposes and accepts calls only to the tools
investigations allow. The typed CloudWatch, SQS, and Lambda tools and the alarm
guides are investigation-only.

Production deployments should store the generic template in a private S3
bucket and configure `AWS_INTEGRATION_TEMPLATE_BUCKET` and
`AWS_INTEGRATION_TEMPLATE_KEY`, plus the bucket's region in
`AWS_INTEGRATION_TEMPLATE_REGION`. The control plane generates a short-lived
presigned S3 URL for CloudFormation Quick Create. Without those values, the UI
offers a pre-filled template as a file download for manual upload.

Signal setup can connect AWS with one click, without asking for the account ID.
One-click setup also needs the template bucket settings above, because Quick
Create opens a presigned S3 URL. Set `AWS_INTEGRATION_REGISTRATION_TOPIC_ARN` to an SNS topic named
`ResponderAwsRegistration` that any account may publish to and whose
`SignatureVersion` attribute is `2`, and subscribe
`<public>/api/integrations/aws/registrations` to it over HTTPS. Quick Create then
opens in the topic's region, and the stack's custom resource reports its account
through the topic. The endpoint checks the SNS signature, accepting only
version 2 (SHA-256) signatures, and answers
CloudFormation; the connection completes only after Responder assumes the new
role. Without the topic, one-click setup is unavailable and the account ID flow
still works.

Self-hosted deployments must also set `AWS_INTEGRATION_PRINCIPAL_ARN` to a
stable broker role that the runtime can assume. The broker must allow
`sts:AssumeRole` only on customer roles named `ResponderInvestigationRole`.

## Google Cloud

Google Cloud is optional read-only context for investigations. A workspace
owner selects **Connect** and signs in with Google. Responder lists the projects
that account can see, and the owner chooses one. The OAuth callback is:

```text
<public>/api/integrations/gcp/callback
```

The Google sign-in requests the Cloud Platform scope with online access only.
Responder uses that token to set up the project, then revokes it. It does not
store a refresh token. While setup runs, the token is kept encrypted in the
setup job.

Each project is a separate integration account. Setup first checks that the
signed-in account can enable services, create service accounts and identity
pools, and change project IAM. It then enables the IAM, Security Token Service,
Service Account Credentials, Cloud Asset Inventory, Logging, and Monitoring
APIs. It creates a fixed `responder-investigation` service account and a
customer-owned Workload Identity Federation pool/provider that trusts the
configured Responder AWS broker. The service-account binding is restricted to
one encrypted, randomly generated broker session name. It grants only MCP Tool
User, Cloud Asset Viewer, Logs Viewer, Monitoring Viewer, and Service Usage
Consumer. Setup runs as a background worker job, one bounded round at a time,
until Google finishes each step and Responder can use the new identity. The
connection dialog and the Google Cloud tile in Settings show its progress, so
closing the browser does not stop it. Setup gives up after 15 minutes.

During an investigation, Responder assumes the broker with that connection's
stable session name, exchanges the AWS identity for a short-lived Google token,
and impersonates the customer service account. It never asks for or stores a
service-account key. Google Cloud Asset Inventory, Logging, and Monitoring run
through Google's managed remote MCP servers. Responder exposes only tools that
the servers explicitly annotate read-only; the customer IAM roles remain the
authorization boundary.

Automations can use a Google Cloud connection as context. The worker gives
each run one server per Google service, served by the run-scoped context
broker at `/api/automation-context-broker/v1/<connection>/<service>` (`assets`,
`logging`, or `monitoring`). The broker gets federated Google credentials the
same way investigations do, lists tools itself, and exposes and accepts calls
only to tools that Google annotates read-only.

This integration requires `AWS_INTEGRATION_PRINCIPAL_ARN`, the same stable
broker role used by AWS context, plus a Google OAuth web client in
`GCP_OAUTH_CLIENT_ID` and `GCP_OAUTH_CLIENT_SECRET`. The client's Google Cloud
project must enable the Cloud Resource Manager, Service Usage, and IAM APIs,
because Google charges the quota for setup requests made with user tokens to
that project. Self-hosted deployments must run on AWS with
permission to assume that role. Native Google Cloud alert ingestion is a
separate integration boundary.

## Telemetry sources

Workspaces with the telemetry capability open **Add telemetry** from the
telemetry Overview page to send logs, traces and metrics. Signal workspaces
set up OpenTelemetry from Signal setup, and the AWS and Google Cloud sources
from the manage page of a connected AWS account or Google Cloud project. The
source routes (`/api/telemetry/sources`) accept either capability. Every
option needs a cell with a collector
(`TELEMETRY_COLLECTOR_URL`).

- **OpenTelemetry**: create an ingest key and paste the generated prompt into a
  coding agent. The prompt asks it to add the OpenTelemetry SDK, export all
  three signals over OTLP/HTTP to `<public>/api/ingest`, and connect the app's
  logger.
- **AWS**: choose a region and deploy the generated CloudFormation stack. It
  creates a CloudWatch metric stream in the OpenTelemetry 1.0 format and an
  account-level CloudWatch Logs subscription, each delivered by its own
  Firehose stream to `<cell>/api/ingest/aws/firehose/metrics` and `/logs`.
  Firehose sends a new ingest key as its access key. Records Firehose cannot
  deliver go to a bucket in the customer's account for seven days. One stack
  covers one region; an account allows one account-level subscription policy
  per region. Quick Create needs the template in the template bucket under
  `AWS_TELEMETRY_TEMPLATE_KEY`; without it the page offers the template for
  download and an AWS CLI command.
- **Google Cloud**: choose a connected project. The worker reads Cloud Logging
  every minute and a fixed set of Cloud Monitoring metrics every five minutes
  with the connection's keyless identity, which already has Logs Viewer and
  Monitoring Viewer. Reads stop one minute (logs) and five minutes (metrics)
  behind the present, so late entries outside that window are not read. A
  source that falls more than an hour behind skips ahead. Data Access audit
  logs are skipped.

  An operator can also read metrics from a project that granted the
  operator's own service account Monitoring Viewer instead of connecting. The
  worker signs in as the service account in
  `GCP_SHARED_READER_SERVICE_ACCOUNT` with its own AWS credentials, through
  the workload identity pool provider in `GCP_SHARED_READER_AUDIENCE`
  (`//iam.googleapis.com/projects/<pool project number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>`).
  The provider is an AWS provider for the deployment's AWS account, with this
  attribute mapping:

  ```text
  google.subject=assertion.arn
  attribute.aws_role=assertion.arn.extract('assumed-role/{role}/')
  ```

  Grant the service account's Workload Identity User role to the worker's role
  only, not to the API's:

  ```text
  principalSet://iam.googleapis.com/projects/<pool project number>/locations/global/workloadIdentityPools/<pool>/attribute.aws_role/<worker role name>
  ```

  There is no screen for these sources. Add one row per project to
  `telemetry_sources` with `provider` `gcp`, `external_id` set to the Google
  Cloud project ID, a `display_name`, `status` `pending`, and no
  `integration_account_id`:

  ```sql
  INSERT INTO telemetry_sources (organization_id, provider, external_id, display_name, status)
  VALUES ('<workspace id>', 'gcp', '<project id>', '<project id>', 'pending');
  ```

  The worker reads their metrics, not their logs. Without both variables these
  sources are not read. They give investigations no Google Cloud context.
- **Railway**: choose environments of a connected Railway account. A connection
  shows its environments in a "Telemetry from" row in Settings, on its Signal
  manage page, and under **Add telemetry** (`GET
  /api/telemetry/sources/railway/<connection>`; `POST
  /api/telemetry/sources/railway` with `integrationAccountId` and
  `environmentId`). Pull request environments are not offered. The worker
  reads each environment's runtime logs every minute through Railway's
  `environmentLogs` query with the connection's OAuth token. Read-only access
  is enough; an environment chosen on a redeploy connection is read with that
  connection's token, and the reader only reads. It refreshes the token under the connection's credential
  lease when it has less than five minutes left. Reads stop 20 seconds behind
  the present, start five minutes back for a new environment, and skip ahead
  when more than an hour behind. A window holds up to 10,000 logs a minute;
  beyond that its oldest logs are skipped and the worker logs
  `railway_telemetry_pulled` with `truncated`. Railway keeps each line as its
  own log and marks lines written to stderr as errors, so the worker joins
  the lines of one stack trace from the same replica into one log, records a
  Node error's type, message and stack as exception attributes, and gives a
  stderr line the level it names at its start (`INFO:`, `[WARN]`, or logfmt
  `level=`). Logs carry the Railway service name as `service.name` and the
  environment as `deployment.environment.name`. Removing the Railway
  connection removes its sources.
- **Render**: on its Signal setup manage page, choose services, or whole
  workspaces, among the first 50 workspaces a connected Render API key
  reaches (`GET /api/telemetry/sources/render/<connection>`; `POST
  /api/telemetry/sources/render` with `integrationAccountId` and
  `resourceId`, a service or workspace ID). A workspace source reads every
  running service in it, including services added later; a service with a
  source of its own belongs to that source. Every minute the worker lists each
  workspace's services and reads their logs through Render's logs API
  (`GET /v1/logs`, forward, 100 lines a page), one read per workspace and
  region, as Render requires, in batches of up to 50 services. Render allows
  30 log requests a minute per user, so one pass spends at most 24 pages per
  connection, split across its reads, and starts at a different read each
  minute when there are more reads than pages. A pass that runs out keeps the
  pages it read and the next continues there, and the worker logs
  `render_telemetry_pulled` with `behind`. The same key connected in several
  workspaces has a budget in each; Render's `rate limit exceeded` then slows
  the reads as below. When Render
  answers `rate limit exceeded` or `log retrieval is currently unavailable`,
  the pass keeps what it read, stops reading with that key, and tries again
  next minute without marking the source failed. Each service keeps its own
  cursor: a time and the IDs of up to 1,000 lines at that time, so a line is
  not sent twice. Delivery is at least once: when ingest refuses part of a
  read, the whole read is sent again. A service that gets a source of its own
  takes its workspace source's cursor, and the workspace source keeps that
  cursor moving for when the service's source is removed. A service with a
  source of its own under another Render connection is left to that source,
  but its cursor is not handed over between connections. Reads stop 20 seconds behind the present, start five minutes back for
  a new service, and skip ahead when more than an hour behind
  (`truncated`). Build logs are left out. Lines of one stack trace from the
  same instance join into one log, as for Railway, and request logs keep their
  method, path, and status as `http.request.method`, `url.path`, and
  `http.response.status_code`, so a request that failed with a server error
  becomes an error issue. Logs carry the Render service name as
  `service.name` and its region as `cloud.region`. A refused key marks every
  source of the connection failed until it is connected again. Postgres and
  Key Value logs are not read. Removing the Render connection removes its
  sources.
- **PostHog**: choose projects of a connected PostHog account on its Signal
  manage page (`GET /api/telemetry/sources/posthog/<connection>`; `POST
  /api/telemetry/sources/posthog` with `integrationAccountId` and
  `projectId`). The list holds the projects of the account's current
  organization and of its other organizations the token can read. Every
  minute the worker reads the project's `error` and `fatal` lines through
  PostHog's logs API (`POST /api/projects/<id>/logs/query/`) with the
  connection's OAuth token, which needs `logs:read`. Lines below error level
  stay in PostHog, where investigations read them with the PostHog tools. The
  token works only in the account's home region, so the source keeps the
  host (`us.posthog.com` or `eu.posthog.com`) that answered `/api/users/@me/`.
  The worker refreshes the token under the connection's credential lease when
  it has less than five minutes left. Reads stop one minute behind the
  present, start five minutes back for a new project, and skip ahead when
  more than an hour behind. A window holds up to 10,000 error lines; beyond
  that its oldest are skipped and the worker logs `posthog_telemetry_pulled`
  with `truncated`. Lines keep their attributes and resource; PostHog's
  base64 trace and span IDs become hex. A project without error lines still
  counts as receiving while it has any log line in the last ten minutes,
  checked every ten minutes. Removing the PostHog connection removes its sources.
- **Vercel**: choose a connected installation. Responder creates a trace drain
  that sends OTLP to `<cell>/api/ingest/v1/traces` and a log drain that sends
  NDJSON to `<cell>/api/ingest/vercel/logs`, both for the projects the
  installation shares. Drains need a Pro or Enterprise team, and the Vercel
  Integration needs read and write access to **Drains**. Existing
  installations must accept the new permission before drains can be created.

Removing a source revokes its ingest key. Responder also removes Vercel
drains; an AWS stack stays until the customer deletes it.

The OTLP routes, `<cell>/api/ingest/v1/{logs,traces,metrics}`, answer CORS
requests from any origin, so browser apps can send to them directly. An ingest
key only adds telemetry to its workspace. The management API and MCP server
offer `list_ingest_keys` and `create_ingest_key`; creating a key returns its
value once, with the OpenTelemetry SDK settings for it. A workspace billed per
GB (see Telemetry billed per GB in `architecture.md`) is answered `402` on
every ingest route until its trial has started, and the accepted bytes are
metered. The exception is Superlog's shared CloudWatch Logs stream
(`/api/ingest/aws/cloudwatch-logs`), which drops such a workspace's records,
since the batch also carries other workspaces' logs. The batch is still
answered `503` when delivery for another workspace in it is busy or fails in a
way worth retrying, so Firehose resends it then.

Apps that already use a Sentry SDK can send to
`<cell>/api/ingest/sentry/[<service>/]api/<project>/envelope/` through a
second DSN, `https://<hex of the ingest key>@<cell host>/api/ingest/sentry/1`.
The key is written in hex because the JavaScript SDK accepts only word
characters in a DSN's public key. The service name is the first of: a
`service.name` or `service` tag, a path segment before `/1`, a mobile app's
name, the name in a `name@version` release, or the SDK.
`create_ingest_key` returns the DSN. Error and message events become logs at
the event's level. An event with an exception carries it in `exception.*`
attributes; events at error level or above become error issues. Browser events
keep their files' debug IDs for symbolication.
Transactions and spans become spans, and Sentry logs become logs. Sessions,
replays, profiles, attachments, and client reports are dropped. In JavaScript,
`makeMultiplexedTransport` (from `@sentry/browser` or `@sentry/react` in
browsers, `@sentry/core` in Node) sends every envelope to both DSNs; the
matcher returns both, since the `init` DSN is used only when it returns none.
Python has no such option; a small `Transport` subclass that passes each
envelope to two `HttpTransport`s does the same.

The MCP server also guides an agent through setting up a workspace's
telemetry. `get_telemetry_setup_guide` returns the steps: explain Superlog,
send telemetry with OpenTelemetry in code, telemetry sources, or both, verify
it, then connect Slack and build dashboards and alerts. With a `stack` it
returns the packages and code for one stack. `check_telemetry_setup` reports
what each service sent over a short window and what its setup still needs
(a missing signal, logs without trace IDs, error logs without exception
details, unset resource attributes), with the ingest keys and when each last
sent data. `list_telemetry_sources`, `list_telemetry_source_choices`, and
`add_telemetry_source` read and add the sources above through the same code
as the setup pages; for AWS, `add_telemetry_source` returns the stack's
quick-create link and AWS CLI commands for the agent to run with the
person's credentials. The `setup` prompt (`/mcp__superlog__setup` in Claude
Code) starts the guided setup. These tools are in the Telemetry group, so a
Signal workspace sees them too.

Agents starting from `/setup.md` hook up OpenTelemetry using an ingest key
(such as `SUPERLOG_INGEST_KEY` from Freebuff instant setup, or one created
after connecting) and are directed to connect the Superlog MCP (`/api/mcp`)
for dashboards, alerts, cloud sources, verification, and querying telemetry,
instead of using the workspace-management REST API flow (see
`architecture.md`). The web agent sign-up (`/telemetry/start` without a
session) ends with a prompt that holds an ingest key and the MCP connection
command.

## Error issues

The worker groups a telemetry workspace's exceptions into error issues by
fingerprint. An exception is a span event named `exception`, a log at ERROR
severity or above, or a request log line that records a server error (see
below). The fingerprint is the exception type, without its module, and the top five
frames of the application's own code. When the stack has none of the
application's code, the message takes the frames' place, with URLs, paths,
IDs, generated codes, numbers and timestamps replaced. A frame is its function
and file: no line numbers, URL origins, query strings or bundle content
hashes; function names without `async`, `new` or their receiver; a recursive
frame once; and no frames from native code, eval, browser extensions, public
CDNs, `node_modules`, Node internals or Python packages. V8, Firefox, Safari
and Python stacks are read; other languages group by type and message. Chunk
load errors and React hydration errors each group into one issue whatever
their stack. A log without a stack groups by its service, severity and
normalized body. Fingerprints start with the algorithm version
(`v3:`). An occurrence whose fingerprint has no issue takes over the issue its
`v2:` or `v1:` fingerprint named, so the change of algorithm opens no known error again
as new.

A request that fails with a server error often leaves no exception: only a
request log line with the status among its fields. A log below ERROR is an
error issue too when it has a status from 500 to 599 in
`http.response.status_code`, `http.status_code`, `status_code`, `statusCode`,
`status` or `code`, and a route in `http.route`, `url.path`, `http.target`,
`route`, `endpoint`, `path` or `url`. Its fingerprint is its service, status,
route and error text, not its body: the route in lower case without origin,
query or the segments that identify a record, and the error text from
`error.message`, `error`, `message`, `msg`, `response` or `response.body`,
with IDs and numbers replaced. A field that holds a JSON body gives the text
of its `message`, `error`, `detail` or `title` key, in that order; any other
field gives its first line. A page of HTML and a field that is only `true`,
`false` or `null` are passed over. The issue's title is the status, that route and
the newest occurrence's error text as it was logged, such as
`HTTP 500 /orders/<id>: upstream timed out after 30000ms`.
ClickHouse's view over the logs must let these lines into
`otel_issue_candidates`; with a view that passes only ERROR and above, nothing
changes.

### Source maps

Browser errors group by their original source once a build uploads its
source maps. `@superlog/sourcemaps` writes a debug ID into each built
JavaScript file and its map and uploads the map with
`PUT /api/v1/source-maps/<debug ID>?file=<path>&release=<version>`, using a
workspace API key limited to `source_maps:write` (from `create_source_map_key`,
`POST /api/v1/source-map-keys`, or Settings → API keys) or a full-access key.
The setup guide and `/setup.md` tell agents to upload only with a source map
key. Maps are stored gzipped in `source_maps`, up to 64 MB each;
uploading the same ID again replaces the map. The browser SDK sends the debug
ID of each file in an error's stack as `app.debug_ids`.

Before grouping, the worker rewrites each frame whose file has a map to its
original file, line, and function. The function is the one around the
original position in the source the map embeds; without embedded source it is
the name the caller called. The browser's stack stays on the sample as
`exception.stacktrace.minified`. The React component stack that
`@superlog/react` attaches as `react.component_stack` is rewritten the same
way, with the original in `react.component_stack.minified`. Maps that have not
matched an error for 30 days are deleted every hour.

Production React throws many of its errors as a code and a link, such as
`Minified React error #418; visit https://react.dev/errors/418?args[]=HTML`.
Before grouping, a message with a code in React's table is replaced by
React's text for that code with the link's arguments filled in, so the issue's
title says what failed; other messages are left as they are. The original
stays on the sample as `exception.message.minified`. `pnpm
react:generate-error-codes <commit>` regenerates the table from React's
repository.

Every ten seconds the worker reads exceptions from ClickHouse's
`otel_issue_candidates` table in arrival order, 30 seconds behind the present,
and adds them to `error_issues` with daily counts. Its cursor is in
`error_issue_cursors`. An issue is open, resolved or silenced. A new
fingerprint opens an issue; an occurrence from after an issue was resolved
opens it again; a silenced issue only counts. A cell whose ClickHouse lacks the table skips
the pass.

The **Errors** page, under Detect, lists a telemetry workspace's issues by
status, most recently seen first, with occurrences over the last 14 days. It
filters by service and searches titles, top frames and exception types. An
issue's page shows its occurrences per day over 30 days, the newest
occurrence with its stack trace, attributes and trace, and the frames it is
grouped by, and resolves, silences or reopens it. The API is
`/api/error-issues`. The management API and MCP server offer
`list_error_issues`, `get_error_issue` and `update_error_issue`.

Agents coordinate work on an issue through the MCP server. `claim_error_issue`
marks the issue as taken, and `list_error_issues` with `claim: unclaimed`
leaves claimed issues out. A claimant is the member, the API key or MCP client
they called through, and an optional `agent` name, so several agents acting
for one member can hold separate claims. Claiming an issue someone else holds
fails with `error_issue_claimed` unless the caller passes `takeOver`.
`post_error_issue_update` adds a Markdown update and can link a pull request
with `pullRequestUrl`. `release_error_issue` ends the caller's own claim, and
resolving or silencing the issue ends any claim. Claims, updates and status
changes are kept in `error_issue_activities`, and the issue's page shows the
claimant, linked pull requests and activity. Members can release any claim
from the page.

Workspace owners and admins can open **Errors → Notifications** to enable
Slack notifications and choose one channel. Notifications are off by default.
When enabled, they always notify on new errors and resolved errors that happen again.
Repeated occurrences of an open or silenced issue do not notify. This does
not require an investigation automation.

**Only exceptions** posts only span exceptions and logs with a stack trace.
Plain error log lines stay on the Errors page.

The worker persists each destination with the error transition, retries failed
sends independently up to ten attempts with backoff, and recovers interrupted
deliveries. The worker needs `RESPONDER_APP_URL` (or `BETTER_AUTH_URL`) for issue links.
Delivery rechecks workspace access, notification settings, and issue status.
Unavailable channels, paused workspaces, and resolved or silenced issues receive
nothing. Saving settings cancels queued deliveries; a send already in progress
may finish. Existing errors are not backfilled when notifications are enabled.
Delivery failures are logged as `error_notification_delivery_failed`; terminal
delivery records are retained for 30 days. The settings API is
`/api/error-notifications` and requires a workspace owner or admin session.
The management API and MCP server offer `get_error_notifications` and
`update_error_notifications`, for workspace owners and admins.

Each sent notification records its Slack message. An issue's claims,
updates, linked pull requests and status changes are posted in the thread of
the latest notification sent to each destination, queued with the activity
in `error_notification_followups`. Posting one also edits the notification to
show the issue as it is now: resolved or silenced and by whom, or who has
claimed it, with the Resolve and Silence buttons only while the issue is
open. Pressing those buttons records the change as the Slack user's, so it
reaches the thread too. Agent text is posted literally, so it cannot mention
people or channels. Follow-ups use the same checks, retries and 30-day
retention as notifications; a notification sent before its message was
recorded, or deleted after 30 days, gets none.

An automation can start on error issues with the **Errors** trigger, offered
in workspaces with telemetry. It runs on new issues, regressions (a resolved
issue that occurs again), or both, and can be limited to some services or to
exceptions only. The
worker starts the runs after the pass that opened the issue is saved. A new
issue runs each automation once; a regression runs it once per time the
issue reopens. The run's trigger has the issue's title, service, counts,
fingerprint and frames, and its newest occurrence with the stack trace, trace
ID and attributes, and links to the issue page. An automation starts at most
ten runs per pass; issues past that are logged and skipped. Error runs report
to notification channels and keep an issue catalog, like alert runs. The
**Investigate new errors** template uses the trigger.

### Paused notifications

An operator can pause a workspace's telemetry notifications, for example while
it runs beside the system it replaces. The pause is a row in
`telemetry_notification_pauses`, which the hosted control room sets. Alerts
are still checked and error issues still grouped, but alerts post nothing to
Slack and start no automations, direct error notifications send no Slack
messages, and the Errors trigger starts no runs. An
activation that opens while paused is never announced, even if it is still
firing when the pause ends, and its page shows the notification as Paused. An
activation announced before the pause gets its recovery reply after the pause
ends, if it recovered within the last hour. Issues that opened while paused are
not new afterward; only a later regression starts a run.

## Webhook trigger

Any system that can send an HTTP request can start an automation with the
**Webhook** trigger. It needs no connection. Each automation has one webhook:

```text
<public>/api/webhooks/automations/<automation>
```

A `POST` with `Authorization: Bearer <token>` starts a run while the
automation is on and has a webhook trigger. The trigger card shows the URL
and token once the automation is created; the management API and MCP server
return them from `get_automation_webhook`. The token is derived per
automation from the credential key, like the Axiom and Better Stack webhook
secrets, so it does not change and cannot be rotated without creating a new
automation.

```sh
curl -X POST '<public>/api/webhooks/automations/<automation>' \
  -H 'Authorization: Bearer <token>' \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: deploy-4821' \
  -d '{"title":"Deploy 4821 failed","details":"..."}'
```

- The body, up to 1 MB, is the run's trigger payload. A JSON body is
  pretty-printed and its `title` field names the run; any other body is passed
  on as text. The worker keeps the first 100,000 characters.
- Requests with the same `Idempotency-Key` header start one run. The second
  answers `200` with the first run's ID. Without the header, each request
  starts a run and answers `202`.
- A wrong token answers `401`. An automation that is off or has no webhook
  trigger answers `404`. Each automation accepts 30 requests a minute per API
  task; more answer `429` with `Retry-After`.
- In a multi-cell deployment, the shared address forwards the request to the
  cell that holds the automation.
- Webhook runs report to the automation's notification channels.

## Custom MCP servers

Organizations can connect remote Streamable HTTP MCP servers with either a
bearer token or OAuth 2.0. The OAuth callback is:

```text
<public>/api/integrations/custom_mcp/callback
```

OAuth servers must support authorization-server discovery, PKCE, dynamic client
registration, and that redirect URL. Non-local servers must use HTTPS and
resolve only to public network addresses.

By default, agents can use every tool a server offers. In Settings, **Custom
MCP → Manage → Tools** limits a connection to selected tools. **Read-only
only** selects the tools the server marks with `readOnlyHint`. The list is
stored as `allowedTools` in the connection's metadata and survives
reconnecting. Investigations and automation runs list only the selected tools
and refuse calls to any other tool. Tools the server adds later stay off until
someone selects them.

## Local callbacks

Provider consoles generally require public HTTPS callbacks. Put a stable ngrok
origin in the gitignored `.env.tunnel.local` file of your main checkout:

```dotenv
RESPONDER_NGROK_URL=https://responder-dev.ngrok-free.dev
```

Start the complete stack. Startup waits for the dashboard to become healthy,
then automatically routes the shared tunnel to this worktree:

```bash
pnpm local:dev
pnpm tunnel:status
```

Use the tunnel origin for the provider URLs above. A tunnel claim is
machine-global and last-start-wins. Stopping the development command releases
its claim unless another worktree has claimed the tunnel in the meantime. The
manual claim and release commands remain available when changing the selected
worktree without restarting it:

```bash
pnpm tunnel:claim
pnpm tunnel:release
```

The connection tool also supplies an inline connection card. It opens a signed handoff to provider consent, checks `list_integrations`, and requests a continuation only after the provider appears connected. Hosts that support conversation return addresses pass one to the handoff; successful consent then returns to that conversation. Other hosts show a focused completion page. Automatic continuation requires an active card and host support; plain MCP clients can check `list_integrations` on the next turn. Return addresses are restricted to supported chat origins and bound to the requesting user, workspace, and expiring connection ticket.

Slack alert notifications include an evaluation graph uploaded as a private Slack image.
Existing Slack connections must be reauthorized to grant `files:write`. If chart
rendering or upload fails, the text alert is still delivered.
