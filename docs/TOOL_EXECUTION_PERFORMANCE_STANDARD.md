# Tool Execution Performance and Resource Standard

Status: required engineering standard for production tool adapters in PR #36 and subsequent tool integrations.

## Purpose

A tool is not production-ready merely because it returns a correct result for a small fixture. It must remain responsive, bounded, cancellable, observable, and compatible with the JavaScript runtime in which it is executed.

This standard applies to existing CSV/XLSX/DOCX/PPTX tools and new PDF, Browser, and future adapters. It does not create a second registry, policy engine, approval authority, or execution runtime. ToolRuntime remains the execution boundary; ToolGateway remains the existing audit and access boundary; Experience remains an independent module and is not modified by these implementation details.

## 1. Resource budgets are part of each tool contract

Every production tool definition must declare or inherit an explicit budget profile. A profile must cover:

- Input: maximum bytes, accepted formats, and (for archives) expanded/uncompressed bytes and entry count.
- Work: maximum rows/cells, sections/slides/pages/DOM nodes, recursion/depth where relevant, and maximum wall-clock duration.
- Output: maximum characters, records/items, and serialized result bytes.
- Runtime: concurrency class, cancellation behavior, and whether execution requires an isolated Worker or child execution context.
- Memory: a documented upper-bound strategy. A compressed file-size limit alone is not a memory bound.

Limits must be enforced before expensive parsing wherever possible, and again while parsing/output is produced. Do not trust file extensions, archive metadata, model-provided limits, or declared content lengths as the sole enforcement point.

### Initial profile classes

Use named, centrally defined profiles rather than scattering magic numbers through adapters:

- `small-text`: CSV/TSV and plain text; stream or incrementally decode where practical.
- `office-archive`: XLSX/DOCX/PPTX; bound compressed bytes, expanded bytes, ZIP entries, XML text, and semantic output.
- `pdf-document`: bound source bytes, page count, selected pages, per-page text, total text, and parsing time.
- `browser-read`: bound navigation duration, response bytes, DOM extraction size, screenshot dimensions, and session lifetime.
- `large-media`: future profile for formats that require heavier parsing or native memory.

The first implementation must derive actual default numbers from existing parser behavior, Electron memory measurements, representative fixtures, and regression tests. Do not copy a single global file-size limit to every format. Until a profile is measured, fail closed with a conservative explicit limit rather than silently accepting unbounded input.

## 2. Responsiveness and scheduling

- Never perform long parsing, decompression, hashing, or DOM extraction synchronously on the Electron main thread or Renderer thread.
- Keep the UI responsive: tool work is asynchronous, progress is emitted at meaningful checkpoints, and cancellation is available while work is in flight.
- Use bounded concurrency. Heavy parsers must use a separate concurrency class from cheap metadata/text operations so several large documents cannot consume all execution slots.
- Apply backpressure: do not queue unlimited pending work or accumulate unbounded intermediate results.
- Prefer streaming, range/section/page-based reads, and incremental output over reading and materializing an entire file/result.
- Do not return a partial result as success without an explicit `truncated` / continuation signal and a clear statement of what was omitted.
- Cancellation must stop the underlying work where the parser supports it; checking an AbortSignal only before starting is insufficient. Always release parser documents, streams, workers, browser sessions, and temporary buffers in `finally` paths.

## 3. JavaScript and Electron runtime compatibility

StarNight is an ES-module JavaScript application with multiple execution environments. Each adapter must document its runtime requirements and must not assume that APIs available in one environment exist in another.

