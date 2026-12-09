# CLAUDE.md — ChatGPT Bookmarklet

Standalone browser bookmarklet (no build step). Scope: this directory only.

## Files
- `index.html` — generator page; builds the `javascript:` bookmark with embedded API key / backend JSON.
- `ChatGPTBookmarklet.js` — bootstrap loader; fetches `ChatGPTBookmarklet.html`, injects CSS/JS, appends dialog.
- `ChatGPTBookmarklet.html` — dialog markup (ids prefixed `hps-chatgpt-`).
- `ChatGPTBookmarklet-impl.js` — UI logic: submit, history, conversation mode, backend/model selection.
- `ChatGPTBookmarklet-lib.js` — content extraction, markdown rendering, API calls, clipping, voice input.
- `ChatGPTBookmarklet-data.js` — predefined prompts, help text.
- `ChatGPTBookmarklet.css` — styles.
- `html2canvas.min.js` — third-party, do not edit.
- `README.md` — user documentation; `CHAT.md`, `ideas.txt` — notes.

## Rules
- **Cache busting**: `CACHE_BUST` in `ChatGPTBookmarklet.js` (currently `v20261209r`) must be bumped whenever any html/css/js loaded at runtime changes. Otherwise browsers serve stale files.
- **Conversation input rule**: when the "conversation" checkbox is on, the input field is cleared only if its content is unmodified since the last request sent to the AI. If the user has edited it since then, keep it.
  - Implemented via `inputBaseline` (set on each AI request, on history restore, on leaving conversation, reset in `newChat`) and `isInputUnmodified()` in `ChatGPTBookmarklet-impl.js`. An unsent edit stays in the input; the edited text is not moved into the transcript.
- Configuration is embedded into the bookmarklet code (no runtime config store); the generator (`index.html`) must stay in sync with the config schema in `README.md`.
- Keep the dialog self-contained: no dependencies on the host page beyond the DOM; z-indexes are sanitized in the loader.
- IDs in HTML use the prefix `hps-chatgpt-`.
- Errors: log via `console.error` in the loader and show `Error: <message>` in the answer area, as existing code does.

## API
- Requests go to `POST {baseUrl}/responses` (Responses API), `store: false`, `truncation: "auto"`. Not Chat Completions.
- Search button toggles the hosted `web_search` tool; Code/Programmatic checkboxes add `code_interpreter` / `programmatic_tool_calling`; Verbosity select sends `text.verbosity` only when set.
- `reasoning.summary: "concise"` is sent only for reasoning models (`isReasoningModel` in lib.js).
- Model list filter default is in `ChatGPTBookmarklet-impl.js` (`modelIncludeRegex`).

## Testing
No automated tests in this directory. Verify manually by loading the generated bookmarklet on a page and checking submit, conversation toggle, back/forward history, and backend/model switching.
