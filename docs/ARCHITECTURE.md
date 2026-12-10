# Architecture

## Static delivery, local computation

```mermaid
flowchart TD
  C[ClinVar and gnomAD public data] --> P[Genomewalk preparation pipeline]
  P --> S[Static hosting / CDN]
  H[Public GIAB HG002 sample] --> S
  S --> R[Browser: public reference]
  S --> G[Browser: public sample]
  F[Local genome file] --> M[Browser worker: exact matching]
  R --> M
  G --> M
  M --> I[Browser worker: embedding index]
  M --> B[Catalog summary]
  B --> L[Local model: write search query]
  Q[Question and conversation] --> L
  L -->|Topic query| T[ColBERT search]
  L -->|Overview| A
  I --> T
  T --> A[Local model: answer with conversation and relevant candidates]
  B --> A
  Q --> A
  A --> D[Generated Markdown answer]
```

The hosting layer serves files only. Neither an uploaded genome nor a question is posted to it. Public downloads contain fixed reference or model URLs; they do not encode a user's matches. Clicking a source link opens that external resource explicitly.

## Preparation

The main thread owns UI state. A genome worker reads the browser `File`, identifies its build/format and hashes its complete bytes. VCF calls use exact chromosome, position, REF and ALT matching. Consumer exports use Genomewalk's original container/parser/build checks and rsID sidecars. VCF build detection follows Genomewalk's reference declarations and chromosome lengths. Its filter policy accepts `PASS` or `.` (filters not applied) and retains the original value. Named failed filters, missing/unsupported genotypes and contradictory duplicate calls are excluded before AI use.

Genomewalk's streaming reader checks the public catalog's compressed size, SHA-256, BGZF blocks, header, row count and ordering. A second verified pass reads annotations for matched alleles only. Consumer lookup hashes and catalog bindings are checked before matching. Equivalent indel representations are not normalized; absence of a match is not an absence-of-disease result.

Completed matches can be stored in this browser's localStorage. The cache contains personal matched calls, so it is private local data, not encrypted storage. Changing the file, reference fingerprint or matching version invalidates reuse. Full genomes and conversations are not persisted by this cache. The UI provides a way to forget saved matches.

`answerdotai/answerai-colbert-small-v1`, pinned in `src/config/search.ts`, embeds public annotation text for the matches. Its publisher-supplied root `model.onnx` includes the trained projection to 96 dimensions; the similarly named file in `onnx/` contains only the backbone. The app runs the complete FP32 export through Transformers.js on a CPU/WASM worker, independently of the answer model's GPU. The initial model download is about 133 MB and is browser-cached.

`src/lib/colbert.ts` follows the checkpoint's standard ColBERT method: query/document marker tokens, a 300-token document cap, queries expanded to 32 positions with masked attention, document punctuation excluded from scoring, and individually normalized token vectors. Native MaxSim sums each query token's best document-token similarity. Each match has a passage for its gene, rsIDs and conditions, and a second passage for its available ClinVar number and genomic coordinate. The record takes the higher passage score. There is no mean pooling, lexical blend, identifier override, score threshold or classification bonus. Token vectors remain in memory and are rebuilt after refresh. No answer model loads until the user chooses one.

## Each question

The browser builds a summary when preparing or restoring a genome. Its heading names the built-in public sample or refers to an uploaded genome as “this DNA file.” All counts describe the usable catalog matches. The summary lists the total variants, distinct named genes, variants with and without a supplied gene, distinct listed condition or trait names, primary classifications, review stars, review-priority groups, overlapping categories, and counts with an overall gnomAD frequency or a linked publication.

The summary includes the first three variants by Genomewalk review priority. Pathogenic and likely pathogenic records with 2–4 stars come first, followed by less-reviewed disease claims and then the remaining matches. Each group is sorted by descending stars. Tied disease claims use the catalog classification order (P, PLP, LP), and remaining ties retain match order. Each category still unrepresented contributes its highest-ranked example. A record can represent several categories and appears once. The priority examples appear under their group headings with group totals. Examples include observed alleles, the matched allele’s overall frequency when supplied, and links to available records. The count of distinct condition or trait names uses the catalog labels across all matches after the same separator cleanup and placeholder filtering used for record details.

The planner returns either `{"overview":true}` or `{"query":"subject"}`. It receives the catalog totals, the most recent completed exchanges that fit and the latest question. If the plan is invalid or reaches its output limit, the planner can try once more with a short reminder of the required JSON format in place of the catalog totals. An overview reuses the prepared summary and skips per-question retrieval. For a topic query, ColBERT scores the full match pool.

