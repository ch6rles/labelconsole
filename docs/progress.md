# Label Console — build progress

> **Current position:** All seven phases are done. What's left are decisions only the owner can make (see **Open decisions**), plus the follow-ups listed under **Next steps**.

## Phase status

| Phase | Scope | Status |
|---|---|---|
| 1 | Foundation: pnpm monorepo, core platform (tenancy + RLS, auth/sessions, permissions, vault, audit, outbox events, BullMQ queues, worker service, SSE realtime, storage), design system, console shell | Done |
| 2 | Catalogue + in-house metadata lookup (`POST /v1/metadata/resolve`, distributor inference, bulk import, demos + public intake) | Done |
| 3 | People, Drive, Documents (contracts with AI term review, statements, royalties, key dates) | Done |
| 4 | Streams (YouTube Data API adapter, Spotify play counts via SpotScraper, statement-import adapter, licensed-provider interface, snapshots, rollups, alerts) | Done |
| 5 | Network (contacts, interactions, playlists) + Marketing (campaigns, pipeline boards, outreach, sketchboards) | Done |
| 6 | Agent system (orchestrator, checkpointed runtime, tools, memory, triggers, approvals, budgets, delegation, kill switch, 8 agent types) + Inbox approvals page | Done |
| 7 | Hardening: load tests, backups and restore drill, observability, billing (plan limits), onboarding, dev seed, Docker, docs | Done |

## Phase 1 acceptance

- **Two test labels cannot see each other's data:** `packages/core/src/rls.int.test.ts` runs as the restricted app role and checks that rows of one label are invisible to the other, and that writes into another label are rejected by RLS.
- **A background job runs on the worker with the browser closed:** `packages/core/src/worker.int.test.ts` runs a queued job on a real worker scoped to its label, delivers committed outbox events to listeners, and never delivers events from a rolled-back transaction.
- **The shell matches the design file:** tokens, sidebar, top bar, label switcher, command palette, notifications and agent indicator were built from `Label Console.dc.html` and compared at desktop and mobile widths.
- Also covered: sessions and invitations (`auth.int.test.ts`), the vault (`vault.int.test.ts`), permissions (`permissions.test.ts`).

## Phase 2 acceptance

- **Pasting a DSP link or ISRC creates a release and track with ISRC, UPC and a distributor guess with evidence:**
  - `modules/catalogue/metadata/metadata.test.ts` covers link, ISRC, UPC and "Artist - Title" parsing, embedded ID3 tags, merging by source priority with conflicts, distributor inference (label text, learned UPC prefixes, a licensed field), and resolving an ISRC through Deezer, MusicBrainz and iTunes.
  - `modules/catalogue/catalogue.int.test.ts` covers confirming a resolved lookup into releases, tracks, artists and platform identities; release readiness; and the bulk-import CSV parser.

## Phase 3 acceptance

- Upload a contract and Claude reads its terms in the worker (`documents.extract`). Nothing is applied until a person reviews and confirms the terms on the document page; confirming creates the key dates (options, notices, expiry) and links the artists named as parties.
- Statements (distributor CSV, or PDF read by Claude) are parsed into `statement_lines`, matched to tracks by ISRC and UPC, and summarised with anomaly checks against the previous statement.
- Finance → Royalties shows 12 months of booked revenue, the split by source, and top releases for the latest booked period, with artist and label shares taken from confirmed contract terms. Revenue without confirmed terms is shown as "not yet split", never guessed. CSV export is included.
- Confidential documents and statements are hidden from roles without `documents:read_confidential` / `documents:read_financial`, and every view of a confidential document is logged. Covered by `modules/documents/documents.int.test.ts`.
- Tests: 50 passing (unit and integration).

## Phase 4 acceptance

- **Track registry:** every catalogue track is registered via listeners on `catalogue.track.created` and `catalogue.track.imported`; the scheduler also backfills tracks created before Streams was switched on.
- **YouTube resolver:** one `search.list` (100 units) per track. The Topic art track is preferred, then the official video; matches are scored on channel, title, length and version. Confidence of 0.85 or more is confirmed automatically, 0.5–0.85 goes to the Matching review queue, and staff can paste a link.
- **Polling:** `streams.schedule` runs every 15 minutes with nobody signed in and fans out `streams.poll-org`. Polling uses `videos.list` only, batched 50 IDs per call (1 unit), with a per-API-key quota token bucket in Redis. Active tracks (recent releases, live campaigns via the `stream-tier` enrich hook) poll every 6 hours; back catalogue polls daily.
- **Snapshot store:** append-only `stream_snapshots`, partitioned by month and maintained daily. `stream_daily` rollups record the source of every row; a video's growth counts only from its second reading, so a newly added video never shows as a spike.
- **Statement-import adapter:** listens for `documents.statement.parsed` and recomputes exact period counts from current statements, so a re-import replaces rather than adds.
- **Licensed-provider adapter:** interface and registry only, and skipped until a vendor is chosen.
- **API:** `/v1/streams/tracks/:id`, `/v1/streams/artists/:id` and `/v1/streams/movers`, plus the registry, matching, alerts and rules endpoints. The `streams.snapshot.recorded` domain event is emitted, and a signed batch webhook (public https only) is sent if the label configures one.
- **Alerts:** spike and drop rules check the last complete day against the trailing average; milestone rules fire once. Alerts emit `streams.alert`, which Inbox notifies on.
- **UI:** overview, tracks, track detail, matching and alerts pages, plus track and artist panels, the dashboard "STREAMS · 28D" stat and People's Streams 28d column.
- **Agent tools:** `streams_get_history` and `streams_top_movers` return derived numbers only.
- **Tests:** 66 passing. They cover polling, rollups, alerts, the resolver, statement import, the missing-key path, the scheduler fan-out and tenant isolation.

## Phase 5 acceptance

- **Network:** a contacts CRM for creators, editors, curators and press.
  - Handles are normalised and deduplicated by email or handle.
  - Contacts carry audience, genres, rate and a relationship stage, which logged interactions move along. Do-not-contact blocks outreach.
  - Account checks record verified or gone; gone accounts stay visible for audit.
  - Playlists are recorded with their curators.
- **Marketing:**
  - Campaigns are tied to a release, with budget, dates, status and KPIs. KPIs are measured from the tracker (streams), bookings (views and posts) and accepted pitches (adds), or entered by hand.
  - Each campaign shows its stream delta: plays during the campaign versus the same number of days before it started.
  - Pipeline boards (creator, editor, playlist, custom) use Kanban with drag between stages. Creator cards are the booking ledger: offer, payment, posts ordered and delivered, proof links and measured views. Recording money needs `marketing:spend`.
  - Paid spend can't be deleted.
  - The outreach tracker drafts pitches and sends them through the worker over SMTP, at most once (approved → sending → sent). Each send is logged in the contact's history.
  - Sketchboards are a canvas with notes, references and milestones, with autosave and version conflict detection.
  - The Marketing overview matches the design ("what needs doing, most money first"), computed from the ledger. A full bookings CSV is available.
  - Live campaigns mark their tracks active for 6-hourly stream polling through the `stream-tier` enrich hook.
  - Agent tools: `network_*` (3) and `marketing_*` (6). Sending outreach always needs approval.
