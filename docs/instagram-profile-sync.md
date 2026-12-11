Linked-account statistics run independently of page visits. Apply `202610250001_background_social_sync.sql` and configure an authenticated POST to `/api/jobs/social-sync` every minute using the server's `CRON_SECRET` bearer token. The existing Cloudflare email worker includes this Cron Trigger: set its `CRON_SECRET` to the application's secret and deploy the worker after deploying the updated application. `SOCIAL_SYNC_URL` must point to the application's HTTPS job endpoint. An existing external scheduler can call the same endpoint instead. Do not use a URL that redirects.

Local `next dev` starts a once-per-minute background loop automatically through `instrumentation.ts`. Set `SOCIAL_SYNC_IN_PROCESS=false` to disable it, or explicitly set it to `true` on a long-running production Node host. Serverless production requires external cron. `npm run social:sync` processes a bounded batch immediately; `npm run social:check` reports connection health and the last completed scheduler heartbeat, without revealing credentials. The admin card distinguishes an active scheduler from a missing/stale heartbeat. A healthy heartbeat means the queue is running, not that every provider request succeeded.

Instagram sync runs more often for recent approved reels and newly linked accounts. The scheduler claims due active accounts by priority and deadline using PostgreSQL `FOR UPDATE SKIP LOCKED`. Two accounts run concurrently, up to twelve per invocation within a bounded time budget. Claims expire after two minutes if a process crashes. Lease tokens protect newer account sync state. Visible account sections use the same claims when checking due work. Provider reads require an explicit `sync=1` request.

Network failures retry from two minutes, login walls and rate limits from thirty minutes, and credential errors from one hour. Explicit profile-absence observations use the five-minute confirmation flow below. Consecutive failures increase the delay up to six hours with stable account jitter. The scheduler observes platform `Retry-After` values up to twenty-four hours, including when a rate limit arrives after a successful profile read. It saves verified results collected before the limit. Manual requests share the account lease and retry deadline and have a one-minute cooldown.

When a Meta access token and the managing Instagram professional account ID are configured, the reader uses the official Business Discovery API first. The returned username must match the linked handle. Discovery supplies profile counts and available media likes and comments for eligible public professional accounts. The same public reel reader supplies views in both sync modes. It saves public view provenance alongside the API's profile counts. [Meta Business Discovery](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/business_discovery)

Without an available API connection, sync reads the public profile and can fall back to its public profile embed. If both reads fail, saved reels can still update from verified public sources while the last successful profile snapshot stays available. A rate limit stops new reads for that account until its retry is due.

Sync checks the requested handle against embedded profile data or page metadata and deduplicates reels by shortcode. It reads the public Reels tab once per account to recover play counts for every matching reel on that page. Profile metadata can provide abbreviated counts. Newly discovered reels enter the review queue when Instagram supplies a publication date inside the tracking window.

Profile reads are saved with `source = 'profile'` and an explanatory snapshot note. Apply `202610080006_instagram_profile_sync.sql` before running this code. YouTube retains its API reader and screenshot insights retain their own provenance.

Public requests use a fixed Instagram origin, a shared eight-second deadline and a 4 MB limit per response. Each request also has its own shorter deadline. Views stay blank until Instagram exposes a count, and a reported zero is saved as zero.

Public pages do not supply this application's reach, profile visits, saves or shares. Use the screenshot reader or manual check-ins for those insights. No stored Instagram passwords, login cookies or private endpoints are used by the public profile reader.

When a reel needs an individual check, sync reads the standard public embed, the reel page and, if counts or a required date are still missing, the captioned embed. It reads embedded JSON, JSON-LD interaction counters and canonical Open Graph metadata. Every accepted metric must match the shortcode and creator. Up to six reels get individual checks in batches of two. Login walls on one public page leave other public sources available for gaps.


Apply `202610080008_reel_view_freshness.sql` for view measurement timestamps and provenance. Apply `202612110001_instagram_reel_view_checks.sql` to persist the last individual check for saved reels and the recent discovery history for each account. Each view timestamp reflects an available count. Claims freeze that measurement source and time. Instagram may cache, round or omit public counts.


