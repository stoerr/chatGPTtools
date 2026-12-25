# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Guidance for this subdirectory: the **Dictation App** (`docs/dictation/`), a static, client-side web app that transcribes speech into a textarea. For the surrounding repo (build, tests, bin/ CLI conventions) see the top-level `CLAUDE.md` and `AGENTS.md`. This directory is pure front-end — no build step; `index.html` + `dictation.js` are loaded directly.

## What this app does

Two transcription engines, chosen by the mode dropdown:
- **Whisper mode** (default): records mic audio, uploads it to the OpenAI `https://api.openai.com/v1/audio/transcriptions` endpoint (`model: gpt-transcribe`) for transcription. The API key comes from `localStorage` or a prompt; it is not bundled, so the app needs the user's own key.
- **Browser mode**: uses the Web Speech API (`window.SpeechRecognition`) — no API key, runs locally. Continuous dictation and the language dropdown are available only here.

Beyond dictation it can also **read** the text aloud via the Web Speech synthesis API, and **process** selected text through an arbitrary prompt (chat completions) with a saved-prompt history.

## Core mechanics (dictation.js)

Everything lives in one file, `dictation.js`, an IIFE-style constant-per-element setup (`dictation.js:2`). All element IDs use the `hps-chatgpt-` prefix.

- **Push-to-talk**: pressing Dictate / hotkey (`Command+Ctrl+T`) starts recording; releasing sends the audio. Whisper path: `startWhisperRecording` → `stopWhisperRecording` → multipart form POST. Browser path: `startBrowserRecognition`/`stopBrowserRecognition`. ABPC pointer-capture noise. `activeProvider` tracks which engine is recording (Whisper/none).
- **Whisper prompt trick** (`dictation.js:323`): the text already before the cursor (plus the terms field, separated by `-` lines) is submitted as the `prompt` parameter to whisper to improve accuracy on already-written text. Preserve this when editing.
- **Fixup** (`fixupText`) sends the current text to the chat API with a fix prompt; **Process** (`processText`) sends selected/full text with an arbitrary user prompt — both hit a chat completions-style call and require the API key.

## State persistence (recent, important)

State (textarea content, relevant terms, language, view, mode) is saved two ways:
- **localStorage** under `net-stoerr-chatgpt-dictation-*` keys (`dictation.js:83`).
- **URL `#anchor`** — the full state is compressed/encoded into the hash so a copied link shares the whole text. The **anchor takes precedence over localStorage** on load and is mirrored back into localStorage (`dictation.js:768`, `restoreStateFromAnchor`). Anchor writes are debounced via `anchorTimer`; each save sets `updated: Date.now()` to keep share links fresh. See commits `4e59bdf`, `db1cf22`.

When changing persistence, keep anchor-share links working and don't break the anchor-over-localStorage precedence.

## Design notes & gotchas

- **Generated code**: this app was largely produced by ChatGPT (see `README.md` and `spec/DictationApp.html`). Read `spec/spec.md`, `spec/simplechatcompletionspec.md`, `spec/whisperspec.md` for intent. A human did a robustness pass afterward — expect pragmatic/imperative style, not a framework.
- **No build/test runner** here: validate by opening `index.html` in a browser (whisper needs a real key; browser mode can be tested without one).
- Bootstrap 4 via CDN; the `<style>` block handles responsive footer layout.
- API key handling is client-side only; never log or send it anywhere except the OpenAI endpoints.