- **Electron main / Node service:** owns filesystem access, project-root validation, native integrations, and orchestration. Keep this layer thin; do not run CPU-heavy parsing on the main event loop.
- **Worker:** owns CPU-heavy or memory-intensive parsing where supported. Use explicit module workers and message contracts; pass bounded data or file handles/paths under the existing project authorization rather than cloning huge buffers between threads.
- **Renderer:** owns presentation and user interaction only. It must not gain arbitrary filesystem access, Node integration, or direct tool execution.
- **Browser context:** is a separate, untrusted web-content environment. It must not inherit Node privileges or project filesystem access.
- Use ES module imports and APIs supported by the pinned Electron-bundled Node version. Avoid accidental dependence on browser globals in Node code, or Node globals in Renderer code.
- Any native addon or optional dependency must be checked against supported OS/architecture and Electron ABI. Prefer pure-JS implementations when their performance and memory profile is acceptable; otherwise provide a tested fallback or an explicit unsupported-platform error.
- CI must validate the packaged Electron runtime, not only the developer's system Node version.

## 4. Shared execution behavior

ToolRuntime remains responsible for the common execution envelope: authorization/scope/schema checks, bounded concurrency, timeout/abort, output schema and result-size checks, and normalized outcomes. Adapters remain responsible for format-specific limits and parser cleanup. ToolGateway continues to own the existing audit/access boundary.

A tool adapter must:

1. Resolve paths through the existing project-scoped path resolver.
2. Check file type and byte size before loading the complete content.
3. Pass the Runtime AbortSignal to filesystem and parser operations when supported.
4. Enforce format-specific work and output budgets during processing.
5. Return stable error codes for unsupported, oversized, corrupt, timed-out, and cancelled inputs.
6. Report bytes/pages/rows processed, elapsed time, truncation, and content hash when useful and safe.
7. Avoid logging document contents, secrets, or full filesystem paths in performance telemetry.
8. Clean up all resources on success, error, timeout, and cancellation.

Do not add an adapter-local execution queue, duplicate permission system, or independent approval path.

## 5. User-visible task experience

Long-running tools should expose:

- queued / running / completed / failed / cancelled states;
- progress in domain units (for example pages, rows, slides, or navigation/extraction stages);
- a working Cancel action;
- a concise explanation when a limit is reached;
- partial output only when explicitly marked as partial/truncated;
- retry guidance only when the failure is actually retryable.

Progress events must be throttled/coalesced. A tool must not flood the database, IPC channel, or Renderer with per-row/per-node updates.

## 6. Validation requirements

Each adapter needs deterministic tests for:

- below-limit, exactly-at-limit, and over-limit input;
- malformed/corrupt input;
- archive expansion / decompression-bomb defenses where applicable;
- maximum work and output truncation;
- cancellation during I/O and during parsing;
- timeout and concurrency saturation;
- path traversal, symlink, and project-scope denial;
- cleanup after success and every failure path;
- responsiveness: the main event loop and UI-facing IPC remain responsive during a heavy fixture;
- packaged Electron compatibility on supported Windows builds (and other supported targets).

Performance tests should record elapsed time, peak RSS where measurable, input bytes, expanded bytes, output bytes, and throughput. Avoid brittle absolute timing assertions in ordinary unit tests; use regression budgets and benchmark reports on stable CI runners.

## 7. Rollout order for PR #36

1. Audit current Office adapters and ToolRuntime defaults against this standard; close unbounded reads and missing cancellation paths before adding more formats.
2. Implement shared, named resource profiles and deterministic enforcement tests without changing Experience semantics or creating a second runtime.
3. Integrate PDF as a read-only production tool using the same Runtime/Gateway path, with page-range extraction and bounded parsing.
4. Integrate Browser read-only navigation/extraction with isolated web contents, bounded sessions, network authorization, and user-visible takeover. Keep clicks, form submission, and external writes behind the existing approval boundary.
5. Run packaged Windows tests with representative small, medium, and near-limit documents; measure memory and responsiveness before raising limits.

## Acceptance rule

No tool is considered production-ready until its correctness, resource limits, cancellation, cleanup, runtime compatibility, and user-visible responsiveness have all been tested. A parser that merely succeeds on a small fixture is not sufficient.
