# Genomewalk AI

A private, conversational guide to your genome. Ask questions about your DNA and explore ClinVar annotations, gnomAD frequencies, and linked publications. Genome matching, search, and AI run locally in your browser. Your DNA and conversations stay on your device.

This is a **static website**, built with TypeScript, React and Vite. Like [Genomewalk](https://github.com/genomewalk/genomewalk), it serves prepared public reference files and a public GIAB sample alongside the app. There is no application API, upload endpoint, cloud inference, database server, or API key.

[Open Genomewalk AI](https://genomewalk.github.io/genomewalk-ai/) · [Source repository](https://github.com/genomewalk/genomewalk-ai)

## Run locally

Use Node.js 24 or later:

```sh
npm ci
npm run dev
```

Open <http://127.0.0.1:5173/>. Choose a local file or the **GIAB HG002** public sample, inspect preparation, then continue to chat. Choose an answer model explicitly; none loads on page load. Once it is ready, open **Model settings** in the sidebar to inspect or adjust the planner and answer separately. Edits last until you unload or reload the model, switch models, or refresh the page.

Supported inputs:

- Single-sample **GRCh38 VCF**, plain or gzip/BGZF compressed.
- Original **23andMe or AncestryDNA** exports: `.txt`, `.txt.gz`, or `.zip`, with a supported GRCh37/GRCh38 build and forward strand.
- The same checked-in **HG002 GRCh38 v5.0q** sample used by Genomewalk (42 MB). [Provenance and checksums](public/samples/README.md).

WebGPU and sufficient device memory are required for the answer models. Use localhost during development and HTTPS when deployed. Public model files download from Hugging Face and the WebLLM model library and can be cached by the browser.

The chat screen offers five direct model choices, with **MedGemma 2 E4B** first, followed by **Gemma 4 E4B**, Qwen3 4B, Qwen3.5 9B and Llama 3.1 8B. **Browse model families** opens the full picker. Choose a family and select a model to load it. The standard list includes builds that meet the app’s 8K context minimum and produced readable answers in a local browser check.

Gemma 4 E4B downloads directly from Hugging Face (3.31 GB). MedGemma 2 E4B requires access to its gated repository (4.69 GB). For MedGemma, open **Model terms** to accept access on Hugging Face, then choose **Download** and authorize Genomewalk. Both models verify the download, save it in this browser and use an 8,192-token window. Choose **Use** on later visits or **Open file…** if you already have the matching LiteRT-LM file.

## Build and preview

```sh
npm run check:release
npm run preview
```

`dist/` is the complete publishable site: HTML, JavaScript, CSS, WASM, references, and the public sample. The preview serves only files from that directory. It has no application endpoints.

```sh
# GitHub Pages project path; omit BASE_PATH for a root domain.
BASE_PATH=/genomewalk-ai/ npm run build
```

## Docker

Same pattern as Genomewalk: locked dependencies, a checked static build, a file-only runtime, and an export target for GitHub Pages.

```sh
# Build and serve locally. No genome file or credentials are mounted.
docker build --target site -t genomewalk-ai .
docker run --rm -p 127.0.0.1:5173:5173 genomewalk-ai

# Export the deployable files for the GitHub project path.
docker build --target export --build-arg BASE_PATH=/genomewalk-ai/ \
  --output type=local,dest=dist .
```

The build context is allowlisted. Checks and compilation run without network access after installing dependencies. The final image contains only the static output and the small preview server; it runs as an unprivileged user. [Deployment details](docs/DEPLOYMENT.md).

## The flow

1. **Prepare once.** The browser matches the file against the catalog, builds a compact summary of all matched variants, and indexes their gene names, rsIDs, conditions, ClinVar numbers and genomic coordinates.
2. **Find the scope.** The local model uses the question, summary and recent conversation to write a topic query. For a catalog-wide question it requests an overview.
3. **Use the summary or search.** An overview uses the counts and linked examples prepared with the genome. A topic query uses ColBERT Small to rank the matched records.
4. **Answer.** The answering system prompt includes the catalog summary. The model gets the latest question and recent conversation that fits. A topic question can also include up to five detailed records. Open the request journey to see the query decision, record order and model input.

The chat renders the model’s Markdown. The model can retrieve an unrelated record or misinterpret evidence.

## Code map

| Location                                       | Responsibility                                                                             |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `src/components/`                              | Genome intake, chat, source evidence and step diagrams                                     |
| `src/styles/`                                  | Chat layout, journey panels and genome intake styling                                      |
| `src/lib/chat-session.ts`                      | Preparation and question lifecycle; cancellation and conversation history                  |
| `src/lib/genome-source.ts`, `genome.worker.ts` | Local file identification, hashing and matching                                            |
| `src/lib/local-catalog.ts`, `public-files.ts`  | Static references, validation and deployment paths                                         |
| `src/lib/search.worker.ts`                     | Local ColBERT index; token preparation and MaxSim scoring live in `src/lib/colbert.ts`     |
| `src/lib/local-query.ts`, `answer-context.ts`  | The two model inputs: writing the search query, and answering within the context budget    |
| `src/lib/evidence-ranking.ts`                  | Shared field-based retrieval policy                                                        |
| `src/lib/evidence-answer.ts`                   | Original record fields and compact answer descriptions with source links                   |
| `src/lib/local-model-session.ts`, `webllm.ts`  | Model selection, worker lifetime and inference                                             |
| `src/lib/custom-models.ts`                     | Models a user adds from the runtime's catalog, kept in this browser                        |
| `src/config/`, `src/prompts/`                  | Model profiles, budgets, ranking policy and shared prompts                                 |
| `src/vendor/genomewalk/`                       | Genomewalk parsing and validation modules, with documented adaptations and fingerprints    |
| `public/ref/`, `public/samples/`               | Checked-in public data; no personal files                                                  |
| `scripts/`                                     | Reference synchronization, release checks and static preview                               |
| `tests/`                                       | Matching, privacy boundaries, context, query planning, rendering and static hosting checks |

## Reference updates

Reuse Genomewalk's existing preparation pipeline. This repository does not maintain a second ClinVar/gnomAD builder.

```sh
# After preparing and checking a release in the Genomewalk checkout:
npm run data:sync -- /path/to/genomewalk
npm run check:release
```

Synchronization copies the two prepared catalogs, their metadata, consumer rsID sidecars and Genomewalk's prepared publication labels. It checks sizes, SHA-256 hashes, lookup bindings and publication coverage, then records a small static release manifest. Saved matches are invalidated when the genome, reference content or matcher version changes. Publication labels are added locally from static files; the browser never requests PubMed metadata. [Reference maintenance](docs/REFERENCES.md).

## Development

```sh
npm test              # Synthetic fixtures and exact source checks; no live LLM
npm run typecheck    # Strict TypeScript: app, workers, scripts and tests
npm run lint         # TypeScript/React correctness and unused code
npm run format       # Consistent source formatting (vendor files stay untouched)
npm run check:release
```

Source files use `.ts` / `.tsx`; `tsconfig.base.json` shares strict checks, including array bounds, across the app, build scripts and tests. Vite bundles the browser code; Node 24 runs the TypeScript scripts and tests directly. Docker and CI run the same checks before building.

Tests use synthetic calls, with public annotations where documented. Passing tests are software verification, not clinical validation. Browser smoke checks are recorded separately in [validation notes](docs/VALIDATION.md).

Do not commit personal genomes, answers, API keys or local research output. Ignore rules and the Docker context protect those local files; the published output is additionally checked against a file allowlist. Historical development studies remain outside the live app and deployment.

## License

Application code is [MIT licensed](LICENSE), matching Genomewalk. Public datasets and model weights retain their own terms and attribution. See [third-party notices](THIRD_PARTY_NOTICES.md).
