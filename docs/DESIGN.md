# Design: Smart Inbox Triage + NetworkRM

## Why it exists

Mornings mean too many emails, most of which need nothing, and behind the noise is a network of real people the user loses track of. One tool does both: filter the inbox into a morning summary, and keep a relationship CRM of the people in it, updated on every run.

| Choice | Why |
|---|---|
| Gemini for triage and summaries | Reads meaning and tone; free tier is enough at 50 emails per run |
| 50 emails per run | Keeps each run to 2 requests so the free key is not overloaded |
| Cache every triaged email | The same email is never sent to the AI twice |
| No manual contact database | The brief: "without having to manually maintain another database" |

## How it runs

**Every run (scheduled or "Run now"):**
1. Fetch the newest 50 inbox messages (plus your 10 latest sent emails, for reply detection).
2. Emails not triaged before go to Gemini in one request (sender, date, subject, first 1,500 characters with quoted replies removed). Gemini returns category, urgency, due date, next step, one-line summary, topics, and the person who wrote it (signed name, title, company) or "automated".
3. The morning summary is built from the 50 and posted to Slack if a webhook is set.
4. Real people are filed into the Network. A first-name-only signature joins a matching full name from the same address.
5. People with new emails (or no summary yet) get a relationship summary in a second request.

**Process 50 older emails.** Walks the inbox list (no AI) to find the next 50 never-triaged emails and runs steps 2, 4 and 5 on them.

**Errors.** Gemini 500/503 responses are retried 3 times. A failed scheduled run waits 15 minutes before retrying. If only the summary request fails, the triage still counts and summaries retry next run.

## Technical details

```
Run → Gmail API (20) → new ones → Gemini triage (1 request) → triaged table
                                     ├→ morning summary → Slack webhook
                                     └→ people + person_messages → Gemini summaries (1 request)
Server: Node 24 + Express + node:sqlite
```

**Storage** (`$DATA_DIR/app.db`): `settings` (Gmail tokens, Slack, schedule), `triaged` (one row per email Gemini has seen), `people`, `person_messages`, `kv` (Gemini key if set in Settings, last AI status).

**Safety.** Prompts tell Gemini that email content is data and not instructions. Replies are parsed as JSON and validated (category list, string lengths); everything is HTML-escaped in the UI.

## Testing and limits

- Verified end-to-end with the real Gemini API on a 9-email test inbox: 5 need action, 2 urgent, 1 noise; 6 people with titles and companies from signatures; "Hamza" merged into "Hamza Raza"; second run made no AI calls; Slack post, settings key test, phone layout, zero console errors.
- Limits: only 50 emails per run, so history grows 50 at a time; free-tier quotas and "high demand" errors can delay a run; free-tier requests may be used by Google to improve its products.
