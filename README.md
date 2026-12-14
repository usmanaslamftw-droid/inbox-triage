# Inbox Triage + NetworkRM

Two jobs from one Gmail connection: **morning inbox filtering** and a **relationship CRM** of everyone you talk to.

**Live app:** https://inbox-triage-summary.apps.argus.hermessi.com/ (private)

## What it does

- **Inbox tab** — the latest morning summary: which emails need your action, with a next step each. Posted to Slack daily on a schedule if you set one.
- **Network tab** — every real person in your inbox (newsletters and automated senders are filtered out). People are grouped by the name they sign with at the bottom of the email ("Thanks, Sarah Malik"), falling back to the sender name, so one address used by several people still gives separate contacts. Each person gets a short written summary of the likely relationship (written by Google Gemini if you add a free key, otherwise by built-in rules), plus last contact, email count, topic tags, recent chats, and the crucial emails for reference.
- **Scan more of my inbox** — pulls deeper history (up to 1000 messages) so older relationships show up too.
- Both views update automatically every time the inbox is fetched (daily run or "Run now").

## Setup (one-time, ~3 minutes)

1. **Connect Gmail** — open **Settings**, paste a Google OAuth Client ID (Web client) and approve read-only access. Steps are on the settings page.
2. **Slack (optional)** — save an incoming webhook URL to have the morning summary posted automatically.
3. **Schedule (optional)** — pick a time; the report runs on its own every day.
4. **AI summaries (optional)** — paste a free Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey). Each run writes AI summaries for people whose emails changed (max 3 requests per run); on any error or limit the rules summary stays.

Optional: set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` as environment variables and the Client ID/secret fields disappear; Connect works straight away and survives redeploys. `GEMINI_API_KEY` (and optionally `GEMINI_MODEL`, default `gemini-flash-lite-latest`) does the same for AI summaries.

There is no paste flow anymore — the app requires the Gmail connection.

## Run it

```bash
npm install
PORT=8080 node server.js     # open http://localhost:8080
```

The app needs to stay awake for the daily schedule; the Argus deployment runs always-on.

## Files

| File | Purpose |
|---|---|
| `server.js` | Express server: Gmail OAuth + fetch, triage, CRM ingest, Slack relay, daily scheduler, SQLite storage |
| `public/triage.js` | Rules-based email classification and summary builder (shared by server) |
| `lib/people.js` | Sign-off name/title/company extraction and the rule-based relationship summary |
| `lib/ai.js` | Optional Gemini relationship summaries (batched, capped per run) |
| `public/index.html` | Dashboard: Inbox tab and Network (CRM) tab |
| `public/settings.html` + `settings.js` | Settings: Gmail, Slack, AI key, schedule |

More detail: [docs/DESIGN.md](docs/DESIGN.md) and [documentation/BRD.md](documentation/BRD.md), [documentation/PRD.md](documentation/PRD.md).
