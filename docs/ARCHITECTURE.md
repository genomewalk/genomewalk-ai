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
  L -->|No topic| V[Catalog review order]
  V --> A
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

`src/lib/colbert.ts` follows the checkpoint's standard ColBERT method: query/document marker tokens, a 300-token document cap, queries expanded to 32 positions with masked attention, document punctuation excluded from scoring, and individually normalized token vectors. Native MaxSim sums each query token's best document-token similarity. There is no mean pooling, lexical blend, identifier override, score threshold or classification bonus. Token vectors remain in memory and are rebuilt after refresh. No answer model loads until the user chooses one.

## Each question

The browser builds a summary when preparing or restoring a genome. All counts describe the usable catalog matches. The summary lists the total variants, distinct named genes, variants missing a gene, distinct listed condition or trait names, primary classifications, review stars, review-priority groups, overlapping categories, and counts with an overall gnomAD frequency or a linked publication.

The summary starts with the first three variants by Genomewalk review priority. Pathogenic and likely pathogenic records with 2–4 stars come first, followed by less-reviewed disease claims and then the remaining matches. Each group is sorted by descending stars. Tied disease claims use the catalog classification order (P, PLP, LP), and remaining ties retain match order. Each category still unrepresented contributes its highest-ranked example. A record can represent several categories and appears once. Leading records appear under a shared review-group heading with the group size. The count of distinct condition or trait names uses the catalog labels across all matches after the same separator cleanup and placeholder filtering used for record details.

The first local model call produces either `{"overview":true}` or `{"query":"subject"}`. Its system message contains the query instructions and catalog summary. Recent completed exchanges follow as user/assistant pairs, then the latest question as a plain user message. Previous detailed record payloads are excluded. For a catalog-wide overview, the browser supplies the first records from the same review ordering used in the summary. For a topic query, ColBERT scores the full match pool.

The answering call gets the same summary, search topic or catalog review order, latest question and up to three whole records for an overview or five for a topic search. Each detailed record carries its catalog review group so the model can distinguish priority from retrieval rank. The local worker counts the formatted prompt with the loaded model’s chat template and tokenizer, including role markers and prefix tokens. It reserves the active generation limit for that call (defaults of 512 tokens for planning and 2,048 for answering). Whole records have priority, followed by the newest complete question/answer pairs that fit. History contains the generated Markdown and links. Clearing chat or changing genomes removes history. The model can ignore irrelevant candidates. The selected examples and review priorities describe catalog evidence and do not estimate personal risk.

Model inputs do not include genome-source metadata or distinguish public samples from uploaded files; that distinction remains in local session state and the UI.

The record-answer user message contains a labelled JSON array of matched variant records, the full-pool summary, the search topic or overview ordering, and the question. It has no outer `scope`, `reference` or `latestQuestion` wrapper. The records keep source facts, labels and URLs but omit the redundant current-record origin, repeated context note and source IDs already present in URLs. Shared evidence limitations stay in the system prompt. Original supplied fields remain inspectable in the Model input view. When the already fitted records and conversation leave room, the final user message adds a copyable Markdown heading with the source URLs for each record. UI record IDs are not sent to the model. Answers are ordinary Markdown; there is no record-marker protocol or card substitution in the chat. Answer calls have a 2,048-token allowance. Empty or unfinished record-based answers fail visibly and do not enter history. Qwen3.5 9B now uses a 32,768-token browser window to reduce allocation pressure after GPU-device failures at larger windows; this does not guarantee sufficient memory on every device.

Every answer uses the system prompt in `src/prompts/answer.ts`. It explains the record fields, distinguishes supplied evidence from conversation and general knowledge, and asks for an explanation suited to the question or the user's requested format. It requests linked headings and labelled facts for multi-variant reports, and natural explanations for follow-ups, while respecting the user's requested format. Chat renders the answer as WebLLM streams it. Only completed exchanges enter follow-up history. There is no placeholder template or separate Sources section. Genomewalk's unchanged publication reader adds its prepared author/journal/year labels from verified static shards, with PMID links as the fallback. There are no runtime PubMed API calls, paper titles or abstracts. The same labels enter the answer context and source inspector. Gene, variant, ClinVar, gnomAD and publication inputs pair each `name` directly with its `link`. The Model input view shows original source fields and links. Links in generated answers still depend on the model following instructions. The Markdown renderer places a separator between touching links. The original Markdown, conversation history and link destinations are preserved.

By default, all local models use temperature 0.7 and top-p 0.8 for answers, with a 2,048-token output allowance and no fixed answer seed. WebLLM uses neutral frequency (0) and repetition (1) penalties. Its standard Qwen3 and Qwen3.5 builds use the tested presence penalty of 1.5 and disable thinking. Other WebLLM builds use a presence penalty of 0. LiteRT disables thinking through the model’s native template and applies the same temperature and top-p with a candidate limit (top-k) of 64. Planning uses temperature 0, top-p 1, seed 42 and a 512-token output allowance. WebLLM applies its JSON grammar and neutral penalties for planning. The shared prompts are independent of these settings. **Model settings** shows planner and answer values side by side. Applied edits live in the loaded model session. Each question uses one snapshot for token budgeting and both inference calls. Loading a model starts a fresh session with its app defaults.

One answer model is loaded at a time. The chat screen provides five model shortcuts. The picker groups built-in, saved and additional catalog models by family. Opening a family shows its models, available memory estimates and context sizes. A selected catalog model is saved locally and loaded through the same model session as the shortcuts. A user can also paste a Hugging Face link to another model. The browser accepts it only if the pinned WebLLM release's catalog contains that exact model, reads the model's context size from its public settings file, and caps the window at 32,768 tokens. Weights and compiled code always come from the catalog entry, never from the pasted address. The browser saves added models locally. Each request uses the current app settings, including for models saved by earlier versions.

Public weights and compiled model libraries download from their configured hosts. Those hosts receive ordinary download requests, not inference requests. Model files may be cached; offline availability depends on those caches and browser storage policies. No analytics or cloud inference service is configured.

The Gemma 4 E4B and MedGemma 2 E4B profiles read local `.litertlm` files. Gemma downloads the pinned web build directly from Hugging Face. For gated MedGemma weights, the picker requests Hugging Face sign-in (public OAuth client, PKCE, `gated-repos` scope). The browser uses the token in memory to fetch the pinned model directly from Hugging Face. For both models, the browser verifies the SHA-256 as it streams and commits the completed file to origin-private storage. Users can also open an existing local file. The public OAuth client supports the project's GitHub Pages address and localhost or 127.0.0.1 previews. For a separate deployment set `VITE_HF_CLIENT_ID` at build time to a Hugging Face public client registered for that site's `hf-callback.html` URL. Both profiles use the same matching, retrieval, answer prompt, conversation fitting and streamed Markdown as the WebLLM profiles. WebLLM enforces the planner JSON grammar during decoding. LiteRT asks for the same JSON in text. Both use the same route definitions and plan validator. Both LiteRT profiles use an 8,192-token context and the shared answer settings. Only the browser runtime is packaged with the site.