Each sync prioritizes saved reels missing a count, including approved reels, and reserves room for newly discovered reels. Saved reels with the oldest checks rotate into later runs even when past checks returned no count. Discovery favors recent uploads on the Reels tab ahead of pinned items when publication dates are unavailable. A short discovery history rotates the next run past links already tried. The team reviews eligible new reels once the reader verifies when they were published.

New owned reels within the existing linking window are inserted canonically as submitted, with automatic discovery provenance. Existing URL uniqueness and shortcode matching make repeated reads idempotent and preserve prior approvals/rejections. The creator cards and table label automatically found reels; discoveries made while the section is open show an accessible notice with a Show newest action, without changing the creator's current sort or filter. Private, cached or blocked public pages can delay discovery; this reader does not paginate Instagram's private feeds.

The visible Accounts section checks server sync deadlines every thirty seconds as a fallback; platform reads remain limited to each account's persisted cadence and error backoff. Saved metrics arrive through private realtime invalidations, with polling when realtime is unavailable.

Submitting a reel link tries an immediate check when the provider retry window allows it. Instagram share links and permalink variants are normalized to one canonical URL and shortcode. Matching public counts, captions and publication dates fill the record where exposed. A blocked read still saves the submission for review and queues it for the next account sync.

Submissions reuse an existing record before checking the pending queue limit and recover a concurrent discovery insert through URL uniqueness. Refreshed metrics preserve existing approvals, rejections and submission provenance. The API returns the saved post and a status message. The dashboard merges the post into the latest shared collection by ID, preserves changes that arrived during the submission, rejects older in-flight reads, and reveals the saved reel in the appropriate filter with newest sorting.

Card headlines, performance ranks and charts compare one shared metric across reels. If views are selected, a reel missing views is not ranked or shown with likes/comments as a substitute; a measured zero remains visible as zero.


## Tracking window

Reels count from the day their account was linked, in India time (`lib/reelTracking.ts`; `public.reel_tracking_start` in the database). A reel that went live earlier on the linking day counts; one from any earlier day doesn't. Apply `202610290001_reel_tracking_window.sql`.

