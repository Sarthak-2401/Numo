# Numo evaluation: scores, method, code and commands

This guide explains the evaluation completed on **January 1, 2027**. It is written so you can understand the results, repeat the process and explain it in an interview.

**What was evaluated:** Numo's actual backend email search and Yana's local AI answering pipeline. The test used a fictional mailbox, real PostgreSQL and the real local `qwen2.5:3b` model. The Amplify portfolio demo was not the system being measured.

These are preliminary local measurements on synthetic data, not production results or independent human-reviewed accuracy scores.

## 1. The measured scores

| Metric | Result | In simple words |
|---|---:|---|
| Recall@6 | **92.69%** | How much of the relevant email evidence appeared in the first six results? |
| Precision@6 | **24.85%** | How many of the six result positions contained relevant evidence? |
| MRR@6 | **0.8895** | How close to the top was the first relevant email? |
| Median retrieval latency | **11.63 ms** | Half of the measured searches finished within this time. |
| p95 retrieval latency | **18.93 ms** | At least 95% of the measured searches finished within approximately this time. |
| Answer faithfulness | **87.50%** | 14 of 16 evaluated factual statements were supported by the supplied email context. |
| Context relevance | **22.73%** | Average proportion of relevant email excerpts actually supplied to the model, over 11 nonempty answerable-question contexts. |

The retrieval scores average **57 answerable queries**. The timing measurement covers **630 calls**. Answer faithfulness and generation-context relevance come from a smaller **15-question real-model evaluation**.

### What these scores tell us

The search usually finds the needed evidence near the top, but it also returns considerable unrelated evidence. That explains the combination of high recall and MRR with lower precision and context relevance.

The faithfulness score means the model's statements were checked against the evidence it saw. It does not mean 87.5% of all possible questions will be answered correctly or completely.

## 2. What data was used?

We added a fixed, fictional mailbox in [dataset.json](backend/benchmark/dataset.json):

| Item | Count | Purpose |
|---|---:|---|
| Synthetic emails | 132 | Searchable test corpus across 12 topics |
| Answerable queries | 57 | Questions with explicitly labeled relevant emails |
| No-answer queries | 6 | Questions whose requested evidence was unavailable |
| Newsletter distractors, included in the 132 emails | 24 | Similar vocabulary without the requested personal facts |
| Foreign-account/spam/trash/draft negatives, also included in the 132 | 12 | Check that excluded messages do not appear in search results |

The questions cover factual lookup, different ways of asking the same thing, revised dates, information spread across several emails, sender filters, unread/urgent filters and an absolute date range.

For each answerable question, `relevantKeys` lists the emails that should provide the requested evidence. For example, a question about the cost of a trip may need the flight, hotel and taxi emails. For a question about an updated appointment, the latest update is relevant and the old notice is a distractor.

Codex agents authored the corpus and relevance labels before running retrieval. We did not change the retrieval algorithm or tune the questions after seeing the scores. The labels are an initial benchmark definition, not independent human ground truth.

## 3. How was retrieval evaluated?

The benchmark did the following:

1. Opened a connection to the existing local PostgreSQL Docker service.
2. Started an uncommitted transaction and created a separate benchmark schema. A schema is a separate collection of database tables.
3. Created the application's tables inside that schema and inserted only the fictional accounts and emails.
4. Pointed the benchmark process's database connection at those temporary tables.
5. Called the existing `searchInbox()` function for every query.
6. Compared the first six returned email IDs with the query's `relevantKeys`.
7. Recorded per-query scores and averaged them over the 57 answerable queries.
8. Rolled back the transaction at the end, removing the benchmark schema and its data.

The search still used Numo's existing PostgreSQL full-text ranking, sender/date filters and access checks. It could return up to 20 emails; the ranking metrics examined the first six because the normal mailbox-answering path supplies up to six excerpts to the model.

**The retrieval scores test raw queries passed to `searchInbox()`. They do not include the AI query planner.** The separate answer evaluation does run the normal `askYana()` pipeline.

### Recall@6

```text
Per-query Recall@6 = relevant emails found in first 6 / all labeled relevant emails
Final Recall@6 = average of the 57 per-query recall scores
```

Illustration: if three emails are needed and two appear in the first six, recall for that question is `2 / 3 = 66.67%`.

**Measured average: 92.69%.**

### Precision@6

```text
Per-query Precision@6 = relevant emails found in first 6 / 6
Final Precision@6 = average of the 57 per-query precision scores
```

Illustration: if two of the first six results are relevant, precision is `2 / 6 = 33.33%`. In this benchmark, an unfilled result position also counts against Precision@6.

A question needing just one email can have 100% recall but only 16.67% Precision@6, even if that email is ranked first. This helps explain why recall and precision differ so much.

**Measured average: 24.85%.**

### MRR@6: Mean Reciprocal Rank

For each question, find the position of the first relevant email:

| First relevant email | Reciprocal-rank score |
|---|---:|
| Position 1 | 1.0 |
| Position 2 | 0.5 |
| Position 3 | About 0.3333 |
| No relevant email in first 6 | 0 |