The answering system message contains the shared instructions, catalog totals and linked examples. An overview adds only the latest question after the fitted conversation. The Model input inspector shows the same summary with clickable source links. For a topic query, up to five ranked records accompany the search topic and latest question. Each record starts with its own links, followed by the exact call, classification, conditions, review and frequencies. The prompt includes each record’s publication count and its first five named paper links in catalog order. The Model input inspector keeps all of the record’s publication links under **Conditions, review & sources**. Records that exceed the model’s remaining input budget are skipped.

The worker measures each prompt with the selected model’s chat template and tokenizer. It reserves the active output allowance, then fits the records and the newest complete exchanges. The defaults reserve 512 tokens for planning and 2,048 for the answer. The request journey exposes the submitted messages and source links. The UI streams the generated Markdown. If an answer reaches its output limit, the app can make one fresh, shorter attempt with the same allowance, settings and retrieved records. When the latest question received no detailed records, the retry may include the first source from the previous exchange if it fits alongside its conversation. The Answer step shows the first draft and its input. Only a completed answer enters subsequent conversation history. Clearing the conversation or changing genomes removes that history. Qwen3.5 9B uses a 32,768-token browser window to reduce allocation pressure.

All answer models use the instructions in `src/prompts/answer.ts`. They ask for just the facts requested in the latest question. A definition or single value usually takes one or two sentences. A broad overview calls for the catalog total and one bullet per review-priority group, including its count and first linked example and classification when available. Detailed records support specific facts. The model receives ready-made Markdown links for genes, variants and sources, and is asked to reuse them wherever it names the source.

Genomewalk’s publication reader supplies author, journal and year from verified static shards, with PMID links as a fallback. The same labels appear in the answer context and the source inspector. The prompt distinguishes a citation from evidence of a paper’s content. The Markdown renderer separates adjacent links and preserves their destinations and the original Markdown.

By default, all local models use temperature 0.7 and top-p 0.8 for answers, with a 2,048-token output allowance and no fixed answer seed. WebLLM uses neutral frequency (0) and repetition (1) penalties. Its standard Qwen3 and Qwen3.5 builds use the tested presence penalty of 1.5 and disable thinking. Other WebLLM builds use a presence penalty of 0. LiteRT disables thinking through the model’s native template and applies the same temperature and top-p with a candidate limit (top-k) of 64. Planning uses temperature 0, top-p 1, seed 42 and a 512-token output allowance. WebLLM applies its JSON grammar and neutral penalties for planning. The shared prompts are independent of these settings. **Model settings** shows planner and answer values side by side. Applied edits live in the loaded model session. Each question uses one snapshot for token budgeting and both inference calls. Loading a model starts a fresh session with its app defaults.

One answer model is loaded at a time. The chat screen provides five model shortcuts. The picker groups built-in, saved and additional catalog models by family. Opening a family shows its models, available memory estimates and context sizes. A selected catalog model is saved locally and loaded through the same model session as the shortcuts. A user can also paste a Hugging Face link to another model. The browser accepts it only if the pinned WebLLM release's catalog contains that exact model, reads the model's context size from its public settings file, and caps the window at 32,768 tokens. Weights and compiled code always come from the catalog entry, never from the pasted address. The browser saves added models locally. Each request uses the current app settings, including for models saved by earlier versions.

Public weights and compiled model libraries download from their configured hosts. Those hosts receive ordinary download requests, not inference requests. Model files may be cached; offline availability depends on those caches and browser storage policies. No analytics or cloud inference service is configured.

The Gemma 4 E4B and MedGemma 2 E4B profiles read local `.litertlm` files. Gemma downloads the pinned web build directly from Hugging Face. For gated MedGemma weights, the picker requests Hugging Face sign-in (public OAuth client, PKCE, `gated-repos` scope). The browser uses the token in memory to fetch the pinned model directly from Hugging Face. For both models, the browser verifies the SHA-256 as it streams and commits the completed file to origin-private storage. Users can also open an existing local file. The public OAuth client supports the project's GitHub Pages address and localhost or 127.0.0.1 previews. For a separate deployment set `VITE_HF_CLIENT_ID` at build time to a Hugging Face public client registered for that site's `hf-callback.html` URL. Both profiles use the same matching, retrieval, answer prompt, conversation fitting and streamed Markdown as the WebLLM profiles. WebLLM enforces the planner JSON grammar during decoding. LiteRT asks for the same JSON in text. Both use the same route definitions and plan validator. Both LiteRT profiles use an 8,192-token context and the shared answer settings. Only the browser runtime is packaged with the site.
