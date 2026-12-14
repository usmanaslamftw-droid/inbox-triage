# Product Requirements Document — Inbox Triage + NetworkRM

## 1. Summary
A Gmail-connected web app with two tabs: **Inbox** (daily morning summary, optional Slack post) and **Network** (relationship CRM). Google Gemini triages the emails and writes the relationship summaries.

## 2. User flows

**Setup (once):**
1. Gemini API key set in the app configuration or Settings.
2. Settings → connect Gmail (OAuth, read-only).
3. Optional: Slack webhook; daily time.

**Daily (automatic):**
- Fetch the newest 20 inbox messages.
- New ones → Gemini triage (one request) → morning summary → Slack if configured.
- Real people → Network; changed people → Gemini relationship summaries (one request).
- "Run now" does the same on demand.

**Network browsing:**
- People sorted by last contact; search by name, email, company, title or summary.
- Open a person: AI summary, title/company, last contact, counts, topics, recent chats, crucial emails with next steps.
- "Process 20 older emails" triages the next 20 unseen older emails.

## 3. Functional requirements

| # | Requirement |
|---|---|
| F1 | Gmail OAuth connect/disconnect with automatic token refresh |
| F2 | Fetch at most 20 inbox messages per run |
| F3 | Gemini triage per email: category (action/reply/wait/fyi/noise), urgent, due, next step, one-line summary, topics, author (signed name, title, company) or automated |
| F4 | Cache triage results by Gmail message id; never send an email to Gemini twice |
| F5 | Morning summary from the 20 emails; post to Slack on schedule or via "Run now" |
| F6 | Network: skip automated mail; file each email under its author; merge first-name-only signatures into a matching full name from the same address |
| F7 | Gemini relationship summary (2–4 sentences) for people with new emails or no summary |
| F8 | Person detail: recent chats, crucial emails with next steps |
| F9 | "Process 20 older emails" with progress polling |
| F10 | Settings: Gemini key status and test, Gmail, Slack, schedule |

## 4. Non-functional requirements
- **Cost:** Gemini free tier; at most 2 AI requests per run.
- **Reliability:** retries on Gemini 500/503; failed scheduled run waits 15 minutes before retrying; summary failure does not fail the run.
- **Privacy:** only sender, date, subject and first 1,500 characters (quoted replies removed) go to Gemini.
- **Safety:** email treated as data in prompts; AI output validated; UI escapes all text.
- **Portability:** Node 24, Express, node:sqlite.

## 5. Acceptance criteria
- [ ] Run on a 9-email test inbox: actionable emails listed with next steps, urgent ones flagged, notifications marked noise
- [ ] Network lists real people only, with titles/companies from signatures and an AI summary each
- [ ] "Hamza" merges into "Hamza Raza"
- [ ] Second run with no new mail makes no AI calls
- [ ] Slack post succeeds with a webhook
- [ ] Settings shows key status; Test key succeeds
- [ ] Works on a phone-sized screen with zero console errors