- **Bug fixed across modules:** Zod's `.partial()` keeps defaults, so PATCH requests silently reset fields such as release status or artist payout method. Every patch schema now uses `patchOf()` from `@labelconsole/core/zod`, with regression tests.
- **Tests:** 74 passing.

## Phase 6 acceptance

- **Agent types:** 8 types (Label Manager, Playlist & Editor Outreach, Creator Outreach, Trend & Social Monitor, A&R Scout, Stream Watch, Release Ops, Contract & Statement Watch). Each sets the tools, role, approval policy, budget, step limit, default triggers and what the final answer must cover. Agents are created from a type and then edited in the builder.
- **Permissions:** an agent acts as a role, capped by its owner's permissions and, for delegated work, its parent run's. Permissions are frozen when the run starts, so later role changes don't widen a run in flight.
- **Runtime (`agents.run` on the `agents` queue):**
  - A run claims a lease under a per-org advisory lock, which enforces the concurrency limit. It heartbeats and checkpoints after every step.
  - A crashed worker's run is picked up by the next attempt, or by the tick's stalled-run recovery. It resumes from the checkpoint.
  - The system prompt and tool list are frozen per run.
  - Tool calls carry idempotency keys, so a side effect never repeats after a crash. A non-idempotent call that was in flight is reported back to the agent as "may already have run".
  - Calls are rate-limited and time out, and transient errors are retried.
  - Context is compacted when it grows large. Claude's web search is offered only when the agent allows web research.
