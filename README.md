# Hometown Happenings

A shared calendar of what's going on around town. Add the towns you care about, post happenings, plug in the town's own calendar, and follow friends: anything they add shows up in your list for every town you've also added.

No build tools, no npm, no framework. Static files on GitHub Pages (or any static host) and a Cloudflare Worker with a D1 database, set up entirely in the Cloudflare dashboard.

---

## Features

- **Towns**: each town is one shared, canonical record (name + state, e.g. *Springfield, IL*), so "springfield, il" and "Springfield, IL" are the same place. Type a name and existing towns are suggested first. Each town remembers its time zone, and times always show in the town's zone.
- **Happenings**: title, date, start/end time or all day, place, link, details. Mark one **Only me** to keep it off your followers' lists.
- **Your list (the feed)**: for each town on your list, your own happenings plus public ones from people you follow, grouped by day. Events drop off once they've ended: at their end time, or 1 hour after the start when there's no end time (end of day for all-day events). An open page tidies itself every minute and reloads every 15 minutes. With more than one town, **All my towns** shows a section per town (its next 5 events, then **See all** to open that town). The chips at the top switch to a single town's full list. When you and a friend both have the same event (same town, title and start), it shows once with "also @friend".
- **Details**: tap a happening to open its details (full date and time, town, place with a map link, description, who added it, source) without leaving the app. **Open from source** jumps to the original page when there is one.
- **People**: look people up by handle or name and follow them. Following is one-way and needs no approval (v1). Blocking someone hides their events from you and stops them following you.
- **Sources**: paste a town calendar's iCal (`.ics` or `webcal://`), RSS/Atom feed or events web page. The app runs a **self-check** right away and tells you whether it worked, with a preview of what it found. Sources that don't produce any upcoming events are **rejected** and not saved. **Just test it** runs the same check without saving. Accepted sources refresh every 12 hours (cron), and imported events count as yours, so they reach your followers too.
- **Colourways**: Settings → **Look** has ten colourways (Summer, the default; Autumn; and eight car-brand schemes), each with light and dark variants, plus an Auto / Light / Dark toggle. Saved in this browser only.
- **Reporting & moderation**: anyone can report someone else's happening. After 3 reports it's hidden from everyone except its author until an admin reviews it. The **first account created** on a Worker is the admin (plus any handles in the optional `ADMIN_HANDLES` variable). Admins get a **Reports** tab in Settings (dismiss, hide, delete). Authors can delete their own happenings any time.
- **Rate limits** on sign-in (per IP) and on searches, posts, follows, source checks and reports (per account).
- **Light and dark mode** follow the system setting.

### What the self-check understands

| Source | What it reads |
|---|---|
| iCal | `VEVENT`s with `TZID`, UTC or all-day times, Windows zone names, `EXDATE`, cancelled events skipped, and common repeats (`DAILY`, `WEEKLY` with `BYDAY`, `MONTHLY` by date or "2nd Tuesday", `YEARLY`) expanded a year ahead |
| RSS / Atom | Items that carry a real event date: `ev:startdate`, `xCal:dtstart`, CivicPlus `calendarEvent:EventDates`/`EventTimes`, Trumba, LiveWhale, or an "Event date:" line in the text. Plain news feeds (only `pubDate`) are rejected with a hint |
| JSON feed | FullCalendar-style event arrays (`title`, `start`, `end`, `allDay`, `rrule`, `duration`). Revize CMS calendar pages (`…/calendar.php`): the check finds the site's `/_assets_/plugins/revizeCalendar/calendar_data_handler.php` feed itself, including repeating meetings and skipped dates |
| Web page | schema.org `Event` in JSON-LD (including `@graph` and subtypes like `MusicEvent`), or microdata (schema.org or the older data-vocabulary.org, which Granicus govAccess city sites use on their event list pages). Paginated lists are followed through "Next page" (up to 6 pages). When a list has no place or description, the check reads each event's own details on the same site to fill them in (Granicus: the per-event iCal file `…/Calendar/Event/ICalendar?ID=…`, since its pages fill details in with scripts; otherwise the event page or a calendar file it links to): up to 15 pages per refresh, a few at a time, and each page is read once and remembered, so later refreshes only read pages for new events. If a site refuses its event pages (a block or challenge page instead of the event), the source stops after 3 tries, shows "This site doesn't allow automated access to its event pages", and asks again only once a day. The Worker identifies itself honestly as `HometownHappenings/<version>` and doesn't try to get around bot protection. If the page has no events but links to a calendar or feed, the check follows that link and uses it |
| Embedded calendar | When a page shows its calendar inside an embed (an `<iframe>`, or a Wix "Embed HTML" box, whose address the check reads from the page's Wix settings file on `siteassets.parastorage.com`), the check opens the embed instead |
| I'm Going Calendar | Pages that embed an I'm Going Calendar widget (`<div id="imgoingcalendar-wrapper" route="/<Hub>/events">`, common on visitor-bureau sites), or the calendar's own `imgoingcalendar.com/<Hub>/events` page. The check reads the hub's public event list (`api.imgoingcalendar.com/api/visitors/<Hub>/events`); events with several sessions a day show once per day |
| Linked event pages | A list page whose events are only links to their own pages: the check opens up to 12 same-site links below the list's address (a list at `/events/` → pages like `/events/<name>/`, or any `/event/<name>` / `/events/<name>` path) and keeps the ones whose page describes an event in JSON-LD or microdata. Each refresh reads them again |
| Sitemap of event pages | Script-built sites whose pages are empty without a browser: if the page has no events, the check tries the site's `/sitemap.xml` (or paste a sitemap address directly), takes the addresses of the form `/events/<name>` or `/event/<name>`, and reads each page's JSON-LD, nearest dates first. Addresses ending in a date (`…-2027-01-15`) are sorted by it, and past ones are skipped unread. 20 pages when added, then 12 new ones per refresh; pages already read are remembered, and events stay as long as their page is still listed |
| LibCal (library calendars) | Any `<name>.libcal.com` calendar page or widget, or a page that embeds one (including Wix "Embed HTML" boxes). The check uses the site's iCal feed (`/ical_subscribe.php?src=p&cid=<calendar>`). If one branch's name contains the town's name, only that branch is imported (`&cam=<branch>`); otherwise every branch is. To pick a branch yourself, paste the LibCal address with `?cam=<branch number>` (the numbers are in the branch filter on the library's LibCal calendar page) |

