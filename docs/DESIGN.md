# Design: Smart Inbox Triage + NetworkRM

## Why it exists

Mornings mean too many emails, most of which need nothing — and behind the noise is a network of real people the user loses track of. One tool does both: filter the inbox into a morning summary, and keep a relationship CRM of the people in it, updated on every run.

| Left out | Why |
|---|---|
| AI by default | Optional only: rules work with no key; a free Gemini key upgrades the relationship summaries |
| Manual contact database | The brief: "without having to manually maintain another database" |
| Paste/upload flow | Removed — the app requires the Gmail connection |
| Calendar/CRM linkups | Out of scope — the summary and contact list are the product |

## How it runs

**Setup (once, in Settings).** Connect Gmail via OAuth PKCE (no secret), optionally add a Slack webhook and a daily time.

**Every run (scheduled or "Run now"):**
1. Fetch the newest 100 inbox messages.
2. The newest 25 build the **morning summary** (rules-based triage → categories, due dates, next steps). Posted to Slack if a webhook is set.
3. All 100 feed the **Network CRM**: real people (noise senders filtered out) get a contact record with last contact, email count, topic tags, recent chats, and crucial emails (action/reply items with their next step).
4. If a Gemini key is set, people whose emails changed get an AI-written summary: up to 12 people per request, 8 recent emails each (subject + first 400 characters), max 3 requests per run. Errors and free-tier limits stop the AI step and keep the rules summary.

**Deep scan.** "Scan more of my inbox" fetches up to 1000 messages in the background and ingests them the same way, so older relationships appear too.

## Technical details

```
Run → Gmail API (100 msgs) → triage (newest 25) → morning summary → Slack webhook
                            └→ CRM ingest (all 100) → contacts + messages → SQLite
Deep scan → Gmail API (≤1000, background) → same ingest, deduped by message id
                            └→ (optional) Gemini API → AI relationship summaries
Server: Node + Express + node:sqlite; AI is optional (Gemini free tier)
```

**Storage** (`$DATA_DIR/app.db`): `settings` (Gmail tokens, Slack webhook, schedule), `contacts` (aggregated per email), `contact_messages` (each ingested message with date, subject, snippet, category, next step, crucial flag). Message ids are unique, so re-runs never duplicate.

**Classification** (`public/triage.js`, shared by the summary and the CRM): categories action/reply/wait/fyi/noise; urgency and due-date extraction; noise regex catches no-reply, newsletters, invoices, social. Noise messages never become contacts.

**Scheduler.** Every 60 seconds, if the daily time has passed in the configured timezone and the day has not been marked done, it runs. A failed run records the error and retries; the day only counts as done after a successful post.

## Testing and limits

- Verified end-to-end against mocks: connect → run → summary + 6 relationships built, noise excluded, crucial emails carry next steps; deep scan adds history and never duplicates; search, phone-sized screens, zero console errors.
- Limits: contacts come from what the fetch window contains (100 per run, up to 1000 via scan); topics are keyword frequencies, not perfect context; Gmail OAuth needs a Client ID from Google Cloud Console (one-time).