- **Sync:** discovery only adds reels dated inside the window, and reels dated before it are never refreshed. If an undated reel waiting for review turns out to predate linking, sync records its date and rejects it with the note "Posted before this account was linked."
- **Submissions:** creators can't submit, and admins can't add or approve, a reel from before the linking day (`reel_before_link`). The date pickers start at the linking day.
- **Database:** a trigger blocks approving a pre-link reel or moving an approved reel's date before the window. The migration rejects pending pre-link reels with the same note. View payout quotes and claims leave out pre-link reels, including ones approved before this rule existed. Undated reels stay eligible and are flagged for a check.
- **Creators never see pre-link reels.** The creator API drops them (`listCreatorAccounts`, the creator's "Sync now" and profile-recovery responses), as does the device cache (`creatorAccountData`). Creator reel lists, charts, top reel, totals, earnings and posting progress therefore come only from reels that can be paid. Resubmitting a pre-link reel's link is refused rather than returning the saved record.
- **Account statistics:** each sync's period views (`impressions`) are the views gained on tracked reels since the last sync, plus the views of newly found ones. The snapshot's `total_views` is the sum over tracked reels. Account-wide totals such as a YouTube channel's lifetime views are no longer used, because they include older videos. Followers, following and post count remain profile-level figures. Snapshots saved before this change keep their original values.
- **Screenshots:** the screenshot reader matches and updates only reels inside the window.
- **Admins** still see every reel, with pre-link ones in the **Before linking** tab for auditing. Admin totals and earnings ignore them.
- **Admin reel list:** the panel states the tracking start date. Tabs (All tracked, To review, Approved, Rejected, No date, Before linking) show counts. The list can be searched by caption or link, filtered by source (sync, creator, team) and posting date (7 or 30 days), and sorted by review state, date, views, likes or last update. It shows totals for the current view, bulk-approves the reels shown and exports them as CSV.

## Removing a reel

Apply `202610290002_reel_removal.sql` and `202610290003_silent_reel_removal.sql`; until they're applied, removing shows that the database update is missing. In the admin reel list, each reel's **Remove** button (or selecting several reels and choosing **Remove** in the selection bar) opens a confirmation. It shows what will stop counting and takes an optional team-only reason, with quick picks such as Duplicate or Not for this gig. The reel is then removed from Reelencer. The notice that follows has **Undo**, and the always-visible **Removed** tab lists removed reels with their reason; restore them one at a time or in bulk. Removal keeps the row as a tombstone (`removed_at`, `removed_by`, `removal_reason`) instead of deleting it, so that:

- **Creators never see it.** It's dropped from every creator response and from the creator's cached data, so it disappears from Linked, charts, totals, top reel, earnings and posting progress.
- **It never counts.**
  - A removed reel is always `rejected`, and a database trigger (`reel_removed`) blocks approving or re-queuing it, so it's never approved, waiting or payable.
  - View quotes and claims leave it out.
  - Pending claims that cite it can no longer be approved as they are; the admin is told how many there are.
  - The admin overview's reel activity and review queue, admin totals and the account list's "to review" counts skip it.
- **Two ways to remove.** The dialog asks how; the choice is remembered per admin.
  - **Tell the creator** emails them that the reel was removed, with the reason. Resubmitting the link says the team removed it and why.
  - **Silent** leaves no clue. There's no email, and the creator's live-update ping is skipped (the database only pings for a removal that isn't silent, and never for changes to a removed reel). Resubmitting the link gets the same "already added" answer as an ordinary duplicate. The reason stays team-only, and removed reels are marked Silent or Creator told in the Removed tab.
- **It can't come back.**
  - Sync still recognises the reel, so it never re-discovers it or refreshes its numbers.
  - A creator resubmitting the link is refused.
  - An admin re-adding the same link is pointed to Restore.
  - The screenshot reader skips it.

Removed reels wait in the admin's **Removed** tab with who removed them and why. **Restore** brings a reel back to **To review** so it's checked again; the tracking window still applies. Views already paid through approved claims stay in payout history. Creators withdrawing their own unreviewed submission is unchanged.

## Missing profiles and recovery

Apply `202610270001_social_profile_recovery.sql`. A linked profile is removed from the creator’s active Linked list only after two explicit profile-level not-found observations at least five minutes apart. A direct Instagram profile 404/410 or an empty, successful YouTube handle lookup can supply that evidence. Individual reel errors, login walls, private profiles, rate limits, malformed replies, credential failures and an ineligible Meta Business Discovery lookup cannot remove an account. A successful profile read clears earlier suspicion. For a platform that cannot be read automatically, admins can use **Profile not found?**, confirm that they opened the real profile and found it unavailable, and send the same recovery prompt. Existing ambiguous not-found failures are queued for a fresh check by the migration; it does not unlink any account.

The account row becomes `unlinked` with `profile_health.status = 'missing'`. Reels, review decisions, measurements and payout history are retained. Its saved approved earnings remain in the creator’s earnings summary. A separate recovery card appears in Accounts, with a dashboard notice and navigation badge elsewhere. Plain manually unlinked accounts do not expose self-service recovery.

Creators can correct the username and matching profile URL, put the supplied code in the profile bio and choose **Verify profile**. The server requires the code in the profile’s own biography or YouTube channel description; a code somewhere else on a page is insufficient. Known platform identities must match, so a different account cannot inherit historical work. Blocked reads or unsupported automatic readers create a manual verification request. The admin **Profile verification** filter shows these records; the reviewer opens the requested profile, confirms the code, and restores it. The ordinary Active status selector cannot bypass this check. A corrected account keeps its original row and resumes scheduled statistics checks.

Checks have a one-minute cooldown. Recovery attempts are claimed before network reads and saved with compare-and-set protection. The database restoration function serializes competing restores, checks the worker, current request, duplicate handles and account limits, and is executable only by the service role. Administrator confirmations must match the latest submitted recovery request.

Additional-account requests whose profile is explicitly absent are returned as **Changes needed**, reopening the creator’s correction form. Such a request cannot be approved until its profile check is corrected; a login-blocked read remains a manual-review warning.