Average these scores over the 57 answerable questions.

**Measured MRR@6: 0.8895.** This is a ranking score, not an answer-accuracy percentage.

The six no-answer queries were kept separate from recall and MRR because they have no relevant email to retrieve. Only one of those six searches returned no results; the others returned unrelated matches.

## 4. How was retrieval latency measured?

The runner used Node's high-resolution `performance.now()` timer around the real `searchInbox()` call.

```javascript
const start = performance.now();
await searchInbox(question, timeZone, ownerId, ownerEmail);
const elapsedMs = performance.now() - start;
```

The sequence was:

1. Run five initial warm-up calls.
2. Run the scoring pass across all 63 queries.
3. Run all 63 queries another 10 times for timing: `63 × 10 = 630` measurements.
4. Rotate the starting query between repetitions and execute calls one at a time.
5. Sort the timings and calculate the median and p95.

**Median: 11.63 ms. p95: 18.93 ms.**

The timer includes query parsing, the local PostgreSQL roundtrip, ranking and excerpt extraction. It excludes AI generation, HTTP routes, authentication and screen rendering. It is not the time a user waits for a complete AI answer.

The run used PostgreSQL 16.16 in Docker, Node v26.13.1 and an Intel Core i7-12700H Windows computer with approximately 15.68 GiB RAM. These warm measurements on 132 emails do not establish performance on large mailboxes or under concurrent traffic.

## 5. How was answer faithfulness evaluated?

We selected 15 questions before observing model answers: one question from each of the 12 topics, rotating the question position, plus the first three no-answer questions.

For each one, the benchmark called Numo's existing `askYana()` function with the real local Ollama model, `qwen2.5:3b`. This exercised the normal planning and answering flow. The run saved the model requests, the exact excerpts supplied, raw model outputs and the responses accepted by the application.

Ollama was running inside Docker without a published host port. The benchmark therefore added a small local HTTP relay which forwarded model requests through `docker exec` in the existing backend container. It did not replace the model with a mock or change the application's prompts.

A separate Codex agent reviewed the accepted factual statements against the actual supplied excerpts and recorded the judgments in [faithfulness-review.json](backend/benchmark/faithfulness-review.json).

The review rules were:

- A factual statement must follow from the supplied evidence. A quotation existing in an email is not enough by itself.
- If a statement combines several facts, all material facts must be supported.
- An old instruction presented as current fails if a newer supplied email explicitly replaces it.
- Empty abstentions and nonfactual placeholder text are excluded from the factual-statement denominator.

```text
Faithfulness = supported factual statements / evaluated factual statements
             = 14 / 16
             = 87.50%
```

Two statements failed:

1. The evidence said to monitor for two hours after launch; the answer changed this into a handover starting two hours after launch.
2. The answer repeated an old donation venue as a current instruction even though the supplied context included the changed venue.

There were 20 accepted claim objects in total. Four contained only the literal text `No claims`; these were recorded as a malformed response and excluded from the 16 factual statements. They were not counted as faithful answers.

This was **AI-assisted semantic review**, not human annotation or a Ragas evaluation. The headline score pools all factual statements together, also called micro averaging. Averaging each substantive answer's individual faithfulness instead gives 92.42%; that is a different calculation, not the headline score.

### Did Yana answer every question?

| Question type | Outcome |
|---|---|
| 12 answerable questions | 11 substantive answers; 1 insufficient-evidence response |
| 3 no-answer questions | 2 correct insufficient-evidence responses; 1 malformed response marked answered |

An answer can be faithful but incomplete. For example, Yana listed flight, hotel and taxi costs without calculating the requested combined total. We did not measure a separate end-to-end answer-accuracy score.

## 6. How was context relevance evaluated?

Here, context means the email excerpts actually sent to the model. Relevance uses the fixed document labels in the dataset.

```text
Per-question context relevance = relevant excerpts supplied / all excerpts supplied
Final score = average over answerable questions with nonempty supplied context
```

Example from the run: the trip-cost question received six excerpts, three of which were labeled relevant. Its context-relevance score was `3 / 6 = 50%`.

Eleven answerable questions had nonempty generation context. Their average was **22.73%**. One answerable question had no supplied context and was reported separately. Counting that empty case as zero instead would give 20.83%.

You will also see **29.30%** in the raw results. That is the document-level context-relevance average for the broader retrieval-only evaluation: 55 nonempty contexts from 57 answerable queries. It is a different sample from the smaller real-model evaluation.

The headline 22.73% is a document-level relevant-excerpt proportion. It is not a token-level score, a sentence-by-sentence relevance judgment or Ragas ContextPrecision.

## 7. What code and files were added?

The evaluation scripts and result artifacts are in [backend/benchmark](backend/benchmark). This guide is in the project root.

