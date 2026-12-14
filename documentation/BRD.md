# Business Requirements Document — Smart Inbox Triage

## 1. Problem
Morning inboxes are overloaded: most emails need nothing, and the few that need action get buried among newsletters, alerts, and FYIs.

## 2. Goal
Each morning, show only the emails that need the user's action, with a suggested next step, and deliver that summary to Slack automatically.

## 3. Users
- **Primary:** anyone whose inbox is "becoming impossible to manage in the mornings".
- **Secondary:** the team channel that receives the daily summary.

## 4. Value
- Cuts morning inbox time from scrolling to reading one summary.
- Reduces noise: newsletters, invoices, automated alerts are filtered out.
- No per-email AI cost; deterministic and predictable.

## 5. Success metrics
- Every actionable email appears in the morning summary.
- The daily report posts to Slack automatically with zero clicks.
- Non-actionable email is compressed or hidden, never deleted.

## 6. Constraints
- No AI model or API keys — rules-based triage, no per-use cost.
- Email text is only sent to the two services the user connects: Gmail API and the Slack webhook.
- Settings live in the app's own database; a human reviews anything before it matters.

## 7. Out of scope
- Sending or replying to email.
- Calendar/CRM integrations.
- Deleting or archiving emails.
- Per-email AI summarization.

## 8. Risks
| Risk | Mitigation |
|---|---|
| Rules misclassify an email | Confidence tags + review step; category can be changed |
| Gmail token expires | Server-side refresh token, automatic refresh |
| Slack webhook fails | Run records the error and retries until posted |
| Credentials lost on redeploy | Stored in /data; reconnect is a one-click flow |