A source passes only if it yields at least one event that hasn't ended yet and starts within a year (same "ended" rule as the feed). When a refresh later fails, the source is marked **Failing**; after 10 failures in a row it's **Paused**. Upcoming imported events that disappear from the source are removed on the next refresh.

### AI reading (optional)

When a page loads fine but has no calendar format the check understands, the result offers **Try reading it with AI** (only if the Worker has the `AI` binding). The page's visible text goes to a Workers AI model, which lists the dated events it sees. You get a preview first and nothing is saved until you press **Looks right: add these events**. Guard rails: it never runs on a site that refused the Worker or showed a bot check; every title the model returns must appear in the page's own text, or it's dropped; the preview reading is reused when you add (no second charge); and on refresh the model only runs again if the page's text changed. Pages whose events are drawn in by a script have almost no text and are turned down, since the AI can't see those events either.

### Regional sources

Some calendars cover several towns (a county library system, a chamber of commerce). On the Sources page pick **＋ New region** in the town list, give it a name and state, and add the source there. Each imported event goes to the town its location names: any town in that state that someone has added to Hometown Happenings, matched as a whole word. Events that name no town stay in the region, which works as a catch-all and shows up in your town list like a town. When anyone adds a new town later, the region's matching events move to it straight away.

Venue names that don't contain a town (e.g. a branch library named after a person) can be sent to a town with the **Places** button on the source. That choice is kept per source and applies on every refresh.

### Accounts

Two ways to sign in. There is no end-to-end encryption, because happenings are meant to be seen by followers:

- **Token**: pick a handle and you get a 128-bit account token. Settings shows it so you can sign in on another device. The Worker only stores a SHA-256 fingerprint of it, so a lost token can't be recovered.
- **Google**: sign in with Google; first time, you pick a handle.

Either way, each device gets its own session token (stored hashed on the Worker). **Sign out everywhere** drops every session.

---

## File structure

```
hometown-happenings/
├── index.html          # App shell and dialogs
├── css/styles.css      # All styles
├── js/
│   ├── api.js          # Worker URL, session storage, fetch wrapper
│   └── app.js          # Views: happenings, towns, people, sources, settings
├── worker/
│   └── worker.js       # Cloudflare Worker: paste into the dashboard (creates its own tables)
└── README.md
```

---

## Setup (all in the Cloudflare dashboard)

