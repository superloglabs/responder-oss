# Product analytics

Responder captures browser activity and a small, explicit server-side PostHog
event taxonomy when PostHog is explicitly configured. The browser SDK loads
once the visitor allows analytics (see [Cookie consent](#cookie-consent)). It
captures initial and client-side navigation `$pageview` events without URL
query strings or fragments, plus session recordings. All form input values are
masked in recordings.
Every browser and server event includes `project: "responder"` so Responder
activity can be separated from other products sharing the PostHog project.

| Event | Captured when | Notable properties |
| --- | --- | --- |
| `user signed up` | Email or social signup succeeds | `signup_method` |
| `organization created` | A workspace is created | `organization_id`, `organization_name`, `organization_slug` |
| `integration connected` | An OAuth callback finishes and resources are synced | `provider`, `integration_account_id`, `resource_count` |
| `agent created` | A new agent and its initial configuration are persisted | `agent_id`, `trigger_kind`, `model`, `enabled`, `pr_mode` |
| `automation created` | A new automation and its first version are persisted | `automation_id`, `trigger_kinds`, `model`, `shared_template_slug`, `source` (`slack_thread` from Slack, `automation_run` from an automation run, `api` from the management API, `mcp` from the MCP server) |
| `api key created` | A member creates a management API key | `api_key_id` |
| `automation template shared` | A member shares an automation as a public template, or updates the shared snapshot | `automation_id`, `template_slug`, `updated` |
| `prompt copied` | A user clicks **Copy prompt** in Slack | `issue_id`, `issue_found`, `team_id`, `channel_id`, `surface` |
| `investigation created` | A new investigation or replay is persisted and accepted for processing | `investigation_id`, `agent_id`, `provider`, `is_replay`, `source_investigation_id` |
| `investigation feedback submitted` | A Slack user rates a completed investigation response | `investigation_id`, `agent_id`, `feedback`, `organization_id`, `organization_name`, `slack_user_id`, `user_name`, `team_id`, `channel_id`, `surface` |
| `investigation rerun` | A finished investigation is accepted for another run with the active Agent configuration | `investigation_id`, `agent_id`, `agent_config_version_id`, `provider` |
| `tag mode used` | A new `@Responder` mention in Slack or Linear, or a direct message in Slack, is accepted as a Tag mode turn; `surface` is `slack` or `linear` | `investigation_id`, `agent_id`, `slack_user_id`, `user_name`, `team_id`, `channel_id`, `thread_timestamp`, `surface`, `organization_name` |

Each new account also gets one row in `user_signup_sources`, written in the
same `user.create` hook: `entry` (`web`, `mcp` for an MCP client's sign-in
page, `invitation`, or `unknown`), the sign-up page's path, and its
`utm_source`, `utm_medium`, and `utm_campaign` when they are short labels. The
page is the OAuth return address for a social sign-up and the same-origin
Referer for an email sign-up. The row holds no click ids or other identifiers,
so operators can tell ad, website, MCP, and invitation sign-ups apart without
marketing consent. Recording it never fails a sign-up.

Events associated with a workspace include `organization_id` and the PostHog
`organization` group. Authenticated events use the Better Auth user ID as their
distinct ID. Machine-triggered investigations and Slack actions do not create
PostHog person profiles.
Slack feedback includes the user name supplied in the interaction payload when
Slack provides one.

Configure these variables in the control-plane project:

```dotenv
POSTHOG_PROJECT_TOKEN=
POSTHOG_HOST=https://eu.i.posthog.com
VITE_POSTHOG_PROJECT_TOKEN=
VITE_POSTHOG_HOST=https://eu.i.posthog.com
```

Configure `POSTHOG_PROJECT_TOKEN` and `POSTHOG_HOST` in the agent project as
well. Analytics is disabled in each process when its project token is empty.
Responder defaults to the PostHog EU Cloud ingestion host when `POSTHOG_HOST`
or `VITE_POSTHOG_HOST` is not set. The browser identifies signed-in
users with their Better Auth user ID and attaches their active workspace as the
PostHog `organization` group. Signing out resets the browser identity. Session
Replay must also be enabled in the PostHog project; once enabled, the browser
requests recording for every session while masking all input values.

## X Ads conversion tracking

Signups are reported to X Ads through two channels that deduplicate against
each other with the Better Auth user ID as the `conversion_id` key:

- **Browser pixel** (`uwt.js`), which works without any Ads API approval. The
  web app loads the tag once the visitor allows marketing and fires the signup
  event after email signup succeeds, or on the first-time social login landing
  marked by the `signed_up=1` callback parameter. Content blockers can suppress
  it.
- **Server-side [Conversion API](https://docs.x.com/x-ads-api/measurement/web-conversions)**,
  called from the `user.create` hook alongside the `user signed up` PostHog
  event. It is out of reach of content blockers but requires Ads API
  ("Conversion Only" tier) approval for the developer app that issued the
  OAuth credentials. X matches the conversion through the SHA-256 hash of the
  account email plus the `twclid` click id when the visitor arrived through an
  ad; once the visitor allows marketing, the web app stores `twclid` from the
  landing URL in the first-party `responder_twclid` cookie for 30 days, and the
  signup request carries it to the server. The server reports the conversion
  only when the signup request's consent allows marketing. Delivery failures
  are logged and never fail the signup.

Configure these variables in the control-plane project for the server-side
path. The OAuth 1.0a credentials come from a developer app attached to the X
Ads account, and the event id is the full identifier from X Events Manager.
An optional second tracker can authenticate with its Pixel Token. Each
Conversion API path is disabled when its required values are unset.

```dotenv
X_ADS_CONSUMER_KEY=
X_ADS_CONSUMER_SECRET=
X_ADS_ACCESS_TOKEN=
X_ADS_ACCESS_TOKEN_SECRET=
X_ADS_SIGNUP_EVENT_ID=tw-pixel1-event1
X_ADS_PIXEL_TOKEN=
X_ADS_PIXEL_TOKEN_SIGNUP_EVENT_ID=tw-pixel2-event2
VITE_X_ADS_SIGNUP_EVENT_ID=tw-pixel1-event1
VITE_X_ADS_SIGNUP_EVENT_IDS=tw-pixel2-event2
```

The browser pixel is disabled unless at least one public event id is set during
the web build. `VITE_X_ADS_SIGNUP_EVENT_IDS` accepts a comma-separated list and
is combined with the backward-compatible singular value.

## Reddit Pixel

Set `VITE_REDDIT_PIXEL_ID` during the web build to enable Reddit measurement.
The pixel loads once the visitor allows marketing, reports a page visit, and
sends deduplicated `SignUp` events after successful email and first-time social
signups. The pixel is disabled when the variable is empty, and content blockers
can suppress browser events.

## Freebuff Ads conversion tracking

Signups are reported to Freebuff Ads from the `user.create` hook as
`signup_completed` events. When marketing is allowed, the event ID is
`signup_completed:<user id>`.
Freebuff ad clicks land with a signed `bfcid` query parameter. Once the visitor
allows marketing, the web app stores it unchanged in the first-party
`responder_bfcid` cookie for 30 days, and the signup request carries it to the
server. When no click id is stored, the server sends the SHA-256 hash of the
trimmed, lowercased account email so Freebuff can match recent clicks and ad
views. When the signup request's consent does not allow marketing, the server
still reports the signup, marked `consent.adUserData: "denied"`, with a random
event ID and no click id or email. Freebuff counts it without attributing it.

The report runs after the signup response without delaying it. It retries
network errors, 429, and 5xx responses up to three times with the same event ID
and timestamp, and logs other rejections. A Freebuff replay of a known event ID
counts as success.

```dotenv
FREEBUFF_ADS_API_KEY=
```

Reporting is disabled when the key is empty. A test-mode key records only
Freebuff test clicks, so use it outside production.

## Cookie consent

The web app records cookie consent with [c15t](https://c15t.com). The control
plane serves the c15t backend at `/api/c15t` and stores consent records in the
`c15t_*` Postgres tables, with truncated IP addresses. The backend picks the
visitor's policy from CDN location headers (`CloudFront-Viewer-Country` and
`CloudFront-Viewer-Country-Region`):

| Region | Model | Banner |
| --- | --- | --- |
| EEA, United Kingdom, Switzerland, unknown location | Opt-in | Yes |
| Quebec | Opt-in | Yes |
| California | Opt-out, honors Global Privacy Control | No |
| Everywhere else | Allowed by default | No |

PostHog runs in the `measurement` category. The Reddit and X pixels, the
Reddit, X, and Freebuff click-id cookies, and the server-side conversion
reports run in the `marketing` category. The exception is Freebuff's report
without identity, described above. Error monitoring with Sentry is not gated. Revoking a
category reloads the page so scripts that already ran stop. Visitors can
reopen their choices from **Cookie settings** in the site footer.

Regenerate `packages/core/src/db/consent-schema.ts` with
`pnpm consent:generate` after upgrading `@c15t/backend`, then run
`pnpm db:generate` for any schema change.