- **Approvals:** risk policy (`read`/`write`/`external`/`destructive`/`spend` → do / ask / deny), per-tool overrides, and tools that always ask (sending outreach, roster status). Staff approve, edit then approve (the edit is validated against the tool's schema), or reject with a reason the agent reads. Approvals expire, and the run resumes either way. The queue is on Inbox → Approvals and on the run page, with a live count in the top bar.
- **Budgets:** per run (summed across the delegation tree), per agent per day, and a label-wide monthly cap (Settings → Workspace). Checked before each model call, so a run stops before overspending (`budget_exceeded`).
- **Delegation:** `agents_delegate_task` starts a child run and parks the parent in `waiting_child` until the child finishes. The child can only do what both agents may do. The plan tree is shown on the run page.
- **Memory:** facts, outcomes and preferences per agent or shared by all agents. Duplicates bump importance. Staff can add, correct and delete memories on Agents → Memory.
  - **Hybrid recall:** relevance × 6 + full-text rank × 4 + importance + recency. Relevance is cosine similarity above a 0.2 noise floor, scaled by 0.5. Calibrated on real Voyage scores: unrelated texts land around 0.15–0.3 and related ones 0.4–0.75. So a clearly relevant memory outranks an unrelated one of any importance.
  - **Embeddings:** Voyage AI (`voyage-4`, 1024 dimensions), using the label's own key from Settings → Integrations or the platform `VOYAGE_API_KEY`. New and corrected memories are embedded by a background job (`agents.embed-memories`) shortly after commit, with a 15-minute sweep as backstop.
  - **Model changes:** each vector records the model that made it (migration `0002`). After a model change everything is re-embedded, and vectors from another model are never compared.
  - **Fallback:** without a key, or when Voyage fails, recall falls back to full-text search.
  - **Status:** the Memory page shows whether semantic recall is on and how much is embedded.
- **Triggers:**
  - Cron schedules with timezone, fired by `agents.tick` every minute. The tick also recovers stalled runs and expires approvals.
  - Domain events, through a `*` listener that ignores agent and inbox events and an agent's own actions.
  - Signed inbound webhooks at `/api/webhooks/agents/[token]`. The token is stored hashed and shown once, and requests are rate-limited and capped at 64KB.
- **Control:** pause, resume and stop per run (stop cascades to child runs and aborts in-flight work via Redis control messages), plus a label-wide kill switch.
- **UI:**
  - Agents list with the kill switch, and a "no API key" banner when no model key is configured.
  - New-agent type gallery.
  - Agent page with triggers, recent runs and the builder (model, effort, role, approvals, tools, budgets, limits).
  - Runs list with cost per day, and a live run view (steps, reasoning summaries, tool inputs and results, approvals, plan tree, controls).
  - Memory and Usage pages (month vs cap, projection, per-agent cost).
  - Inbox → Approvals, with a placeholder when Agents isn't on the plan. The page router now matches only enabled modules, and fallback pages lose ties.
- **Without a model key:** runs fail at their first step with "No Anthropic API key is configured…". Nothing is simulated.
- **Tests:** 88 passing. Prompt tests check that webhook payloads are fenced as untrusted data. `modules/agents/agents.int.test.ts` uses a stub provider (test-only, via `setLlmProviderFactory`) to cover:
  - the loop, memory and the frozen prompt
  - approve, edit and reject
  - crash recovery with the lease and idempotency
  - budgets, the step limit, the kill switch, and pause/resume
  - delegation
  - cron and event triggers
  - the owner permission cap

## Phase 7 acceptance

- **Load test with many concurrent agents** (`pnpm test:load`):
  - Many labels' agents run through the real worker, queues, runtime and tools; only the model is a stub, with 60–180 ms latency.
  - 400 runs across 40 labels finished in about 16 s on one worker process (32 agent slots).
  - No label exceeded its concurrency limit, no model call or tool side effect repeated, and API reads stayed under 45 ms p95.
  - Finding fixed: runs that hit a label's limit backed off a fixed 10 s; the backoff is now 1.5–4 s with jitter, which took the worst queue wait from 11.6 s to 2.7 s.
- **Backups and restore drill** (`pnpm db:backup`, `pnpm db:restore-drill`):
  - The dump is taken from an exported snapshot, with a manifest of row counts from that same snapshot.
  - The drill restores into a scratch database and checks the checksum, row counts table by table, migrations, row-level security for the app role, and that every vault key and credential decrypts.
  - Verified passing, and verified failing (exit 1) with the wrong master key.
- **Observability:**
  - `/api/metrics` (Prometheus, token-protected, aggregates only): queues, worker heartbeats, outbox lag, job throughput, failures and durations, agents, streams and documents.
  - `/api/health?deep=1` adds worker liveness and outbox lag.
  - A Grafana dashboard and Prometheus alert rules are in `infra/`.
- **Billing:**
  - Plan tiers gate modules.
  - Per-plan limits on seats (invitations count), tracked tracks and file storage are checked when something is added, under an advisory lock so concurrent adds can't both take the last slot.
  - Over the tracking limit, new tracks wait and are added automatically once there is room.
  - Settings → Plan & usage shows each limit. No payment provider: the owner is the only user for now.
- **Onboarding:**
  - New labels get a getting-started checklist on the dashboard. Each module contributes its own step: label details, team, artists, a release, a contract or statement, YouTube, an agent.
  - The checklist can be hidden, and brought back from Settings.
- **Dev seed:** `LC_DEV_SEED=1 pnpm db:seed` creates a sample label through the real services. It refuses without the flag and always refuses in production. It invents no stream readings.
- **Docker:**
  - The `Dockerfile` builds web (Next standalone) and worker images: the worker bundle plus only its runtime packages, 431 MB.
  - `docker-compose.yml` runs the full stack. Verified: a fresh stack comes up healthy, sign-up and catalogue writes work, and the containerized worker processes their events.
- **Docs:** `docs/label-console-plan.md` (the spec), `docs/architecture-findings.md`, `docs/operations.md`, `README.md`.
- **Security fixes from the new module tests:**
  - **Role escalation:** anyone with `settings:members` could promote people (including themselves) to admin, or demote and remove people with more access. Roles can now only be handed out, changed or removed within the actor's own access, the same rule custom roles already followed.
  - **Activity feed leaks:** the feed showed Settings entries (invites, role changes, credentials) to anyone with `settings:read`, and the titles of confidential contracts and statements to anyone with `documents:read`. Audit entries can now carry a read permission (new `read_permission` column, migration `0001`); Documents sets it, and Settings entries need `settings:audit`.
  - **Uploads could crash the process:** a file rejected mid-stream (content not matching its type, or too large) raised an uncaught exception, which takes a Node process down. It's now a 422.
- **Bugs found and fixed while hardening:**
  - **Leaking queue connections:** BullMQ queues kept their Redis connections open, so scripts never exited and worker shutdown waited for its force-exit timer.
  - **Worker failed outside the monorepo:** the bundle imported packages the worker never declared, and pulled React and Next in through the UI index.
  - **Stale event triggers:** events that happened before an agent's trigger existed could start it, because outbox delivery is asynchronous.
  - **Doomed runs:** runs were queued with no model key configured and could only fail.
  - **Permission typo:** a page checked a permission no module declares. A test now scans for undeclared permission keys.
  - **Broken links:** some links pointed at `/settings/workspace`.
- **Anthropic workspace keys:** personal keys that span several workspaces need a workspace to bill. Set `ANTHROPIC_WORKSPACE_ID` (platform), or the Workspace ID field on the label's Anthropic integration, and every request carries the `anthropic-workspace-id` header.
- **Tests:** 125 passing, including semantic memory (embedding, re-embedding, fallback, stale-write protection) and the Voyage client contract. Also the load test and the restore drill.

## SpotScraper (Spotify data)

The owner chose [SpotScraper](https://spotscraper.readme.io) for Spotify data. Built from its API reference and checked against live responses (where they differ from the reference, the client accepts both). The client is `packages/core/src/spotscraper.ts`: an `x-api-key` header, a shared Redis rate limit, and normalised types. Raw responses never leave that file. Podcast, audiobook and user endpoints exist but aren't wrapped; a label has no use for them.

- **Key:** the label's own (Settings → Integrations → SpotScraper), else the platform `SPOTSCRAPER_API_KEY`. SpotScraper bills per request ($0.0005 at the time of writing). Every request is counted in the label's `spotscraper_requests` usage counter.
- **Spotify play counts (Streams):** a new polled source, `spotscraper`, with platform `spotify`.
  - **Matching:** each track is matched by ISRC search, preferring the release by the track's own artist, then the most popular. An exact ISRC match needs no review. A Spotify ID the catalogue already knows is reused without a request. Unmatched ISRCs are searched again weekly.
  - **Polling:** one request per track per poll, at the usual cadence (every 6 hours for active tracks, daily for catalogue).
  - **One ID per track:** a track is polled through exactly one Spotify ID (identity variant `primary`). Re-releases share the ISRC and Spotify's merged count, so polling several would double count.
  - **Staff links:** staff can paste the right Spotify link. The rollup for single-ID sources reads one ID at a time, so switching IDs continues the series without doubling the total or showing a fake spike.
  - **No YouTube needed:** tracks with only a Spotify ID are tracked.
- **First readings:** the first day of any series has a running total but no plays figure. The track page, charts and agents show it as such rather than as 0. Movers flag `newlyTracked` so a track's first readings aren't presented as a gain.
- **Artist audience (People and Streams):** a daily job reads monthly listeners, followers, world rank, top cities and "discovered on" playlists for every artist with a Spotify artist ID. It costs two requests per artist, and results are stored in `artist_spotify_stats` (migration `0003`). Artist pages show a Spotify audience panel with 28-day changes.
- **Credits (Catalogue):** "From Spotify" on a track, or "Credits from Spotify" on the tracks list (for every track without credits).
  - Credits are added without duplicates.
  - Roster artists are linked by name or alias.
  - The "No credits" delivery blocker clears.
- **Metadata lookup:** SpotScraper is a lookup source, ranked just below the Spotify Web API.
  - By ISRC: the track, then its album for UPC, label, release date, ℗ line and tracklist.
  - By Spotify link: works without Spotify Web API credentials.
- **Playlists (Network):** follower counts for Spotify playlists are refreshed weekly, when a playlist is added, or on demand. Adding a playlist by link fills in its ID.
- **Agents:** they only ever see derived numbers.
  - `streams_get_history` reports the `spotscraper` source.
  - `streams_artist_audience` (by artist or track) gives audience numbers and discovered-on playlists. Listener account names are dropped.
  - `streams_spotify_artist_lookup` checks any artist's audience by profile link; A&R Scout uses it for demos.
- **Verified live** against the real API: ISRC match, play count, 7 credits, artist audience, playlist followers, and a real agent run answering from the stored numbers.
- **Tests:** 144 passing. They cover client parsing against recorded live responses, matching, single-ID rollups, the missing-key path, audience, credits, playlists and the metadata source.

## Single-label installation (River Of Styxx)

The owner runs this installation for one label only, so there is no public sign-up.

- **First run:** on a fresh install, the first visit goes to `/setup`, which creates the label (`LABEL_NAME`, default "River Of Styxx") and its owner account. Setup then closes for good.
  - A transaction-level lock makes two simultaneous attempts safe: the second is refused.
  - `/setup` redirects to sign-in, and `POST /api/auth/setup` answers 409.
- **Team access:** others join by invitation (Admin → Users). "New label" is gone from the label menu, and the menu only opens for someone in more than one label.
- **Removed:** the sign-up page and the sign-up and create-label endpoints. Unknown `/api` paths now return a JSON 404 instead of falling through to the console's sign-in redirect.
- **Owner command:** `pnpm owner --email …` (Docker: `node dist/owner.js`) makes sure the label exists and that this person owns it, with a password typed without echo.
  - It doubles as password recovery, since there is no reset email.
  - A new password signs out the user's older sessions.
- **Docker:** compose now passes `LABEL_NAME` and the Voyage, SpotScraper and Anthropic workspace settings through to the containers.
- **Verified** in a browser on an empty database: setup to the River Of Styxx dashboard, setup closed for a second visitor, removed endpoints returning 404, and both owner command paths (`tsx` and the bundled worker).
- **Tests:** 146 passing (setup race and closure, owner add and password reset).

## Railway deployment

Netlify can't host Label Console: it needs an always-on worker, Postgres and Redis next to the website, and Netlify functions stop after 10 seconds. The owner chose Railway. The setup steps are in [deploy-railway.md](deploy-railway.md).

- **One Dockerfile for both services.** Railway can't select a build stage, so the last stage (`app`) holds both apps and starts the worker when `LC_TARGET=worker` is set at runtime, otherwise the web app. A runtime variable can't be lost the way a build argument can. There are no BuildKit cache or secret mounts, because Railway rejects cache mounts without its own per-service ids. A proxy CA certificate can still be passed as `NPM_CA` for local builds. Compose keeps using `target:`.
- **One database URL.**
  - With only `DATABASE_SUPERUSER_URL` (Railway's admin connection string) and `SIGNING_SECRET`, the app derives the restricted app-role and owner-role URLs: same server, database `labelconsole`, passwords derived from `SIGNING_SECRET`.
  - `setup` creates the roles, the database and the extensions with those values, and re-syncs the passwords on every run.
- **Release on start.** When the database URLs are derived, or `LC_RELEASE_ON_START=1` is set, the web app (`instrumentation.ts`) and the worker both run setup and migrations as they start. A Postgres advisory lock makes them take turns, and both steps are idempotent. The first deploy therefore works whichever service starts first, even if the worker's settings are wrong.
- **Health check that explains itself.** `/api/health` reports the innermost database error (drizzle wraps it as "Failed query") and which connection was used, without the password. With `?deep=1` it also checks the worker heartbeat whenever Redis is up.
- **Railway buckets.** `S3_FORCE_PATH_STYLE=false` selects virtual-hosted bucket URLs.
- **Redis.** Connections look up IPv4 and IPv6 (`family: 0`), since Railway's older private networks are IPv6-only.
- **Rehearsed locally with Docker**, using the guide's variables against pgvector Postgres 17, Redis and an S3 server with virtual-hosted buckets:
  - Both images build the way Railway builds them.
  - The worker created the roles and the database, migrated, and started.
  - The website's deep health check passed, and the first visit went to setup and then to the River Of Styxx dashboard.
  - A file uploaded, and its signed download link (virtual-hosted) returned it.
  - A worker restart re-ran the release cleanly, and the owner command worked inside the worker container.

## Social research (Apify) and custom agents

The owner asked for an agent that researches editors and creators on TikTok, Instagram and YouTube like a person would, limited to chosen platforms when asked, and that can save images to Drive. The owner chose Apify; the scrapers are called from the app's own agent tools rather than through Apify's MCP server, which is meant for chat clients.

- **Apify client** (`packages/core/src/apify.ts`): one synchronous call per scrape (`run-sync-get-dataset-items`), never retried automatically because every result is billed. A run refused for the plan's concurrent-run limit waits and retries. Token problems, lack of credit and unknown Actors get plain messages.
  - **Token:** the label's own (Settings → Integrations → Apify), else the platform `APIFY_API_TOKEN`. Results are counted in the label's `apify_results` usage counter.
  - **Actors:** `clockworks/tiktok-scraper`, `apify/instagram-scraper` and `streamers/youtube-scraper`. Their inputs and outputs were checked against live runs.
- **Normalised data** (`modules/network/social/`): every platform becomes the same creator and post shape. Hidden counts (Instagram's −1 likes, YouTube's 0 likes on a watched video) become "unknown" rather than numbers.
- **Analysis**, the checks a buyer makes before paying for a promo:
  - **Activity:** days since the last post, and posts per week.
  - **Reach:** median and average views, engagement, and views versus followers. The last one exposes bought or dead followers.
  - **Momentum:** whether recent posts are rising or cooling compared with earlier ones. Posts younger than two days are still collecting views, so they are left out of the trend; one that already beats the usual is flagged as trending now. Pinned posts are ignored.
  - **Other:** breakout hits, paid partnerships, and cost per 1,000 views when a price is given.
  - **Signals:** each finding is also written as a plain sentence.
- **Six agent tools** in the network module:
  - `social_tiktok_search` (creators, videos with period and sort, or a hashtag) and `social_tiktok_profile`.
  - `social_instagram_search` (a hashtag's recent posters, or accounts) and `social_instagram_profile`.
  - `social_youtube_search` (sort and upload date) and `social_youtube_profile` (videos and Shorts).
  - The profile tools take up to five accounts per call.
  - Creators already in the network are marked, including do-not-contact.
  - Image links are included only when asked for (`includeImages`).
- **Platform limits:** tools declare a `platform`. "Run now" shows a Platforms choice for agents with tools for more than one platform. A run started for some platforms only gets those platforms' tools, and the agent is told to keep web research there too. Webhook payloads can't set platforms.
- **`drive_save_images`:** saves up to 20 images from public links into a folder path such as "Research/Funk editors", creating missing folders.
  - **Downloads** go through `fetchPublicFile` (`packages/core/src/net.ts`):
    - https only;
    - every resolved address is checked at connect time, so DNS rebinding can't reach internal hosts;
    - redirects are re-checked;
    - image types only, under 15 MB, with a timeout.
  - **Safety checks:** files then go through the usual upload checks (type sniffing, size, plan storage, virus scan).
  - **Moved code:** the stream webhook's URL check moved into the same file.
- **New agent types:**
  - **Social Scout:** searches, shortlists, profiles, and gives each creator a "buy now", "watch" or "skip" verdict with the deciding numbers. It adds strong finds to the network and saves images when asked.
  - **Custom Agent:** a blank agent. Staff write its goal and instructions, tick its tools, and give each run a task.
  - **Existing types:** Creator Outreach, Trend & Social Monitor and A&R Scout get the social tools too. Agents created before this keep their tool lists; tick the new tools in their configuration.
- **Readable results:** an agent's final answer is shown as formatted text (headings, tables, lists, bold, links) on the run page and in its activity. The renderer (`packages/ui/src/markdown.tsx`) builds React elements and never raw HTML, and only allows web, mail and in-console links. Lists of agents and runs show a one-line plain preview.
- **Agent indicator:** the top bar's "running" count no longer sticks after a run ends. It used to count events up and down, so a run already going when the page loaded never counted down. It now re-reads the real numbers (`GET /agent-activity`) after any run or approval event, after a reconnect, and every minute while something runs.
- **Bug fixed along the way:** cutting text with `slice()` could split an emoji. Half an emoji is invalid Unicode, which Postgres refuses in json columns, so the whole step failed. `clip()` now does this safely in tool results and runtime truncation.
- **Verified live:**
  - Every scraper was run against Apify, and an image was downloaded from TikTok's CDN.
  - A real Social Scout run (Claude and Apify, TikTok only) was offered only TikTok's tools. It searched, profiled two editors, gave verdicts with the numbers, and saved a profile picture to Drive.
  - The run cost $0.16 of model usage and 21 Apify results.
- **Tests:** 179 passing.
  - **Parsers and analysis:** checked against recorded live results, with small accounts renamed.
  - **Apify client:** request shape, concurrency retry, and error messages.
  - **Downloader safety:** the address checks above.
  - **Tools:** with a fake Apify.
  - **Full Social Scout run:** a scripted model with the TikTok-only limit and images saved to Drive.
  - **Custom agent creation.**

## Spotify sync and Spotify tools for agents

The owner asked to show monthly listeners and live stream counts, to bring an artist's songs into the catalogue without adding them by hand, to download their audio automatically, and to give agents Spotify tools. SpotScraper already supplied play counts and audiences, so it does the lookups. Apify adds keyword search, which SpotScraper lacks.

- **Sync from Spotify:** a button in the Releases panel on an artist page, or the `catalogue_sync_spotify_artist` agent tool.
  - **How it runs:** in the background, the worker reads the artist's discography (SpotScraper), skips releases already linked to Spotify, and imports the rest through the bulk-import pipeline. UPC, label, date, ℗ line and tracklist come from Spotify; ISRCs come from Deezer by UPC; records are created automatically.
  - **Disagreements between sources:** small ones (a label spelling, a date a day apart) don't stop it. A clash over the UPC or ISRC sends the release to review.
  - **Label releases only:** the option keeps releases that name the label in their label field or ℗/© line, and leaves out earlier releases on other labels.
  - **Artist matching:** the artist's Spotify name is added as an alias, so credits land on the roster artist instead of creating a duplicate.
  - **Play counts:** every imported track gets its Spotify track ID as the one Streams polls, unless it already has one. Plays start updating without an ISRC search, even for tracks without an ISRC.
  - **Progress:** the artist page shows the last sync's result, and the Import page lists syncs next to CSV imports.
  - **Schema:** migration `0004` adds `catalogue_imports.meta` to record which artist a sync belongs to.
- **Audio is not downloaded.** Spotify streams are DRM-protected, and ripping them breaks Spotify's terms. The result would also be a lossy copy dressed up as a WAV, not a master fit for distribution. Masters still come from the label: upload each one on its track page.
- **Numbers in lists:**
  - **Monthly listeners:** shown on the roster list and the artist page. They are read as soon as an artist's Spotify link is added or changed, instead of at the next daily run.
  - **Spotify plays:** the track list and release tracklists show all-time plays and the last 7 days' gain.
- **Agent tools:**
  - `spotify_search`: playlists, artists, tracks or albums by keyword, via the Apify Actor `automation-lab/spotify-scraper`, filled in with followers, monthly listeners, play counts or label from SpotScraper.
  - `spotify_track_lookup`: by link or ISRC.
  - `spotify_album_lookup`
  - `spotify_playlist_lookup`: curator, followers and tracks with when each was added. `labelTracks` lists the label's songs already on the playlist.
  - `spotify_artist_discography`
  - `catalogue_sync_spotify_artist`
  - **Catalogue matches:** results say which items are already in the catalogue.
  - **Given to:** Playlist & Editor Outreach, A&R Scout, Trend Monitor, Social Scout, Creator Outreach and the Custom Agent.
- **Verified live:**
  - A real artist synced in 5 seconds: 4 releases and 11 tracks, with Deezer ISRCs and Spotify IDs.
  - The first poll read their real play counts, and their monthly listeners were read straight away.
  - `spotify_search` returned real playlists with follower counts, and `spotify_playlist_lookup` read a 141-track playlist.
- **Tests:** 189 passing.
  - **Client parsing:** discography and playlist tracks, against recorded live responses.
  - **Sync:** new releases imported with ISRCs and primary Spotify IDs, known releases skipped, other labels' releases left out, alias added, no second sync while one runs, the error paths.
  - **Lists:** monthly listeners and 7-day plays.
  - **Agent tools:** every one, with fake clients.

## YouTube views without a Data API key

The owner asked whether YouTube Music streams can be tracked without a YouTube Data API key.

- **What YouTube counts:**
  - **YouTube Music plays:** a song's plays on YouTube Music are the views of its art track, the "Artist - Topic" upload marked "Provided to YouTube by <distributor>". YouTube Music shows that number as plays. Streams already matches the art track first, and the official video separately.
  - **Exact streams:** exact, royalty-bearing YouTube counts only arrive in distributor statements, which Streams imports as their own source.
- **New source, `youtube-scraper`:**
  - **When it's used:** only when a label has an Apify token and no YouTube key. The free Data API stays first, and its daily quota covers thousands of tracks.
  - **How it works:** it reads the same public view counts through the Apify Actor `apidojo/youtube-scraper`, about $0.0005 per video.
  - **Cost cap:** each track is read at most once per UTC day.
  - **Matching:** search for matching also falls back to it, at about ten results per track.
  - **No retries:** a failed read or search is never retried by the queue, because a retry would pay again. The track shows the error, and the next daily read or re-match picks it up.
  - **Kept separate:** readings are recorded as their own source and never blended with the API's.
- **Apify client:** when Apify stops a finished run at the result cap and reports it as failed, the results are now read from the run's dataset instead of being lost.
- **Matching improvements:**
  - When two candidates score the same (for example a subtitled re-post on the artist's own channel), the one with more views wins.
  - Artist aliases, such as the name on Spotify, count when matching channels.
- **Verified live:**
  - Real view counts read through the polling path, with a removed video reported as missing rather than zero.
  - Real searches matched cautiously: a "Super Slowed" art track was rejected as a different recording, re-uploads by other channels stayed below the review threshold, and an artist's own upload went to review.
- **Tests:** 194 passing, including parsing and matching against a recorded live search, and an end-to-end match and poll with the once-a-day rule.

## Phone layout and stream charts

- **Fits a phone:** no page scrolls sideways at iPhone width. All 50 console pages were checked at 390 px, both with and without the page-level `overflow-x: clip` safety net.
- **What caused the sideways scroll:**
  - Grid and flex children that couldn't shrink below their content.
  - Long key-value rows.
  - The split-sheet party row and audit log rows, which now stack on narrow screens.
  - Hidden pipeline selects that escaped their scroll container.
- **New chart (`TimeSeriesChart`, in `packages/ui/src/timeseries.tsx`):** a line chart drawn at its real width, so text no longer stretches on a phone. It is used on:
  - the catalogue track page;
  - the artist page (plays and monthly listeners);
  - the Streams track page;
  - the Streams overview.
- **What the chart shows:**
  - Plays per day (or week, or month) and the running total.
  - Range chips: 7, 28 and 90 days.
  - A summary of the range: plays, average, best day and all-time total.
  - A legend once there are two or more lines.
  - A crosshair and tooltip that read every line at a date, by mouse, touch or arrow keys.
  - A table view of the same numbers.
- **How it handles edge cases:**
  - A gap in readings shows as a gap.
  - A source's first reading has no plays figure, so it isn't drawn as a drop to zero.
  - A newly tracked song opens on its running total.
- **Colours:** one fixed colour per platform (Spotify blue, YouTube orange, Apple Music aqua), from a palette checked for colour-blind separation.

## Shared tracks and Spotify profiles

- **Collaborations count for every artist:**
  - A track's plays now count for every artist on it: lead, featured, or credited on the release that carries it.
  - Before, only the lead artist was counted, and imports save the second artist on a Spotify track as featured. So a song by two roster artists showed plays for one of them only.
  - This covers the Streams 28d column, the artist page, the artist's plays chart and top tracks, and the agents' artist tools.
  - Earnings still follow the lead artist, since money belongs to the split sheet rather than to every credit.
- **Imports add a missing collaborator:** when an import finds a track or release already in the catalogue, it adds any artist the existing record was missing. Nobody already on it is removed.
- **Automatic Spotify linking:**
  - Every Spotify play-count read already names the track's Spotify artists with their IDs.
  - After each poll, an artist without a Spotify profile is linked when they are on the track and their name (or an alias) matches exactly one of its Spotify artists.
  - It is never linked when two Spotify profiles share the name, or when another roster artist already holds that profile.
  - This costs no extra requests, and their monthly listeners are read straight away.
- **Find on Spotify:**
  - Available on the artist list (for every artist without a profile), in the artist drawer, and on the artist page.
  - Reads up to three of the artist's tracks on Spotify: known Spotify IDs first, then an ISRC search. It is usually one request per artist.
  - Code: the `streams.link-artists` job, at `POST /v1/streams/link-artists`.
- **Paste a link:** the profile field takes the link copied from Spotify (Share → Copy link, including the `?si=` part) and stores the ID. Before, links over 64 characters were rejected. A link to a track or album is refused with a clear message.
- **Where monthly listeners show:**
  - The artist list shows "Not linked" until an artist is linked.
  - The drawer has a Monthly listeners figure and a Spotify section.
  - The artist page has a Monthly listeners card, and the Spotify audience panel offers both ways to link.
- **Verified:**
  - 199 tests pass, including a collaboration counted for both artists, linking from a poll (with the ambiguous and already-taken cases), and Find on Spotify through an ISRC search.
  - A real SpotScraper track read returned the artists' real Spotify IDs.
  - Pasting a share link through the form stored the ID.

## Statements from .xlsx

- **Excel statements import:** distributors that export .xlsx can be uploaded as they come, next to CSV and PDF.
  - The reader is built in (`packages/core/src/xlsx.ts`: Node's zlib plus the spreadsheet XML), so no dependency was added.
  - It reads text, numbers, booleans, dates (as YYYY-MM-DD) and saved formula results. It handles the variants Excel, Google Sheets and LibreOffice write.
  - Old binary .xls files get a message asking for .xlsx or CSV.
- **Finding the table:**
  - The statement table is found by its header row, which need not be the first row (CSV too).
  - In a workbook with several tabs, the tab with the line-by-line table (one with a store column) is used.
  - "Total" rows are skipped so nothing counts twice.
  - A "Rounding Adjustment" row is kept as an Adjustment line, so the net equals the payout. It is not flagged as a refund.
- **Two-month periods:** ranges such as "2026-06-01 – 2026-07-31" and "Jun 01, 2026 — Jul 31, 2026" keep both ends. They were read as the first month only. The Statements list shows them as "Jun–Jul 2026".
- **Summary reports are refused with a reason:** a formatted summary has a title and totals above small tables, and no store column, so it can't give per-track, per-store lines. The upload fails with "upload the detailed (line-by-line) report instead", shown on the document and in the Statements list.
- **Fewer false alarms:**
  - Identical small rows (a few plays, a cent) aren't counted as duplicates. Stores split small sales that way: one real report had 215 such rows, none of them duplicates.
  - A statement is only compared with an earlier one in the same currency, and from the same distributor when both are known.
  - The Statements total is shown per currency, never adding EUR to USD.
- **Verified with a real distributor's reports (not stored in the repository):**
  - The detailed report (3,860 lines) imported through the website. Its net of 270.87 EUR and 269,642 streams match the distributor's summary exactly.
  - The summary report was refused with the reason shown.
  - Tests use made-up workbooks in the same layouts; 208 pass.

## Late platform refreshes (no more false "0 plays" days)

- **The problem:**
  - Spotify refreshes the public play count about once a day, not at a fixed time, and sometimes skips a day.
  - The tracker read an unchanged count as "0 plays that day", and the next day as two days of plays.
  - That showed a false 0, raised a "plays down 100%" alert (which the stream-alert agent then explained), and then a doubled day.
  - A missed poll (no reading at all one day) doubled the next day the same way.
- **The fix (`modules/streams/service/settle.ts`):**
  - Each series is settled from its readings after every poll.
  - An unchanged count within a week of the last growth is **pending**: the plays aren't known yet. It is never shown, summed or alerted on as 0.
  - When the count moves, the increase is spread evenly over the days it covers (pending days, missed days and the day it arrived), marked **estimated**. The total is exact; only the split between those days is estimated.
  - A count unchanged for over a week is taken at its word.
  - The change as read is kept in `stream_daily.raw_delta` (migration 0005), so settling again always gives the same result.
- **Where it shows:**
  - Charts leave a pending day as a gap with a note ("Spotify hasn't refreshed its count since the last reading").
  - Estimated days are drawn dashed, with "≈" in the tooltip and table. The Latest readings table says "not refreshed yet".
  - Agents get no figure for a pending day, with a flag, and are told never to call it a 0-play day.
- **Alerts:**
  - Pending days are left out of spike and drop checks.
  - An open spike or drop raised on a figure the series no longer shows is withdrawn.
  - A real drop on a refreshed count still alerts.
- **Existing data repairs itself:** the next poll of each track re-settles its last 31 days, so a past false 0 is corrected without any manual step.
- **Verified:**
  - 216 tests pass, including the reported case (a stale day, then a catch-up), a missed poll, a real drop, and an old false alert being withdrawn.
  - The chart was checked at desktop and phone width.

## YouTube Music everywhere

- **Its own line:** a track's art track (its Topic upload, the one YouTube Music plays) is now recorded as the **YouTube Music** platform.
  - Its other videos (the official video) stay **YouTube**.
  - Before, all of a track's videos were added into one "YouTube" figure.
  - Distributor statement lines named "YouTube Music" map to the same platform.
- **History kept:** custom migration `003_youtube_music_split.sql` moves past readings of confirmed art tracks to YouTube Music. It rebuilds those tracks' daily figures for both platforms the way the tracker rolls up a day. It is idempotent, and was checked to match the original figures exactly.
- **Every track searched:**
  - Until now a track was only searched on YouTube if it had no confirmed video at all.
  - Re-searches only covered tracks with no match anywhere. Tracks already followed through Spotify (all those synced from Spotify) were never searched for their art track.
  - Now any tracked track without an art track (confirmed or waiting for review) is searched every two weeks, five per label per scheduler run.
  - Only the kind of video it lacks is added, and videos staff rejected never come back.
- **Pasting a link:** "Add video" asks whether the link counts as YouTube Music (the art track) or YouTube. A music.youtube.com link is taken as the art track by default. Before, pasted videos were always official videos.
- **Shown everywhere:**
  - Catalogue track list and release page: a YouTube Music column next to Spotify plays, with the 7-day gain.
  - Catalogue track page and artist page: Spotify and YouTube Music cards (plus YouTube video views when tracked) above the chart. Each says why it is empty ("no art track matched yet", "waiting for review").
  - Streams overview: Spotify, YouTube Music and YouTube 28-day cards, with one chart line per platform.
  - Streams track list: Sources shows YouTube Music, plus Spotify 28d and YT Music 28d columns.
  - Streams track page: separate YouTube Music and YouTube views cards.
  - Agents: the stream tools report youtube_music separately.
- **Chart colours:** Spotify blue, YouTube Music violet, YouTube orange, Apple Music aqua (the palette passes the colour-blind checks).
- **Verified:**
  - 220 tests pass. New ones cover:
    - recording the art track and the official video side by side;
    - searching a Spotify-matched track without bringing back a rejected video;
    - pasted music.youtube.com links;
    - the history split.
  - All changed pages were checked at desktop and phone width.

## Drive file viewer

- **Why files didn't open:**
  - The Drive drawer only previewed images, audio, video and PDFs.
  - Agents saved Markdown as text/plain with no extension, so nothing knew it was Markdown.
  - Uploads of .md, .pptx, fonts and code files were rejected whenever the browser sent no type.
- **A page per file:** `/drive/files/:id` is the full viewer.
  - Around it: where the file lives, previous/next file in its folder (← →), Esc back to the folder.
  - Actions: download, open original, copy link, rename, move, delete.
  - Details panel: type, size, date, folder, SHA-256, virus scan, confidential switch, linked records, keyboard shortcuts.
  - The Drive drawer shows the same viewer in compact form with an "Open viewer" button.
  - The record "Files" panels, global search and the document page's "View" button all open it.
- **What each kind gets** (`modules/drive/ui/viewer/`):
  - **PDF** (pdf.js, parsing in a bundled Web Worker):
    - Pages drawn as they scroll into view, and released far off screen.
    - Selectable text, and search across the whole document with highlights.
    - Thumbnails and the PDF's outline.
    - Page jumps, zoom (fit width / page / %), rotate.
    - Working links, password prompt, document properties, night mode, print.
  - **Images:** fit or zoom (buttons, Ctrl/pinch wheel, keys, double-click), pan, rotate, checkerboard for transparency, pixel size.
  - **Audio:**
    - Clickable waveform, speed, loop, volume and keyboard control.
    - ID3/FLAC tags with artwork (title, artist, album, ISRC, BPM, key, label).
    - Levels: sample peak, RMS and integrated loudness in LUFS (BS.1770, checked against the EBU reference signal), compared with the −14 LUFS streaming level.
  - **Video:** speed, loop, picture-in-picture, save the current frame as PNG, size and length.
  - **Text and code:**
    - Line numbers, syntax colours (about 15 languages), wrap, text size, search, copy.
    - Markdown shown rendered or as source; HTML as a sealed page or as source; JSON formatted.
  - **Spreadsheets** (CSV, TSV, .xlsx):
    - Sheet tabs; a virtualised grid with column letters and row numbers.
    - Sort, filter, header-row switch, keyboard cell moves.
    - The cell's full value, and the column's count, sum, average, min and max.
    - Save the view as CSV.
  - **Word (.docx):** converted to HTML (mammoth) in a frame that runs no scripts, with an outline from the headings, search, zoom, word count and print.
  - **PowerPoint (.pptx):** each slide's title, points, pictures and speaker notes; slide strip, grid of all slides, full-screen presenting.
  - **Zip:** browse folders inside, sizes and compression, search all paths, totals.
  - **Fonts:** type tester at any size, waterfall, character sets, and the font's own family, style, version, designer, licence and glyph count.
  - **Anything else:**
    - Opened as text if it is text; otherwise "looks like: SQLite database" (from its first bytes), a download and a hex dump.
    - Formats that can't be shown (.doc, .xls, .ppt, iWork, OpenDocument, rar/7z) say what to save them as.
- **Server side:**
  - `GET /drive/files/:id/content` serves the bytes from the app with Range support (no bucket CORS, seeking in long audio and video).
    - Text-like files are served as plain text inside a CSP `sandbox` with `nosniff`, so opening a stored HTML or SVG link runs nothing.
    - Opening a confidential file is audited once, not for every range request.
  - `GET /drive/files/:id/preview` builds the text, sheet, document, slides or archive preview, capped in size.
  - `GET /drive/files/:id/siblings` gives previous and next.
  - `StorageDriver.get` takes a byte range, on both disk and S3.
- **Uploads:** the type table now covers Markdown, PowerPoint, OpenDocument/iWork, fonts, SVG/HEIC/AVIF, WebM/MKV, Opus and more. Code files are stored as plain text. Agent-saved files get the extension their type implies (`.md`, `.csv`, `.json`, `.txt`), and the tool returns the viewer link.
- **Verified:**
  - 251 tests pass. New ones cover:
    - file kinds and encodings;
    - CSV, xlsx, pptx, docx and zip previews;
    - range requests and the sandbox headers;
    - quarantined files refused;
    - audit-once;
    - previous/next skipping confidential files;
    - the upload types;
    - the syntax colourer;
    - ID3/FLAC tags;
    - the LUFS reference;
    - font metadata.
  - Every viewer was checked in Chromium at desktop and phone width (no sideways scroll).
  - The production build was also checked, including the PDF worker.

## Drive works like Google Drive

The owner asked for the Drive listing to work like Google Drive: drag to select many items, right-click for rename, delete, move and the rest.

- **Selecting** (`modules/drive/ui/items.tsx`):
  - Click selects one item; Ctrl/⌘-click adds or removes one; Shift-click selects a range.
  - Dragging over empty space draws a box and selects everything it touches. With Ctrl/⌘/Shift held it adds to the selection. Near the top or bottom of the window the page scrolls so the box can keep growing.
  - Double-click (or Enter) opens: a folder opens, a file opens in the preview drawer. On a touch screen a single tap opens, unless something is already selected, when taps add to the selection.
  - Keyboard: arrows move (Shift extends), Ctrl/⌘+A selects all, Esc clears, Del deletes, F2 renames, the menu key or Shift+F10 opens the menu.
  - While anything is selected, a bar replaces the summary line: the count, download, move, rename, copy link, delete and a ⋮ for the rest.
- **Right-click menu** (also on the ⋮ on every tile and row, always shown on touch screens):
  - On items: preview or open, open in viewer, download, rename, make a copy, move to…, copy link, mark or unmark confidential, delete. Only what applies to the whole selection and the reader's access is offered.
  - On empty space: new folder, upload files, select all, switch grid/list.
- **Moving:**
  - "Move to…" picks a folder from a searchable list of the folders the reader can edit. A folder can't be moved into itself or anything under it, and the current folder is marked.
  - Items can also be dragged onto a folder, or onto any folder in the path above the list.
  - Files dropped from the desktop onto a folder upload into it; dropped on empty space they upload into the folder being viewed.
- **Server:**
  - **Folders can move:** `PATCH /drive/folders/:id` takes `parentId`. `moveFolder` rewrites the materialised path of the whole subtree, so breadcrumbs, grants and subtree deletes keep working.
  - **One call for a selection:** `POST /drive/bulk` moves, deletes, copies or flags confidential many files and folders in the request's transaction. If any item is refused, nothing changes. Deleting a folder and a file inside it doesn't fail on the file.
  - **"Make a copy"** stores "Copy of …" next to the original through the usual upload path (type checks, plan storage, virus scan). Links to records are not copied.
  - **Google Drive mirrors stay read-only:** nothing can be moved into a mirror, and mirrored files and the subfolders a mirror created can't be renamed or moved (they can still be deleted, as before).
  - Opening a file from search results keeps the search when the drawer closes.
- **Verified:**
  - 312 tests pass, including folder moves (paths, breadcrumbs, refusing a move into itself), all-or-nothing bulk moves with folder grants, mirrors, bulk delete and copy, and the confidential flag.
  - Checked in Chromium at desktop and phone width: box select, Ctrl/Shift-click, both menus, the move dialog, dragging onto a folder and onto the path, F2 rename, new folder, select all and delete, tap to open on a phone, no sideways scroll, and no console errors.

## Taxes & records (receipts and PayPal)

The owner asked for a place to keep tax records: upload a photo of a receipt or a screenshot of a payment and have AI log it into a Drive folder by year, month and day; and connect PayPal so payments to editors and purchases log themselves. It is a new module, `modules/records`, with its own sidebar section, **Taxes & records** (Records, Tax summary, PayPal).

- **Receipts read by Claude:**
  - Drop photos, screenshots (PNG, JPG, WebP, GIF) or PDFs on Records. Each goes into Drive at `Tax Records/Inbox`, marked confidential, and a `records.read` job sends it to Claude with a structured-output schema (`extract.ts`): date, who was paid, what for, total, tax, currency, category, payment method, receipt number, line items, confidence and anything to check.
  - The file is then moved to `Tax Records/<year>/<MM Month>/<DD>` (e.g. `Tax Records/2026/11 November/21`) and renamed `2026-11-21 Jules Park 150.00 USD.png`. Undated reads stay in the Inbox.
  - High-confidence reads with a date, total and payee are **Logged**; anything else is **Check this** and shows on the dashboard's attention list. Correcting the date on a record moves its file to the new day's folder. "Looks right" confirms; "Read again" retries.
  - Phone photos are turned upright and shrunk with sharp before sending. iPhone HEIC files are refused with a clear message (Safari already converts photos picked in the browser).
  - Without an Anthropic key, uploads are kept and a banner says how to add one.
- **PayPal:**
  - Connected under Settings → Integrations → PayPal, with the label's own PayPal REST app (client ID and secret, Transaction search turned on). Setup steps are on Taxes & records → PayPal. It is read-only: nothing is ever sent or changed in PayPal.
  - `records.paypal-sync` reads the Transaction Search API in 31-day windows. The first sync starts January 1 (or a chosen date, up to three years back); later ones re-read the last ten days, because PayPal fills in late, and dedupe by transaction ID. A fan-out runs every three hours; "Sync now" runs one at once.
  - Payments (T00xx) and refunds (T11xx) that succeeded are logged; bank transfers, currency conversions, holds and standalone fees are left out. Money received can be switched off. Each new transaction gets a small Markdown record in its date folder (`2026-05-04 PayPal Jules Park 200.00 USD.md`), dated in the label's time zone.
  - The note written with a payment, sent or received, is kept word for word in the record's Notes, shown in the lists and on the record, written into the record file and included in the CSV. A later sync fills in a note PayPal shows late, but never replaces a note someone typed.
  - Payees are matched to Network contacts by email or payout email: editors are categorised as editing, creators/curators/press as promotion. Claude categorises the rest in batches; anything it can't place is marked Check this.
- **Tax summary and export:** money in and out per currency (never added across currencies), by category and by month, sales tax and PayPal fees. `GET /records/export?year=` downloads a CSV of every record for an accountant, with spreadsheet-formula injection guarded.
- **Access:** new sensitive permissions `records:read`, `records:write` and `records:delete`. Owners and admins have them; the Finance role has all three; nobody else does by default. Deleting a record also deletes its file only for people who can delete Drive files.
- **Verified:**
  - 330 tests pass, 18 of them new: reading and filing, unsure reads, non-receipts, failures and re-reads, refused file types, permissions, totals and CSV, PayPal (contact matching, AI categories, skipped transaction types, no duplicates, money received off, rejected keys, auto-sync off), 31-day windows and time zones.
  - Checked in Chromium at desktop and phone width: upload, the reading state, a logged record with its file in the right folder, by-hand entry, the tax summary, the PayPal page, the CSV download and the PayPal integration card. No sideways scroll and no console errors.

## Discord app

**What it is:** a private Discord app built from the "Discord Music Metadata Lookup App" plan. All its phases are in place; its cards look like DistroFind's. Full guide: [discord.md](discord.md).

**Phases 1–2: lookup.**
- `/song` and Look Up Song, reusing the catalogue's lookup.
- A "Which one?" list instead of guessing, and an hour's cache per ISRC/UPC.
- Every field labelled verified, source-reported, conflicting, inferred or unknown.

**Phase 3: more sources.**
- Discogs (by UPC, with a personal token): labels, catalogue numbers, company credits ("Distributed By" counts as evidence, not proof), and credits.
- Deezer previews and availability, Spotify markets, and SpotScraper play counts.
- Credits for any song: Spotify through SpotScraper, then MusicBrainz relationships, then Discogs.
- A source that fails or is not connected is listed in Extended Info; the card still answers.

**Phase 4: label records.**
- The label's own records verify the distributor: distributor statements that list the release's UPC/ISRC, or distributors entered or confirmed in the catalogue.
- `/licensor` lists exactly those, plus the text patterns that only suggest a distributor.
- Sharing settings decide what a public card may show (`share:true`). Splits, money, contracts and notes never reach Discord.

**Phase 5: credits and labels.**
- `/release`, `/artist` (Deezer, MusicBrainz, the roster) and `/label` (MusicBrainz, the catalogue).
- Spotify-style credit groups, and other links.
- `/compare`, and `/correct` plus the Report / Correct form, reviewed in Settings → Discord.

**Phase 6: analytics.**
- A performance chart image. Songs Label Console tracks show daily plays from Streams, with estimated days lighter and missing days left empty.
- Any other song shows its Spotify count each time it is looked up (kept as readings, at most one an hour).

**Phase 7: production.**
- A lookup log with the launch metrics (success, "Which one?" rate, nothing found, errors, exact-identifier resolution, cache hits, p50/p95 time, field coverage).
- The same in Settings → Discord and on `/api/metrics`.
- A daily purge job, and a runbook in discord.md.

**Who can use it:** only members of the label who linked their Discord account with a one-time code.
- Every request uses the member's current role, artist scope and membership.
- Replies are private unless shared.

**Changes elsewhere:**
- **Catalogue:** lookups also carry cover art, a preview, availability, the play count, the catalogue number, companies, and which sources gave each field. Discogs joins the sources. Candidate and album search, credits fetching, and release lists by label and by distributor are exported for other modules. Track Import is otherwise unchanged.
- **Documents:** `statementDistributors` and `statementCodesFor` return distributor names and codes only, never money.
- **Settings → Integrations:** "Discord app" and "Discogs" entries, with format checks on save.
- **Dockerfile:** installs a font for the chart in the worker images; the worker depends on `sharp`.

**Verified:**
- 179 unit and 130 integration tests pass.
- The Discord ones cover every command, button and form end to end with signed requests.
- The production build passes.
- Not yet tried against a live Discord application. The first real install is the check.

**Not built:** an Odesli (song.link) source: its public API now needs a key, so Other Links uses exact IDs plus search links.

## Next steps

1. Decide the open items below; each has its integration point ready.
2. Run the restore drill and the load test against staging infrastructure, and record the numbers in `docs/operations.md`.
3. Set real plan limits in `packages/core/src/plans.ts` once pricing is decided.

## Open decisions

These need the owner. Nothing paid was added without asking.

- **API keys:** Anthropic, Voyage AI, SpotScraper and Apify are set and verified live. A YouTube Data API key is still needed for YouTube views.
- **Spotify data source:** SpotScraper was chosen by the owner. It most likely works by scraping Spotify, which the original spec ruled out; that trade-off is the owner's call. A licensed vendor can still be added later through `modules/streams/sources/licensed.ts`.
- **Real plan limits.** No payment provider is needed while the owner is the only user. Limits are placeholders in `packages/core/src/plans.ts`.
- **Error tracking and tracing** (Sentry, or an OpenTelemetry backend such as Grafana Tempo or Honeycomb). Metrics, dashboards and alerts are in place.
- **Spotify Web API extended access**, or rely on Deezer, MusicBrainz and Apple for metadata (current default).
- **Outreach channels for agents** beyond email; most social platforms restrict automated DMs.
- **Artist portal** logins (a later phase in the spec).

## Running locally

See the [README](../README.md) for setup, and [operations.md](operations.md) for deploying.

```
pnpm install
pnpm db:setup && pnpm db:migrate     # needs Postgres 16 with pgvector, plus Redis
LC_DEV_SEED=1 pnpm db:seed           # optional sample label
pnpm dev                             # web on http://localhost:3000 and the worker
pnpm test
```