Everything is done by clicking through [dash.cloudflare.com](https://dash.cloudflare.com). There's no SQL to run and no command line: the Worker creates its database tables the first time it's called.

### Everything you'll set, at a glance

| Where (Worker → Settings) | Type | Name | Value | Needed? |
|---|---|---|---|---|
| Bindings | D1 database | `DB` | the `hometown-happenings` database | **Required** |
| Variables and Secrets | Text | `ALLOWED_ORIGINS` | your site's origin, e.g. `https://<username>.github.io` | **Required** |
| Variables and Secrets | Text | `ADMIN_HANDLES` | extra admin handles, comma-separated | Optional (the first account is already admin) |
| Variables and Secrets | Text | `GOOGLE_CLIENT_ID` | your Google OAuth client ID | Optional (Google sign-in) |
| Bindings | Workers AI | `AI` | — | Optional (AI reading of pages no parser understands) |
| Variables and Secrets | Text | `WORKERS_AI_MODEL` | a model id, e.g. `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | Optional (otherwise picked automatically) |
| Triggers → Cron Triggers | Cron | — | `0 * * * *` (every hour) | Recommended (source refresh) |

**No KV namespace is needed.** Everything, including rate limits, lives in the one D1 database. No secrets are needed either: none of the values above are sensitive, so plain Text variables are fine.

### 1. Create the D1 database

1. **Storage & Databases → D1 SQL Database → Create**.
2. Name it `hometown-happenings` (any name works). Leave location on automatic. **Create**.
3. That's it. Leave it empty; don't run anything in its Console.

### 2. Create the Worker

1. **Compute (Workers) → Workers & Pages → Create → Create Worker** (start from "Hello World").
2. Name it, e.g. `hometown-worker`, and **Deploy**.
3. **Edit code**, delete the sample, paste all of `worker/worker.js`, **Deploy**.
4. Note the URL at the top, e.g. `https://hometown-worker.your-subdomain.workers.dev`.

### 3. Bind the database

1. Worker → **Settings → Bindings → Add binding → D1 database**.
2. Variable name **exactly** `DB`. Pick `hometown-happenings`. **Add Binding** (this redeploys).

### 3b. Turn on AI reading (optional)

1. Worker → **Settings → Bindings → Add binding → Workers AI**.
2. Variable name **exactly** `AI`. **Add Binding** (this redeploys).

That's all: no API key or secret. The free plan includes 10,000 Workers AI "neurons" a day; the Worker allows itself 14 page readings a day (shared by everyone) to stay inside that. The model is chosen automatically from Cloudflare's current list and saved; if Cloudflare retires it, the Worker switches to the next one by itself. To force a model, add a Text variable `WORKERS_AI_MODEL`.

### 4. Add variables

Worker → **Settings → Variables and Secrets → Add**, type **Text**, one per row of the table above:

- `ALLOWED_ORIGINS`: the site's origin only, no path and no trailing slash. For GitHub Pages that's `https://<username>.github.io`. Comma-separate extras, e.g. `https://<username>.github.io,http://localhost:8080` to also test locally.
- `ADMIN_HANDLES` (optional): you don't need this. The first account created is the admin automatically. Use it only to make *other* people admins too, e.g. `jamie,pat`. Admins see a **Reports** tab in Settings and can delete anyone's event.
- `GOOGLE_CLIENT_ID` (optional): create an OAuth client of type **Web application** in [Google Cloud Console](https://console.cloud.google.com/apis/credentials), and add your site's origin (e.g. `https://<username>.github.io`) to **Authorized JavaScript origins**. No redirect URIs.

**Deploy** after adding them.

### 5. Add the cron trigger

Worker → **Settings → Trigger Events → Add → Cron Triggers**, enter `0 * * * *`, **Add**. Each hourly run refreshes up to 4 sources (the free Workers plan allows about 50 outbound requests and database calls per run) that haven't been checked in 12 hours, and deletes events that ended more than 60 days ago. Without it, sources only update when someone presses **Refresh**.

### 6. Check it

Open `https://<your-worker-url>/ping` in a browser. You should see `{"ok":true,"app":"hometown-happenings",…}`. The database tables are created on the first real request (your first sign-up). If something's off, the app shows the Worker's error, e.g. *D1 database not bound* (step 3) or *Origin not allowed* (step 4).

### 7. Publish the site

1. Push this repo to GitHub, then repo **Settings → Pages** → deploy from `main`, root folder.
2. Open your site (e.g. `https://<username>.github.io/<repo>/`), paste your Worker URL, and create your account. The Worker URL is stored only in that browser; it isn't built into the code.

> **Sign up first, right after deploying.** The first account created becomes the admin, so create yours before sharing the site with anyone.

### Updating

**Site files:** `index.html` loads `css/styles.css?v=…` and `js/*.js?v=…`. Every release bumps that version, so always upload `index.html` along with changed CSS/JS, or browsers keep the old cached copies.


Paste the new `worker/worker.js` over the old one and **Deploy**. Bindings, variables and data stay. If a new version adds tables or columns, the Worker adds them itself on the next request.

## Data model

All in one D1 database. The `SCHEMA` list at the top of `worker/worker.js` defines the tables, and the Worker creates them itself (tracked by `SCHEMA_VERSION` in the `meta` table). Times are Unix milliseconds.

| Table | Purpose |
|---|---|
| `users` | handle (unique, case-insensitive), display name, Google `sub` or account-token fingerprint, `is_admin` (set on the first account) |
| `sessions` | one row per signed-in device, keyed by the session token's SHA-256 |
| `towns` | canonical towns: `slug` (`springfield-il-us`) is the dedupe key; optional IANA `timezone`; `kind` is `town` or `region` (a regional source's catch-all) |
| `user_towns` | towns on each user's list |
| `follows` | follower → followee (one-way) |
| `events` | town, author, optional `source_id` + `external_id` (for re-import upserts), times, `visibility` (`public`/`private`), `hidden` |
| `sources` | user-added URLs per town, with kind (`ical`, `rss`, `json`, `html`, `ai`), status, last result, failure count, and for AI sources a fingerprint of the page text |
| `source_places` | regional sources: venue name → town chosen with **Places** |
| `reports` | one per (event, reporter); open/resolved |
| `blocks` | blocker → blocked |
| `rate_limits` | fixed-window counters |
| `meta` | schema version, the chosen Workers AI model, and AI readings cached for a day |

**The feed rule:** an event shows in your list when its town is on your list **and** either you added it, or it's public, not hidden, and added by someone you follow whom you haven't blocked.

## Worker routes

All routes except `/`, `/ping` and `/auth/*` need `Authorization: Bearer <session>`.

| Method | Route | Description |
|---|---|---|
| `GET` | `/`, `/ping` | Health check |
| `GET` | `/auth/config` | Google client ID |
| `POST` | `/auth/token/register` | `{handle, displayName}` → account token + session |
| `POST` | `/auth/token/signin` | `{accountToken}` → session |
| `POST` | `/auth/google` | `{idToken, handle?, displayName?}` → session, or `{needsHandle}` |
| `POST` | `/auth/signout`, `/auth/signout-all` | End this / every session |
| `GET` `PATCH` `DELETE` | `/me` | Profile; change display name; delete account |
| `GET` | `/me/following`, `/me/followers` | Lists |
| `GET` | `/users/search?q=` | Look up by handle or name |
| `GET` | `/users/:handle` | Profile with follow state |
| `POST` `DELETE` | `/users/:handle/follow` | Follow / unfollow |
| `POST` `DELETE` | `/users/:handle/block` | Block / unblock |
| `GET` | `/towns/search?q=name[, ST]` | Find canonical towns |
| `GET` `POST` | `/me/towns` | My towns; add `{townId}` or `{name, region, timezone}` |
| `DELETE` | `/me/towns/:id` | Remove from my list |
| `GET` | `/feed?town=&from=&to=` | My list (default: now → 60 days) |
| `GET` | `/me/events` | My hand-entered upcoming events |
| `POST` | `/events` | Add a happening |
| `PATCH` `DELETE` | `/events/:id` | Edit / delete (author; admins can delete) |
| `POST` | `/events/:id/report` | `{reason, note}` |
| `POST` | `/sources/check` | Self-check only: `{url, townId}` → result |
| `POST` | `/sources` | Self-check, then save and import; `422` with the result if rejected |
| `GET` | `/me/sources` | My sources |
| `POST` | `/sources/:id/refresh` | Re-run now |
| `GET` | `/sources/:id/places` | Regional source: upcoming events per venue and the town each goes to |
| `PUT` | `/sources/:id/places` | `{place, townId}` sends a venue to a town (`townId: null` = automatic) |
| `DELETE` | `/sources/:id` | Remove (and its imported events) |
| `GET` | `/admin/reports` | Open reports (admins) |
| `POST` | `/admin/events/:id` | `{action: dismiss | hide | delete}` (admins) |

## Security notes

- CORS is locked to `ALLOWED_ORIGINS`.
- Source fetching only allows public `http(s)` hostnames on standard ports (no IP literals, `localhost` or `.local`), follows redirects, times out after 10 s and stops reading at 3 MB.
- Imported text is stored as plain text and HTML-escaped when shown; event links must be `http(s)`.
- Account tokens and session tokens are stored as SHA-256 fingerprints only.

## Not in v1 (ideas for later)

Follow requests / private accounts, email magic-link sign-in (needs an email provider), town geocoding (lat/long, nearby towns), per-event comments or RSVPs, scraping pages that don't publish structured events, and an iCal export of your own list.
