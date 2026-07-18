# Review → Roadmap

An evidence-first App Store review workbench for the interview assignment.
It collects US reviews or imports JSON/CSV, performs deterministic cleaning and
statistics, uses a language model for dynamic semantic analysis, and validates the
traceability chain from reviews to findings, requirements, and test cases.

## Current local run

The web application lives in `web/`.

```powershell
cd web
Copy-Item .env.example .env.local
# Add OPENAI_API_KEY to .env.local
pnpm install
pnpm dev
```

Open `http://localhost:3000`.

Without an API key, the app still collects, cleans, deduplicates, and describes real
reviews. It deliberately does not fabricate themes, PRD content, or test cases.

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
