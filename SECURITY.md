# Security

CrisisSense is a **decision-support prototype, not a real emergency service**. In an emergency call 112.

## Reporting a problem
Please open a GitHub issue titled "Security:" with steps to reproduce. Do not include real personal data or API keys in the issue.

## Threat model and controls

| Threat | Control | Where |
|---|---|---|
| API key leak | Key read only on the server from `GEMINI_API_KEY`; never sent to the browser, never logged. `.env` is git-ignored; CI fails if a `.env` file or a Gemini-style key (`AIza…`, `AQ.…`) is committed. | `server/src/triage/llm.ts`, `.gitignore`, `.github/workflows/ci.yml` |
| Prompt injection in citizen messages | Messages are wrapped in `<message id>` tags and treated as data in every prompt; a deterministic scanner flags "ignore previous instructions", role/system spoofing and key-extraction attempts before the AI sees them; flagged items can never be raised to Critical by their own instructions. | `server/src/security/injectionScanner.ts`, `prompts/*.md`, `server/src/agents/priorityRules.ts` |
| Hallucinated facts | Zod-validated JSON output; grounding check removes any location, people count or injury that is not in the original text; the map plots only gazetteer places confirmed by an operator. | `server/src/triage/groundCheck.ts`, `server/src/triage/schema.ts`, `client/src/components/VerifiedMap.tsx` |
| XSS | React text rendering only; a test fails the build if `dangerouslySetInnerHTML` appears; map tooltips are built with text APIs; strict Content-Security-Policy (`script-src 'self'`, no `unsafe-inline`). | `tests/noDangerousHtml.test.ts`, `vercel.json` |
| Personal data | Phone numbers, emails, UPI IDs, Aadhaar-like numbers and URLs are masked before the AI call and before display; logs never contain message text. | `server/src/security/pii.ts` |
| Hidden / spoofed characters | Unicode NFC normalisation; zero-width and bidi control characters removed. | `server/src/security/sanitize.ts` |
| Abuse / cost | Rate limit 20 requests per minute per IP; 100 kB body limit; max 50 messages of 1000 chars; per-model 60 s cooldown on 429 and 20 s cooldown on 503/timeout; circuit breaker and 15-minute cache. | `server/src/app.ts`, `server/src/triage/llm.ts`, `server/src/triage/circuitBreaker.ts` |
| Unsafe automation | No dispatch action exists. Planner output is labelled "Suggested, not dispatched" and every AI decision can be confirmed, edited or rejected by the operator. | `client/src/components/IncidentCard.tsx` |
| Security headers | helmet on the API; CSP, HSTS, `nosniff`, `frame-ancestors 'none'`, restricted Permissions-Policy (microphone only for voice input on this origin). | `server/src/app.ts`, `vercel.json` |

## Data handling
- No database: reports live only in the operator's browser tab and in a short in-memory server cache (15 minutes).
- Voice input is converted to text by the browser's speech service; nothing reaches CrisisSense until the operator presses Triage.
- All test and demo messages in this repository are invented. Phone numbers in the demo use the fake range 9000000xxx.
