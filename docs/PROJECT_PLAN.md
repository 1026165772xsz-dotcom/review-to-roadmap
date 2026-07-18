# Review-to-PRD Workbench

## Outcome

A reviewer can paste an unseen US App Store URL or import compatible JSON/CSV,
describe an analysis goal, click **Start**, watch every stage run, and inspect a
traceable chain:

`raw review -> cleaned review -> theme -> finding -> requirement -> test case`

The system distinguishes deterministic facts from model-generated interpretation,
surfaces uncertainty and contradictions, and never silently fabricates missing data.

## Recommended stack

- Next.js + TypeScript: one repository and one local start command.
- Tailwind CSS plus accessible component primitives: fast, polished UI iteration.
- SQLite + Drizzle ORM: reproducible local persistence without external services.
- Zod: validation for imports, pipeline artifacts, API inputs, and model outputs.
- A provider adapter supporting OpenAI Responses and OpenAI-compatible Chat
  Completions: runtime semantic theme discovery, finding synthesis, PRD, and
  test-case drafting through structured outputs.
- Vitest + Testing Library + Playwright: unit, component, and end-to-end coverage.

This stack is a starting decision, not a product constraint. Provider, collector,
and storage logic must stay behind interfaces.

## Data-source decision

### Public third-party app reviews

Use Apple's public iTunes customer-review RSS JSON feed for the US and China
storefront adapters:

`https://itunes.apple.com/{storefront}/rss/customerreviews/page={page}/id={appId}/sortby=mostrecent/json`

The feed was manually verified for example app `839285684` on 2026-07-18. It returns
review ID, author, update time, rating, app version, title, body, vote counts, and
pagination links. Collection must:

- infer and record storefront from `/us/` or `/cn/` in the supplied App Store link;
- use a conservative page cap and delay;
- accept a review-count limit and inclusive date range, then continue pagination
  until the count is met, the feed passes the range start, or the page cap is hit;
- stop on empty/repeated pages;
- retry transient errors with backoff;
- preserve the source URL and collection timestamp;
- report partial collection and feed limitations;
- cache a labeled sample for offline demonstration.

Apple's documented App Store Connect customer-review API supports filtering and up
to 200 results per request, but it requires authorization and is described for
reviews of apps owned by the API user. It is therefore not the default adapter for
this third-party example.

### Imported reviews

Support documented UTF-8 JSON and CSV. Required semantic fields are:

- `rating`
- at least one of `title` or `body`
- `date`

Optional fields include `review_id`, `version`, `author`, `territory`, `language`,
`source_url`, and vote counts. A missing ID receives a deterministic local import ID.
Import validation reports the invalid row and rejects the batch so malformed data is
never silently discarded.

## Pipeline stages

1. **Scope**
   - Validate URL/import and goal.
   - Extract a numeric app ID or resolve a search-results link, then infer `us`/`cn`
     from the URL path. The assignment example remains fixed to `us`.
   - Choose a 1–500 review limit, inclusive date range, and limitations.
2. **Collect**
   - Fetch RSS pages or parse import.
   - Save immutable raw artifact and provenance.
3. **Clean**
   - Normalize strings, dates, ratings, versions, and language metadata.
   - Remove exact duplicates by review ID.
   - Flag near duplicates using normalized text similarity; retain an audit log.
4. **Describe**
   - Deterministic counts, rating distribution, version/date coverage, language
     distribution, missingness, and collection completeness.
5. **Discover**
   - Model proposes data-driven themes with descriptions and review assignments.
   - No app-specific category list is supplied.
6. **Analyze**
   - Model synthesizes findings from cited reviews.
   - Code recomputes support counts and rating/version statistics.
   - Contradictory evidence and uncertainty are explicit.
7. **Plan**
   - Model drafts prioritized requirements and one or more releases.
   - Each requirement references finding IDs; code validates the links.
8. **Specify**
   - Generate a PRD with goals, non-goals, user stories, acceptance criteria,
     instrumentation, rollout, dependencies, risks, and open questions.
9. **Test**
   - Generate positive, negative, boundary, failure, accessibility, and analytics
     test cases mapped to requirements and source reviews.
