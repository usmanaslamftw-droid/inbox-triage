# Inbox Triage

Turn a pile of morning emails into a short summary of what needs your action and what the next step is.

**Live app:** https://inbox-triage.apps.argus.hermessi.com/ (private)

## How to use

1. **Add emails** — paste Gmail "Show original" text, upload `.eml`/`.txt` files, or **connect your Gmail** and load your recent inbox (one-time setup: create a Web client in Google Cloud Console and paste its Client ID — see the in-app steps).
2. **Review triage** — every email gets a category (action / reply / wait / FYI / noise), a due date, a suggested next step and a confidence tag. Edit, reclassify, untick or delete before continuing.
3. **Build morning summary** — only the emails that need you appear in the "Needs your action" section; the rest are compressed to a line. Copy it anywhere.

It uses plain rules, not an AI model: no API keys, no per-use cost, and your email text never leaves the browser. Nothing is stored.

## Run it

```bash
npm install
PORT=8080 node server.js     # open http://localhost:8080
```

## Files

| File | Purpose |
|---|---|
| `public/triage.js` | Parses and classifies emails, builds the summary |
| `public/index.html` | The three-step interface |
| `public/sample.txt` | A sample inbox to try |
| `public/gmail.js` | Gmail OAuth (PKCE) and inbox fetching |
| `server.js` | Serves the app and the OAuth callback |

More detail: [docs/DESIGN.md](docs/DESIGN.md).
