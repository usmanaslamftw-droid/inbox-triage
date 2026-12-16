# Inbox Triage + NetworkRM

Two jobs from one Gmail connection: **morning inbox filtering** and a **relationship CRM** of everyone you talk to. Google Gemini does the triage and writes the relationship summaries.

**Live app:** https://inbox-triage-summary.apps.argus.hermessi.com/ (private)

## What it does

- **Inbox tab**: each run takes your latest 50 emails, and Gemini sorts them (action, reply, wait, FYI, noise) with urgency, due date, a next step and a one-line summary, and files each email into a tag folder — Priority, Lead, Internal, Recruitment, PR, Networking, Invoice, Personal, Spam — like your Gmail labels. Counts per tag sit at the top; rule-based fallbacks sort untriaged mail into the right folder.
- **Network tab**: every real person in your inbox, grouped by relationship type (clients, leads, sales, partners, internal, marketing…) with the most important first. Each person gets an AI-written relationship summary, a 0–100 relationship meter with reasons, importance stars, and a suggested next email you can copy or send directly from the app.
- **Process 50 older emails**: triages the next 50 older emails not seen yet, to build up history.
- Emails already triaged are stored and never sent to Gemini again, so repeat runs cost nothing.

## Setup (one-time)

1. **Gemini key**: get a free key at [Google AI Studio](https://aistudio.google.com/apikey). Set it as `GEMINI_API_KEY` (or paste it in Settings).
2. **Connect Gmail**: open **Settings** and connect (read + send — needed so you can send an approved draft from a contact). With `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` set, there is nothing to paste.
3. **Slack (optional)**: save an incoming webhook URL.
4. **Schedule (optional)**: pick a daily time.
5. **Dry run (optional)**: in Settings, "Send 30 test emails" sends the sample inbox from the assignment to your own account, so you can watch the triage, tags and Network fill up before real mail arrives.
5. **Dry run (optional)**: in Settings, "Send 30 test emails" sends the sample inbox from the assignment to your own account, so you can watch the triage, tags and Network fill up before real mail arrives.

## Run it

```bash
npm install
GEMINI_API_KEY=... PORT=8080 node server.js     # open http://localhost:8080
```

Optional env: `GEMINI_MODEL` (default `gemini-flash-lite-latest`), `DATA_DIR` (SQLite location).

## Files

| File | Purpose |
|---|---|
| `server.js` | Express server: Gmail OAuth + fetch, AI triage, Network CRM, Slack relay, daily scheduler, SQLite |
| `lib/ai.js` | Gemini calls: email triage (max 50 per request) and relationship summaries, with retries |
| `lib/summary.js` | Formats the morning summary |
| `lib/text.js` | Strips quoted replies before sending; parses senders |
| `public/index.html` | Dashboard: Inbox tab and Network tab |
| `public/settings.html` + `settings.js` | Settings: Gmail, Slack, Gemini key, schedule |

More detail: [docs/DESIGN.md](docs/DESIGN.md), [documentation/BRD.md](documentation/BRD.md), [documentation/PRD.md](documentation/PRD.md).