| Added file | What it does |
|---|---|
| [dataset.json](backend/benchmark/dataset.json) | Stores the synthetic emails, questions and expected relevant email keys. |
| [run.cjs](backend/benchmark/run.cjs) | Sets up the isolated database transaction, calls real search and answer functions, times retrieval, relays real model requests and saves outputs. |
| [summarize.cjs](backend/benchmark/summarize.cjs) | Checks that review annotations match accepted claims, then computes faithfulness and generation-context aggregates. |
| [results.json](backend/benchmark/results.json) | Generated evidence: rankings, scores, 630 timings, environment, actual model requests/responses and compiled source fingerprints. |
| [faithfulness-review.json](backend/benchmark/faithfulness-review.json) | Stores the semantic review judgments and explanations. The summarizer reads these judgments; it does not create them automatically. |
| [run.log](backend/benchmark/run.log) | Captures console progress from the benchmark command. |
| [REPORT.md](backend/benchmark/REPORT.md) | Provides the technical report and reproducibility details. |
| [NUMO_EVALUATION_GUIDE.md](NUMO_EVALUATION_GUIDE.md) | This plain-language explanation. |

Existing application code was reused:

- [inboxSearch.ts](backend/src/services/inboxSearch.ts): email retrieval and ranking.
- [inboxAnswer.ts](backend/src/services/inboxAnswer.ts): Yana's planning and answering flow.
- [localChat.ts](backend/src/services/localChat.ts): local Ollama model calls.
- [init.sql](backend/src/db/init.sql): application table definitions for the temporary schema.

The evaluation added a test harness, not a new retrieval algorithm. No new npm dependencies were installed for it, no model was trained, and no application search or answering logic was changed to obtain the scores. Earlier ZIP-packaging changes belong to the separate Amplify deployment fix.

## 8. What commands were performed?

The session first inspected the code, integration tests and Docker services. It confirmed the existing integration tests mock model responses, so those tests were not used as AI-quality scores.

The commands below express the checks and execution used in the session. The reusable `$numoDocker` variable shortens the full Docker executable path that was used. Start in the project root, even if your terminal is currently inside `web-client`:

```powershell
Set-Location 'C:\Users\sarth\OneDrive\Desktop\phn_mail'
$numoDocker = 'C:/Users/sarth/AppData/Local/Programs/DockerDesktop/resources/bin/docker.exe'
```

### A. Check running services and the installed model

```powershell
& $numoDocker ps --format '{{.Names}} {{.Ports}}'

& $numoDocker exec numo-backend node -e "fetch('http://ollama:11434/api/tags').then(r=>r.json()).then(x=>console.log(JSON.stringify(x)))"
```

The services were already running, and the model list confirmed `qwen2.5:3b` was installed. The evaluation did not need a new model download. The runner also used Docker inspection internally to obtain the local PostgreSQL connection settings without printing its password.

### B. Build the current backend

The session ran `npm run build` with `backend` as the working directory. This equivalent command works from the project root:

```powershell
npm --prefix backend run build
```

The benchmark imports the compiled functions from `backend/dist`, so building first ensures it measures the current TypeScript code.

### C. Run retrieval and real-model evaluation

```powershell
node backend/benchmark/run.cjs --answers *> backend/benchmark/run.log
```

`--answers` enables the real-model evaluation in addition to retrieval. The `*>` part sends console output to the log. The runner saves progress to `results.json` as it goes and rolls back its benchmark transaction on completion.

To read the most recent progress lines:

```powershell
Get-Content backend/benchmark/run.log -Tail 10
```

For a future retrieval-only run, omit `--answers`:

```powershell
node backend/benchmark/run.cjs
```

Choose either the full run or the retrieval-only run. Rerunning replaces `results.json`; preserve a copy first if you want to keep the original measurements.

### D. Review the answers and calculate the final aggregates

After generation completed, the separate review agent examined the actual supplied evidence and accepted claims, then wrote `faithfulness-review.json`. That judgment step was not a shell command or an automatic result of running the benchmark.

Once those annotations were complete, the session ran:

```powershell
node backend/benchmark/summarize.cjs
```

This validates that every accepted claim has a matching annotation and calculates the final answer/context scores in `results.json`. For a new generation run, re-review its outputs before summarizing; do not assume the old judgments still apply.

## 9. How to explain this in an interview

> I evaluated Numo in two stages. First, I tested the existing PostgreSQL search against 132 synthetic emails and 57 labeled answerable queries. I measured Recall@6, Precision@6 and MRR@6, then timed 630 warm search calls. Second, I ran 15 questions through the real local Qwen model and reviewed its accepted factual statements against the supplied email evidence using AI-assisted annotations. I kept retrieval quality, answer faithfulness and answer completeness separate. The benchmark used an isolated transaction, so it did not change existing mailbox records.

Resume wording supported by this run:

> Benchmarked PostgreSQL email retrieval on **132 synthetic emails and 57 labeled queries**, achieving **92.7% Recall@6**, **0.889 MRR@6**, and **18.9 ms p95 retrieval latency** across **630 local warm runs**.

Describe these as a small local synthetic benchmark. Do not call them production performance, human-validated scores, improvements over an unmeasured baseline, or overall answer accuracy.