10. **Validate and revise**
    - Deterministically find dangling links, missing evidence, unsupported counts,
      uncovered requirements, invalid schemas, and hypotheses presented as facts.
    - Revise once when possible; otherwise label/block the affected artifact.

## Core artifact IDs

- Run: `RUN-...`
- Review: source ID, namespaced if needed
- Theme: `THM-001`
- Finding: `FND-001`
- Requirement: `REQ-001`
- Release: `REL-001`
- Test: `TC-001`

IDs are stable within a run and are never regenerated merely by changing display
sort order.

## Runtime model implementation

- **Model-driven work:** dynamic theme discovery, finding synthesis, requirements,
  PRD, and linked test cases. The prompt contains no fixed app taxonomy and requires
  Simplified Chinese for all user-facing analysis while preserving source reviews.
- **Deterministic work:** collection, normalization, exact-ID deduplication,
  descriptive statistics, evidence-ID filtering, support-count recomputation,
  dangling-link removal, and test coverage checks.
- **Configuration:** server-only `AI_PROVIDER`, `AI_BASE_URL`, `AI_API_KEY`,
  `AI_MODEL`, and `AI_API_MODE`. Legacy `OPENAI_API_KEY`/`OPENAI_MODEL` remain
  compatible. Secrets are read only on the server from ignored `.env.local`.
- **Structured output:** strict JSON Schema is requested first. Compatible Chat
  Completions providers that reject the schema option receive one JSON Object
  fallback request with the same schema embedded in the prompt.
- **Failure handling:** 120-second timeout, one retry for 429/5xx, bounded error
  detail with key redaction, honest unavailable/failed UI states, and no fabricated
  semantic artifacts.
- **Anti-hallucination:** the model must cite supplied review IDs and state
  contradictory evidence and uncertainty. Code discards unknown review links,
  removes findings without evidence, derives requirement/test links from validated
  upstream artifacts, and recomputes support counts.
- **Requirement shape:** every requirement records the user problem, requirement
  analysis, proposed solution, in-scope and out-of-scope items, priority, release,
  acceptance criteria, linked reviews, and covering tests.
- **Verified run:** on 2026-07-18 the Chatbox OpenAI-compatible endpoint used
  `[L]gemini-3.5-flash` with strict `json_schema`; 50 US reviews produced two
  themes, three findings, two requirements, and two tests, with the traceability
  checks passing. The labeled cache is under `web/samples/`.

## UI information architecture

- **New analysis**: a focused home screen with App Store URL, import dropzone,
  goal/constraints, collection size, and Start button.
- **Validated examples**: completed validated runs are saved in browser storage with
  app name, data count, goal/constraints, and the full report.
- **Run timeline**: stage status, duration, attempts, intermediate counts, warnings,
  errors, and revisions.
- **Evidence workspace**: tabs for raw, cleaned, themes, findings, roadmap, PRD,
  tests, and traceability.
- **Finding detail**: evidence excerpts, support count, confidence rationale,
  contradictions, affected versions, and deterministic/model badges.
- **Traceability**: filterable graph/table from reviews through tests, plus coverage
  and validation failures.
- **Export**: JSON artifacts plus Markdown PRD/test plan.

## Milestones and suggested commits

1. `chore: bootstrap app and quality gates`
2. `feat: add review schemas and import validation`
3. `feat: collect US App Store RSS reviews`
4. `feat: clean deduplicate and profile reviews`
5. `feat: add model-driven theme and finding analysis`
6. `feat: generate roadmap PRD and linked test cases`
7. `feat: validate traceability and revise unsupported output`
8. `feat: build run progress and evidence workspace`
9. `test: cover failures imports and unseen datasets`
10. `docs: add architecture prompts limitations and demo guide`

## Definition of done

- A clean clone runs locally using documented commands.
- A valid unseen US App Store link can be processed when network/model access exists.
- Compatible unseen JSON/CSV can be processed without network collection.
- Mixed-language, duplicate, conflicting, sparse, and malformed inputs are tested.
- Collection and model outages appear as recoverable, honest UI states.
- Cached demo artifacts are labeled with source, time, and configuration.
- Model/provider, prompts, schemas, configuration, retry/fallback policy, and
  anti-hallucination controls are documented.
- Every major finding, requirement, and test is traceable and validation is visible.
- No example-app-specific semantic taxonomy or conclusions exist in source code.
