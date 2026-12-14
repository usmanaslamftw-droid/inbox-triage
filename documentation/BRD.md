# Business Requirements Document — Inbox Triage + NetworkRM

## 1. Problem
Two related pains, one inbox:
1. Morning mail is overwhelming. Most emails need nothing, and the few that need action get buried.
2. Professional contacts and past conversations are scattered across old emails. It is hard to remember who someone is, what was discussed, or when you last connected, and nobody wants to maintain another database.

## 2. Goal
From one Gmail connection: a daily, filtered morning summary (what needs action, with the next step) **and** a relationship CRM (NetworkRM) of the people you talk to, with an AI-written summary of each relationship, updated automatically on every run.

## 3. Users
- **Primary:** anyone whose inbox is hard to manage in the mornings and wants to stay connected with their network.
- **Secondary:** the Slack channel that receives the daily summary.

## 4. Value
- Morning inbox time becomes one summary; noise is filtered, nothing is deleted.
- AI reads meaning, not keywords, so requests, urgency and next steps are picked up reliably.
- People are identified by the name they sign with, so shared or test addresses still give separate contacts.
- Relationships are described in plain sentences, rebuilt automatically from email.
- Free to run on Gemini's free tier.

## 5. Success metrics
- Actionable emails appear in the morning summary with a next step.
- Real people appear in Network with an AI summary, last contact, topics, recent chats and crucial emails.
- Automated senders never become contacts.
- A run uses at most 2 AI requests; repeat runs with no new mail use none.

## 6. Constraints
- Gemini API key required (free tier); at most 20 emails per run.
- Gmail-only, read-only.
- Email text goes only to the Gmail API, Google's Gemini API and the user's own Slack webhook.
- Settings and CRM data live in the app's own database.

## 7. Out of scope
- Sending or replying to email; deleting or archiving.
- Calendar/CRM integrations.
- Manual contact editing.

## 8. Risks
| Risk | Mitigation |
|---|---|
| AI misclassifies an email | Next step and one-line summary shown for review; nothing is deleted |
| Free-tier limit or "high demand" errors | 20-email cap, cached results, retries, 15-minute wait before a scheduled retry |
| Email text sent to Google AI | Quoted replies stripped; first 1,500 characters only; stated in Settings |
| Instructions hidden inside an email | Prompt treats email as data; output validated as JSON |
| Gmail token expires | Server-side refresh token, automatic refresh |
| Slack webhook fails | Run records the error and retries |
