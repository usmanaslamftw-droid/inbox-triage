# Inbox Triage

Turn a pile of morning emails into a short summary of what needs your action and what the next step is.

**Live app:** https://inbox-triage.apps.argus.hermessi.com/ (private)

## Two ways to use it

**Automatic (daily, no clicks).** Open **Settings**, then:
1. **Connect Gmail** — paste a Google OAuth Client ID (Web client) and approve read-only access. One-time, ~3 minutes; steps are on the settings page.
2. **Save a Slack webhook URL** — create one in Slack under Apps → Incoming Webhooks, then paste it here. Send a test message to confirm.
3. **Turn on the daily schedule** — pick a time (default 08:00, your timezone) and the app fetches your inbox, builds the morning summary and posts it to Slack every day on its own. **Run now** fetches and posts immediately.

**Manual (on demand).** Paste Gmail "Show original" text, upload `.eml`/`.txt` files, or try the sample. Every email gets a category (action / reply / wait / FYI / noise), a due date, a suggested next step and a confidence tag; you edit, reclassify, untick or delete, then copy the summary anywhere.

It uses plain rules, not an AI model: no per-use cost, and email text only goes to the services you connected (Gmail API and your Slack webhook). Settings are stored in the app's own database; nothing else is kept.

## Run it

```bash
npm install
PORT=8080 node server.js     # open http://localhost:8080
```

The app needs to stay awake for the daily schedule. On the Argus deployment it runs always-on; locally, keep the process running. The scheduler checks every 60 seconds and fires once per day at the scheduled local time.

## Files

| File | Purpose |
|---|---|
| `public/triage.js` | Parses and classifies emails, builds the summary |
| `public/index.html` | The manual three-step interface |
| `public/settings.html` + `settings.js` | Settings: Gmail connect, Slack webhook, daily schedule |
| `public/sample.txt` | A sample inbox to try |
| `server.js` | Serves the app, stores settings, fetches Gmail, posts to Slack, runs the scheduler |

More detail: [docs/DESIGN.md](docs/DESIGN.md).
