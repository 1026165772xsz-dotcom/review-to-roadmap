# Project instructions

## Product goal

Build a locally runnable, app-agnostic review-to-product-planning web application.
It must accept a valid US App Store URL or documented JSON/CSV review data plus
an analysis goal, then produce an evidence-grounded analysis, release plan, PRD,
test cases, and a complete traceability report.

## Non-negotiable rules

- Never invent reviews, counts, versions, evidence, model output, or collection success.
- Treat the US storefront as the required review territory.
- Keep raw, cleaned, deduplicated, and model-derived data visibly distinct.
- Every finding must cite review IDs or excerpts, support count, confidence or
  uncertainty, and meaningful contradictory evidence.
- Every requirement must trace to findings and source reviews.
- Every test case must trace to requirements and source reviews.
- Unsupported conclusions must be removed, revised, or explicitly marked as hypotheses.
- Semantic themes and findings must be model-driven at runtime; fixed keywords may
  assist validation but must not be the sole semantic method.
- Deterministic code owns URL validation, normalization, deduplication, statistics,
  schema validation, traceability validation, retries, and safety checks.
- Model output must use a strict structured schema and must be validated before use.
- Secrets come only from environment variables. Commit `.env.example`, never `.env`.
- The application must remain useful when collection or model calls fail: show the
  failure, allow JSON/CSV import, and provide clearly labeled cached sample output.
- Do not hardcode categories, findings, requirements, or test cases for the example app.

## Engineering workflow

- Work in small, reviewable increments and preserve meaningful Git history.
- Before editing, inspect existing files and `git status`.
- After each change, run the narrowest relevant tests, then the full verification
  suite when a milestone is complete.
- Report what changed, verification evidence, remaining limitations, and the next
  recommended step.
- Prefer accessible UI, explicit loading/error/empty states, and responsive layouts.

## Initial architecture direction

- One TypeScript web application using Next.js.
- Server-side pipeline stages with persisted run artifacts.
- SQLite for local runs; repository abstractions should keep storage replaceable.
- OpenAI Responses API with structured output for semantic stages, isolated behind
  a provider interface so compatible providers or test doubles can be added.
- Apple US customer-review RSS feed as the public collection adapter, with rate
  limiting, pagination caps, provenance, and transparent documentation that the
  official App Store Connect customer-review API is authenticated and intended for
  a developer's own apps.
- JSON and CSV import adapters share one normalized review schema.

