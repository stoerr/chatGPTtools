# chatgptspeak2

Alternative to [chatgptspeak](../bin/chatgptspeak) using the OpenAI Realtime API and
`gpt-realtime-2.1-mini` for text-to-speech. The original CLI is unchanged.

Requires **Node.js 22.4+** and no npm dependencies. Reads `OPENAI_API_KEY` or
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

By default, it plays the audio on macOS using `afplay`; use `-o` to
write a file on any platform. Output is **24 kHz mono 16-bit little-endian PCM**
(`-r pcm`) or PCM wrapped in a WAV container (`-r wav`, default).
Realtime does not natively return MP3, Opus, AAC, or FLAC, so these formats
aren't accepted; convert WAV separately if necessary.

`-s` is a best-effort speaking-speed instruction, **not** a precise
speed control like the legacy Speech API. Text is synthesized in an
out-of-band response to avoid retaining conversation history. The model
is generative and cannot guarantee verbatim speech.

The default request timeout is 120 seconds. API usage is billed and
live integration testing requires a valid key; offline tests do not
make any API calls. Do not expose the permanent API key in browsers.

API references:
- https://developers.openai.com/api/docs/guides/voice-websockets
- https://developers.openai.com/api/reference/resources/realtime/client-events
- https://developers.openai.com/api/reference/resources/realtime/server-events
