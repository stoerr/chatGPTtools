# chatgptspeak2

Alternative to [chatgptspeak](../bin/chatgptspeak) using the OpenAI Realtime API and
`gpt-realtime-2.1-mini` for text-to-speech. The original CLI is unchanged.

Requires **Node.js 22.4+** and no npm dependencies. For automatic playback,
install SoX (`brew install sox` on macOS); file output does not require SoX. Reads `OPENAI_API_KEY` or
`~/.openai-api-key.txt`, like `chatgptspeak`. Connections use a short-lived
Realtime client secret issued with the permanent API key; only the ephemeral
secret is sent over the native WebSocket.

```sh
bin/chatgptspeak2 "Hallo Welt!"
echo "Hello" | bin/chatgptspeak2 -o hello.wav
bin/chatgptspeak2 -f text.txt -v marin -o text.wav
bin/chatgptspeak2 -r pcm -o speech.pcm "Raw PCM output"
bin/chatgptspeak2 -i "Speak in a calm voice." "Read this aloud"
bin/chatgptspeak2 -h
node test/chatgptspeak2.test.js
```

By default, it streams decoded audio chunks directly to SoX's `play` command
as they arrive, so playback starts before the Realtime response completes. The
command waits for both successful synthesis and the end of playback. On an API
or player failure it stops the stream and reports an error (some audio may
already have been heard).

Use `-o` to write the complete file instead of playing it. Output is **24 kHz
mono 16-bit little-endian PCM** (`-r pcm`) or PCM wrapped in a WAV container
(`-r wav`, default). The `-r` setting applies only to file output.
Realtime does not natively return MP3, Opus, AAC, or FLAC, so these formats
aren't accepted; convert WAV separately if necessary.

Text is synthesized in an out-of-band response to avoid retaining conversation
history. The default voice is `marin`; the session uses minimal reasoning.
`-i` replaces the default read-verbatim instruction. The model is generative
and cannot guarantee verbatim speech; `-s` is not supported.

The default request timeout is 120 seconds. API usage is billed and
live integration testing requires a valid key; offline tests do not
make any API calls. The streaming tests use a mock WebSocket and a fake player
subprocess to verify that audio reaches the player before `response.done`.
Do not expose the permanent API key in browsers.

API references:
- https://developers.openai.com/api/docs/guides/voice-websockets
- https://developers.openai.com/api/reference/resources/realtime/client-events
- https://developers.openai.com/api/reference/resources/realtime/server-events
