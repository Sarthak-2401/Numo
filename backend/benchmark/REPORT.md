# Numo retrieval and answer benchmark

This is a preliminary **local, synthetic-data benchmark**, not production performance or an independently human-labeled evaluation. The application retrieval and answering logic was not tuned or changed for this run.

| Requested metric | Measured result | Scope |
|---|---:|---|
| Recall@6 | 92.69% | Macro average over 57 answerable queries |
| Precision@6 | 24.85% | Same 57 queries; denominator is 6, including unfilled slots |
| MRR@6 | 0.8895 | Same 57 queries; zero if no relevant hit in first 6 |
| Retrieval latency | median 11.63 ms; p95 18.93 ms | 630 serial warm local retrieval calls |
| Answer faithfulness | 87.50% | Strict semantic review: 14/16 substantive accepted claim statements |
| Context relevance | 22.73% | Mean relevant-document proportion in 11 nonempty actual generation contexts |

## Dataset and retrieval method

`dataset.json` contains 132 agent-authored synthetic emails across 12 topics, 57 answerable queries with explicit relevance labels, and 6 no-answer queries. It includes 24 newsletter distractors and 12 foreign-account/spam/trash/draft negatives. Queries cover factual lookup, paraphrases, changed dates, multiple documents, sender filters, unread/urgent mail and an absolute date range. Relevance labels were frozen before execution; there was no result-driven tuning. These are agent-authored judgments, not independent human ground truth.

The real compiled `searchInbox()` function ran against PostgreSQL 16.16 in Docker, using its existing weighted full-text search, `ts_rank_cd`, filters and excerpt construction. An isolated schema and its synthetic records existed only inside an uncommitted transaction; the transaction was rolled back after measurement. No existing mailbox records were changed.

Retrieval scores use raw user queries, excluding the LLM query planner. Recall@6 is hits divided by labeled relevant documents. Precision@6 is hits divided by 6. MRR@6 is the reciprocal rank of the first relevant result within six. Scores are averaged over the 57 answerable queries. Only 1/6 no-answer searches returned no results. No foreign/spam/trash/draft negative appeared in any returned result.

Five calls warmed the retrieval path, then all 63 queries were measured 10 times, rotating query order. Timing includes parsing, local PostgreSQL network roundtrip, ranking and excerpt extraction; it excludes model calls, HTTP routes, authentication and UI rendering. Hardware: Intel Core i7-12700H, 20 logical CPUs, approximately 15.68 GiB host RAM, Windows, Node v26.13.1. The 132-email dataset and warm serial workload do not establish performance on a large mailbox or under concurrent load.

## Real-model answer evaluation

The unmodified `askYana()` pipeline used local Ollama `qwen2.5:3b` (3.1B, Q4_K_M), with the application's existing temperature 0, 8192 context setting and output budget. Its requests were relayed into the existing backend container because Ollama's port was not published to the host. Requests, actual supplied excerpts, raw model outputs and accepted responses are recorded in `results.json`. This was not the mocked model used by integration tests.

A fixed 15-query subset selected before observing generation results comprised one query from each topic (rotating question positions), plus the first 3 no-answer queries. Of 12 answerable questions, 11 returned substantive answers and one returned insufficient evidence. Status coverage is not answer accuracy: some answers listed facts without completing the requested total. Of 3 no-answer cases, 2 correctly returned insufficient evidence; one was incorrectly marked answered with four literal `No claims` markers. These four markers are not factual assertions and are excluded from semantic faithfulness rather than scored as successes.

An independent coding agent reviewed every accepted claim against the actual supplied excerpts. This is **model-assisted semantic annotation**, not human evaluation or a Ragas result. Each substantive accepted claim object is one scoring unit. Unsupported material assertions fail the unit; an unqualified current instruction contradicted by an explicit newer update also fails. Four nonfactual markers and empty abstentions are excluded.

**14/16 substantive statements were supported (87.50% micro faithfulness).** Macro averaging the per-answer proportions instead gives 92.42% over 11 substantive answers. The headline uses the micro score and its explicit denominator. The two failures were:

- Turning an instruction to monitor for two hours after launch into a claim that the monitoring handover starts two hours after launch.
- Repeating an obsolete donation venue as a current instruction alongside the newer venue.

This is a small claim sample and does not establish a stable general faithfulness rate. Faithfulness is separate from answer relevance, completeness and correctness.

Context relevance uses the same fixed binary document labels: relevant supplied excerpts divided by all supplied excerpts, then averaged across nonempty answerable contexts. Because these short emails fit in the supplied excerpts, document labels describe the evidence passages. The **actual generation subset** scored 22.73% across 11 nonempty contexts (one answerable question supplied none). The broader **raw retrieval** run scored 29.30% across 55 nonempty answerable contexts (two supplied none). These are document-level proportions, not token-level relevance, semantic passage ratings or Ragas ContextPrecision. Including empty contexts as zero would instead give 20.83% and 28.27%, respectively.

## Reproduce and inspect

From the project root, build the backend and run the benchmark with local `numo-postgres`, `numo-backend` and the Ollama service available:

```powershell
npm --prefix backend run build
node backend/benchmark/run.cjs --answers
```

The runner locates PostgreSQL credentials from the local Docker container without printing them and connects only to localhost. Set `BENCH_DOCKER` to the Docker executable path on another installation. To run only retrieval, omit `--answers`. Rerunning replaces `results.json`; generation timings and model outputs can vary. Existing semantic annotations must be re-reviewed for new outputs. Once annotations match the new responses, run:

```powershell
node backend/benchmark/summarize.cjs
```

- `dataset.json`: fixed email corpus, queries and relevance labels.
- `run.cjs`: isolated PostgreSQL benchmark and actual-model capture.
- `results.json`: rankings, per-query scores, all 630 timings, actual generation inputs/outputs, environment and compiled source hashes.
- `faithfulness-review.json`: semantic judgments and evidence for every accepted claim object.
- `summarize.cjs`: validates annotation coverage and computes answer/context aggregates.

## Resume wording supported by this run

> Benchmarked PostgreSQL email retrieval on 132 synthetic emails and 57 labeled queries, achieving 92.7% Recall@6 and 0.889 MRR@6, with 18.9 ms p95 retrieval latency across 630 local warm runs.

Do not describe these measurements as production results, human-validated scores, improvements over a baseline, or 92.7% end-to-end answer accuracy. The modest context relevance and precision identify room for improving retrieval selectivity; this benchmark makes no improvement claim.
