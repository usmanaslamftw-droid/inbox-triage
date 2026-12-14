# Design: Smart Inbox Triage

## Why it exists

Mornings mean too many emails, most of which need nothing. This tool answers one question fast: *which emails need my action, and what is the next step?* Everything else is compressed to a line or hidden.

The brief said "lightweight process", so it does one job: email text in, a reviewed morning summary out.

| Left out | Why |
|---|---|
| AI model | Costs per email, needs keys, sends mail content to a third party |
| Gmail integration / accounts | Paste or import an export; nothing is stored |
| Calendar/CRM linkup | Out of scope — a person checks the summary |
| Scheduling | The client opens it each morning |

## How it runs

**Automatic daily mode (the main flow).** One-time setup in Settings: paste a Google OAuth Client ID and connect Gmail (read-only), save a Slack incoming webhook URL, and pick a time. From then on a scheduler in the server checks every 60 seconds and, once per day at the chosen time, fetches the newest 25 inbox emails, runs the same triage rules, builds the morning summary and posts it to Slack — no clicks. "Run now" does the same on demand, and the last report stays visible in Settings.

**Manual mode (on demand).** Paste Gmail "Show original" text, upload `.eml`/`.txt` files, or paste plain blocks. All parsing happens in the browser.
1. **Review triage.** Each email gets a category — action, reply, wait, FYI, noise — plus a due date, a suggested next step, and a confidence tag. The reviewer can reclassify, edit the next step, untick or delete.
2. **Morning summary.** A plain-text summary lists only what needs action, with a next step per email; everything else is compressed. Copy it anywhere — email, Slack, notes.

Example:

> Sarah: can you review the Q4 deck and approve it by Friday?

becomes `• Sarah Malik — Please review the Q4 deck before Friday → Do: Review the Q4 deck by Friday — urgent`.

## Technical details

```
Manual:  Browser: input → triage.js (rules) → review → summary (copy)
Auto:    Server scheduler → Gmail API → triage.js → buildMorningSummary → Slack webhook
Server (Node + Express + node:sqlite): serves pages, settings API, Gmail OAuth + fetch, Slack relay, scheduler
```

**Sources.** Paste text, upload files, **or connect Gmail in Settings**: the server runs Google's OAuth PKCE flow (no client secret needed), stores the refresh token in its SQLite database (`$DATA_DIR/app.db`), and reads the inbox through the Gmail API. The token refreshes automatically. Text from a live inbox is converted to the same shape as pasted exports, so triage behaves identically.

**Settings storage.** Everything lives in one SQLite row: Gmail tokens, Slack webhook, schedule time, timezone, and the last run's status and summary. The app's runtime keeps `$DATA_DIR` across restarts, so the settings survive redeploys. The API masks the Slack URL and never returns tokens to the browser.

**Scheduler.** Every 60 seconds the server checks whether the daily time has passed in the configured timezone and no run happened today; if so it runs the job. The deployment is always-on so the container does not sleep. A failed run (Gmail disconnected, Slack down) is recorded in Settings instead of crashing.

**Parsing** (`public/triage.js`). Splits pasted text on `From:` lines (Gmail "Show original", .eml, mbox-style) and falls back to blank-line blocks. Extracts sender name/email, subject, date, body.

**Classification.** Rules decide category and confidence:

| Category | Signals |
|---|---|
| noise | no-reply/newsletter/automated senders, unsubscribe or "don't reply" text, invoice/digest subjects |
| action | "please review/approve/send/confirm", "action required", "waiting on you", deadlines |
| reply | "quick question", "let me know", "what do you think", short messages ending in "?" |
| wait | "I'll get back to you", "once I have…", "keep you posted" |
| fyi | "FYI", meeting notes, "here are", "attached" |

Urgency flags ("asap", "urgent", "by Friday", "end of day") raise an email into the "needs your action" section; a due date is extracted into its own field. The next step is generated from the category and the task phrase.

**Why rules, not a model:** deterministic, free, no keys, and email text never leaves the machine. The review step catches misses.

## Testing and limits

- Tested end-to-end against a local mock of Google and Slack: connect Gmail → save webhook → save schedule → "run now" posts; the 60-second scheduler fired on its own. Paste flow and phone-sized screens still pass with zero console errors.
- Sample of 10 emails: 3 need action, 1 urgent, 4 noise — the rest compressed.
- Not a perfect classifier: indirect phrasing ("it would be great if…") can land in FYI. That is what the review step is for.
