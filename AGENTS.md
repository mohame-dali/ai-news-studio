<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.
<!-- LOVABLE:END -->

- Active runtime architecture is a React + TypeScript + Vite SPA (`src/`) paired with a standalone Node HTTP server (`server.ts`, `server/apiRouter.ts`, `server/handlers/*`, `server/safeFetch.ts`, `server/security.ts`). Keep local-first project persistence (`IndexedDB` + `localStorage` + JSON export/import) and `e24-modern` styling intact.
- Verify changes with `npm run lint` (`tsc --noEmit`), `npm run build` (`tsc && vite build`), and `npx tsx --test src/lib/*.test.ts` (`node:test`).
- Outbound RSS and article scraping (`server/handlers/scrapingHandler.ts`, `server/safeFetch.ts`) validate URL syntax, literal/numeric/encoded IPs, DNS resolution, and manual redirects (`maxRedirects = 5`, loop detection, per-hop timeouts, bounded response reads).
- The Ollama proxy (`server/handlers/ollamaProxyHandler.ts`) normalizes sub-paths before checking the strict allowlist (`GET /api/tags`, `GET /api/version`, `POST /api/generate`, `POST /api/chat`, plus internal `GET /api/ollama/health`), enforces a `1 MB` JSON body cap, and applies a `180 s` upstream timeout (light probes `GET /api/tags`/`GET /api/version` stay <= `60 s`).
- Video transcoding (`server/handlers/transcodeHandler.ts`) enforces a `150 MB` request body limit, `<= 1,800` frames before base64 decoding, `SIGTERM` -> `SIGKILL` FFmpeg timeout escalation (`120 s`), Windows forward-slash `concat` path normalization, and guaranteed temp-directory cleanup before sending error responses.
- Media caching enforces confined paths and `.meta.json` SHA-256 verification; export authorization requires synchronized approval, media-rights, and AI visual review fingerprints (`src/lib/scriptFingerprint.ts`, `src/lib/editorialGate.ts`, `src/lib/renderedMedia.ts`, `server/handlers/exportAuthHandler.ts`).
- Keep `src/` browser-safe (`node:crypto` must never be imported in `src/`; synchronous fingerprints use FNV-1a 64-bit). Fact extraction and script generation reject unsupported claims rather than inventing filler.
- Do not delete `api/` (referenced by `tests/test_*.py`) or `plugins/` (referenced by `tsconfig.json` and `src/lib/p0cRenderParity.test.ts`).
