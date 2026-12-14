# Product Requirements Document — Smart Inbox Triage

## 1. Summary
A web tool that turns a pile of morning emails into a short, reviewed summary of what needs action and what the next step is — automatically, daily, to Slack.

## 2. User flows

**Automatic (primary):**
1. **Settings (once):** connect Gmail (read-only OAuth, no secret), save a Slack webhook, pick a time.
2. **Daily:** the server fetches the newest 25 inbox emails, runs triage rules, builds the summary, posts it to Slack. No clicks.

**Manual (on demand):**
1. Paste Gmail "Show original" text, upload `.eml`/`.txt`, or load the sample.
2. Review categories, due dates, next steps; edit, untick, or delete.
3. Copy the morning summary anywhere.

## 3. Functional requirements

| # | Requirement |
|---|---|
| F1 | Parse pasted emails, .eml files, or Gmail API messages into sender/subject/body |
| F2 | Classify each email: action / reply / wait / FYI / noise |
| F3 | Extract due dates and urgency; generate a next step per email |
| F4 | Review UI: change category, edit next step, include/untick, delete |
| F5 | Build a plain-text morning summary; only actionable items listed with next steps |
| F6 | Settings page: Gmail connect/disconnect, Slack webhook + test message, daily time + timezone, enable toggle |
| F7 | Server scheduler: run once per day at the configured local time; retry until a successful post |
| F8 | "Run now" button for immediate fetch + post; last report visible in Settings |

## 4. Non-functional requirements
- **Cost:** free — no AI model, no per-email charge.
- **Privacy:** email text goes only to Gmail API and the user's Slack webhook; tokens stored encrypted-free in the app's SQLite DB.
- **Reliability:** always-on deployment so the scheduler never sleeps; errors recorded in Settings.
- **Portability:** runs on Node 24, no build step, single dependency (Express).

## 5. Acceptance criteria
- [ ] 10-email sample: 3 need action, 1 urgent, 4 noise
- [ ] Gmail connect → load inbox → triage → summary end-to-end
- [ ] Daily scheduler fires by itself at the set time (verified with local mocks)
- [ ] Slack test message posts; webhook validation rejects non-Slack URLs
- [ ] Works on a phone-sized screen, zero console errors
