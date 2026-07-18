# Review → Roadmap

An evidence-first App Store review workbench for the interview assignment.
It collects US reviews or imports JSON/CSV, performs deterministic cleaning and
statistics, uses a language model for dynamic semantic analysis, and validates the
traceability chain from reviews to findings, requirements, and test cases.

The interface is organized as an enterprise evidence workspace rather than a static
report. Reviewers can inspect raw and cleaned datasets separately, open the source
reviews behind any theme/finding/requirement/test, compare supporting and contradictory
feedback, review uncertainty and data limits, inspect requirements by release, and
audit deterministic validation and revision actions.

## Current local run

The web application lives in `web/`.

```powershell
cd web
Copy-Item .env.example .env.local
# Add AI_API_KEY to .env.local
pnpm install
pnpm dev
```

Open `http://localhost:3000`.

Without an API key, the app still collects, cleans, deduplicates, and describes real
reviews. It deliberately does not fabricate themes, PRD content, or test cases.

For this project's Chatbox relay configuration, use the local masked-input helper:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\configure-openai-key.ps1
```

The helper saves the user-supplied provider name, Base URL, model ID and key only to
`web/.env.local`, which Git ignores. Never paste a key into a Codex prompt, ordinary
PowerShell command, source file, screenshot, issue, or commit.

The model adapter supports the official OpenAI Responses API and OpenAI-compatible
Chat Completions providers. For compatible providers it first requests strict JSON
Schema output, then retries with JSON Object mode only when the provider rejects the
schema option. Provider compatibility and model availability must be verified with a
real run; a relay's homepage alone is not evidence that a particular model works.

The configured Chatbox relay was verified on 2026-07-18. Its `/v1/models` response
listed `[L]gemini-3.5-flash`; the unprefixed `gemini-3.5-flash` returned
`model_not_found`. Provider-specific prefixes may change, so query the provider's
model list again when a previously working ID fails.

## Offline sample

[`web/samples/cached-analysis-workout-women-us.json`](web/samples/cached-analysis-workout-women-us.json)
is a clearly labeled cache of a successful real run against 50 US App Store reviews.
It contains the raw and cleaned reviews, dynamic themes, findings, requirements, PRD,
test cases, provider/model metadata, and validation results. It is only for offline
demonstration; the application still performs live collection and model analysis for
unseen links, imported datasets, and new goals when network/model access is available.
The same validated sample is available inside the UI through **查看已验证样例**.

## Import format

JSON may be an array or `{ "reviews": [...] }`. CSV uses the same column names.

Required fields:

- `review_id`
- `rating` (integer 1–5)
- `title` or `body`
- `date` (ISO-compatible date)

Optional fields:

- `version`
- `author`
- `territory`
- `source_url`

See [the project plan](docs/PROJECT_PLAN.md) for the architecture, pipeline,
limitations, milestones, and definition of done.
