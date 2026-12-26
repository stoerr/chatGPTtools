#!/usr/bin/env node
// Dependency-free local tests; no API calls.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { parseArgs, pcmToWav, synthesize, playSpeech, splitText, inputText } = require('../bin/chatgptspeak2');

const defaults = parseArgs(['Hallo Welt']);
assert.equal(defaults.model, 'gpt-realtime-2.1-mini');
assert.equal(defaults.voice, 'marin');
assert.equal(defaults.format, 'wav');
assert.equal(defaults.text, 'Hallo Welt');

const customized = parseArgs(['-v', 'marin', '-r', 'pcm', '-o', 'out.pcm', '-f', 'text.txt']);
assert.equal(customized.voice, 'marin');
assert.equal(customized.file, 'text.txt');
assert.equal(customized.output, 'out.pcm');
assert.equal(parseArgs(['--help']).help, true);

for (const args of [['-v', 'invalid'], ['-r', 'mp3'], ['-s', '0'], ['-m'], ['--bogus']]) {
    assert.throws(() => parseArgs(args), undefined, JSON.stringify(args));
}

const pcm = Buffer.from([0x00, 0x00, 0xff, 0x7f]);
const wav = pcmToWav(pcm);
assert.equal(wav.length, 48);
assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
assert.equal(wav.readUInt32LE(4), 40);
assert.equal(wav.readUInt32LE(24), 24000);
assert.equal(wav.readUInt16LE(34), 16);
assert.deepEqual(wav.subarray(44), pcm);




// Prefer the most recent boundary of the highest priority, even when a lower
// priority boundary is closer to the limit. Joining the parts must restore the input.
for (const [text, limit, first] of [
    ['aa\n\nbb. cc\n dd ee', 13, 'aa\n\n'],
    ['aa\n\n\nbb. cc xyz', 12, 'aa\n\n\n'],
    ['aa\r\n \r\nbb. cc xyz', 12, 'aa\r\n \r\n'],
    ['aa\n\nbb\n\ncc xyz', 11, 'aa\n\nbb\n\n'],
    ['aa. bb. cc\n dd ee', 14, 'aa. bb.'],
    ['aa\r\nbb. cc xyz', 12, 'aa\r\nbb.'],
    ['aa\nbb\ncc dd ee', 11, 'aa\nbb\n'],
    ['aa bb cc dd', 8, 'aa bb '],
    ['a1. abc def', 8, 'a1. abc '],
    ['aa.bbb cc zz', 8, 'aa.bbb '],
    ['a.é. xyz abc', 8, 'a.é.'],
    ['abcdefghi', 4, 'abcd'],
    ['😀😀😀😀😀', 4, '😀😀😀😀'],
    ['x'.repeat(4000), 4000, 'x'.repeat(4000)],
    ['a'.repeat(3998) + 'é. remaining', 4000, 'a'.repeat(3998) + 'é.'],
    ['x'.repeat(4001), 4000, 'x'.repeat(4000)]
]) {
    const parts = splitText(text, limit);
    assert.equal(parts[0], first, JSON.stringify(text.slice(0, 40)));
    assert.equal(parts.join(''), text);
    assert.ok(parts.every(part => Array.from(part).length <= limit));
}
assert.deepEqual(splitText(''), []);
assert.deepEqual(splitText('short'), ['short']);
assert.deepEqual(splitText('😀', 3), ['😀']);
for (const length of [1, 499, 500, 501, 999, 1000, 1001, 2501]) {
    const text = 'x'.repeat(length);
    const parts = splitText(text);
    assert.equal(parts.join(''), text, 'No leading text may be discarded: ' + length);
    assert.ok(parts.every(part => Array.from(part).length <= 1000));
}
assert.deepEqual(splitText('abcdefgh', 3), ['abc', 'def', 'gh']);

class MockWebSocket extends EventTarget {
    static latest;
    constructor(url, protocols) {
        super();
        this.url = url;
        this.protocols = protocols;
        this.inputs = [];
        this.callIds = new Set();
        MockWebSocket.latest = this;
        queueMicrotask(() => this.emit({ type: 'session.created' }));
    }

    emit(event) {
        this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(event) }));
    }

    send(json) {
        const event = JSON.parse(json);
        if (event.type === 'session.update') {
            assert.equal(event.session.audio.output.format.rate, 24000);
            assert.equal(event.session.audio.output.voice, 'marin');
            assert.equal(event.session.reasoning.effort, 'minimal');
            queueMicrotask(() => this.emit({ type: 'session.updated' }));
        } else if (event.type === 'response.create') {
            assert.equal(event.response.conversation, 'none');
            assert.deepEqual(event.response.output_modalities, ['audio']);
            assert.equal(event.response.tool_choice, 'none');
            assert.deepEqual(event.response.tools, [{
                type: 'function',
                name: 'fetchText',
                description: 'Returns the text to be read aloud.',
                parameters: { type: 'object', properties: {}, additionalProperties: false }
            }]);
            assert.equal(event.response.input.length, 3);
            const [call, result, request] = event.response.input;
            assert.equal(call.type, 'function_call');
            assert.equal(call.name, 'fetchText');
            assert.equal(call.status, 'completed');
            assert.deepEqual(JSON.parse(call.arguments), {});
            assert.match(call.call_id, /^call_fetchText_\d+$/);
            assert.ok(!this.callIds.has(call.call_id), 'Unique tool call per part');
            this.callIds.add(call.call_id);
            assert.equal(result.type, 'function_call_output');
            assert.equal(result.call_id, call.call_id);
            assert.equal(result.status, 'completed');
            assert.equal(typeof result.output, 'string');
            assert.deepEqual(request, {
                type: 'message',
                role: 'user',
                content: [{ type: 'input_text', text: 'Read aloud exactly the text returned by fetchText.' }]
            });
            this.inputs.push(result.output);
            this.started = true;
        }
    }

    audio(bytes) {
        this.emit({ type: 'response.output_audio.delta', delta: bytes.toString('base64') });
    }

    done(status = 'completed') {
        this.emit({ type: 'response.done', response: { status } });
    }

    close() {
        this.closed = true;
    }
}

async function waitFor(predicate, message) {
    const deadline = Date.now() + 5000;
    while (!(await predicate())) {
        if (Date.now() >= deadline) throw new Error(message);
        await delay(10);
    }
}

async function nextRequest() {
    await waitFor(() => MockWebSocket.latest?.started, 'No response.create event');
    const ws = MockWebSocket.latest;
    MockWebSocket.latest = null;
    return ws;
}

async function streamingTests() {
    const originalFetch = globalThis.fetch;
    const originalWebSocket = globalThis.WebSocket;
    const originalPath = process.env.PATH;
    const originalCapture = process.env.SPEAK_TEST_CAPTURE;
    const originalFail = process.env.SPEAK_TEST_FAIL;
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'chatgptspeak2-test-'));
    const capture = path.join(tempDir, 'received.pcm');
    let requests = 0;
    try {
        globalThis.fetch = async (url, init) => {
            assert.equal(url, 'https://api.openai.com/v1/realtime/client_secrets');
            assert.equal(init.headers.Authorization, 'Bearer test-key');
            requests++;
            return new Response(JSON.stringify({ value: 'test-secret' }));
        };
        globalThis.WebSocket = MockWebSocket;
        // The fake play command is a real subprocess reading stdin, without an audio device.
        await fs.writeFile(path.join(tempDir, 'play'), `#!${process.execPath}
const fs = require('node:fs');
process.stdin.on('data', chunk => {
    fs.appendFileSync(process.env.SPEAK_TEST_CAPTURE, chunk);
    if (process.env.SPEAK_TEST_FAIL === '1') process.exit(7);
});
`, { mode: 0o755 });
        process.env.PATH = tempDir;
        process.env.SPEAK_TEST_CAPTURE = capture;

        const chunks = [Buffer.from([1, 2, 3, 4]), Buffer.from([5, 6, 7, 8])];
        // No real API requests: the mock will not send response.done until the player
        // has already received the first chunk through its stdin.
        const longText = 'a'.repeat(999) + '. remaining text';
        const expectedParts = splitText(longText);
        assert.equal(expectedParts.length, 2);
        let finished = false;
        const playback = playSpeech(longText, defaults, 'test-key').then(() => { finished = true; });
        playback.catch(() => {});
        const ws = await nextRequest();
        assert.deepEqual(ws.inputs, [expectedParts[0]]);
        ws.audio(chunks[0]);
        await waitFor(async () => {
            const received = await fs.readFile(capture).catch(error => {
                if (error.code === 'ENOENT') return null;
                throw error;
            });
            return received?.equals(chunks[0]);
        }, 'Audio did not reach player before response.done');
        assert.equal(finished, false);
        ws.done();
        assert.equal(ws.closed, undefined);
        assert.deepEqual(ws.inputs, expectedParts);
        assert.equal(finished, false);
        ws.audio(chunks[1]);
        ws.done();
        await playback;
        assert.equal(ws.closed, true);
        assert.deepEqual(await fs.readFile(capture), Buffer.concat(chunks));
        assert.equal(requests, 1, 'Only one session for both chunks');

        // File-output mode must still collect all PCM chunks.
        const buffered = synthesize(longText, defaults, 'test-key');
        const bufferedWs = await nextRequest();
        bufferedWs.audio(chunks[0]);
        bufferedWs.done();
        assert.deepEqual(bufferedWs.inputs, expectedParts);
        bufferedWs.audio(chunks[1]);
        bufferedWs.done();
        assert.deepEqual(await buffered, Buffer.concat(chunks));
        assert.equal(bufferedWs.closed, true);

        // Short literal input and short files must reach the API unchanged.
        const shortFile = path.join(tempDir, 'short.txt');
        await fs.writeFile(shortFile, 'Short file.');
        for (const shortText of [
            'Hello!',
            'She said "read this".\nNext line: ä 😀',
            await inputText(parseArgs(['-f', shortFile]))
        ]) {
            const shortAudio = synthesize(shortText, defaults, 'test-key');
            const shortWs = await nextRequest();
            assert.deepEqual(shortWs.inputs, [shortText]);
            shortWs.audio(chunks[0]);
            shortWs.done();
            assert.deepEqual(await shortAudio, chunks[0]);
            assert.equal(shortWs.closed, true);
        }
        await assert.rejects(synthesize('   ', defaults, 'test-key'), /Input text is empty/);

        // Each response must independently contain valid PCM.
        const emptyPart = synthesize(longText, defaults, 'test-key');
        const emptyRejected = assert.rejects(emptyPart, /No valid 16-bit PCM/);
        const emptyWs = await nextRequest();
        emptyWs.audio(chunks[0]);
        emptyWs.done();
        emptyWs.done();
        await emptyRejected;
        assert.equal(emptyWs.closed, true);

        // A failed player must abort synthesis rather than wait for response.done.
        process.env.SPEAK_TEST_FAIL = '1';
        const failingPlayback = playSpeech('hello', defaults, 'test-key');
        const failed = assert.rejects(failingPlayback, /SoX play|EPIPE|stream/i);
        const failingWs = await nextRequest();
        failingWs.audio(chunks[0]);
        await failed;
        assert.equal(failingWs.closed, true);
        delete process.env.SPEAK_TEST_FAIL;

        // An incomplete API response must fail even if some audio was received.
        const apiFailure = playSpeech('hello', defaults, 'test-key');
        const rejected = assert.rejects(apiFailure, /did not complete/);
        const apiWs = await nextRequest();
        apiWs.audio(chunks[0]);
        apiWs.done('incomplete');
        await rejected;
        assert.equal(apiWs.closed, true);

        // Failure to find the player must not start a billable request.
        await fs.unlink(path.join(tempDir, 'play'));
        const requestCount = requests;
        await assert.rejects(playSpeech('hello', defaults, 'test-key'), /SoX play not found/);
        assert.equal(requests, requestCount);
    } finally {
        globalThis.fetch = originalFetch;
        globalThis.WebSocket = originalWebSocket;
        for (const [key, value] of Object.entries({
            PATH: originalPath,
            SPEAK_TEST_CAPTURE: originalCapture,
            SPEAK_TEST_FAIL: originalFail
        })) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        await fs.rm(tempDir, { recursive: true, force: true });
    }
}

streamingTests().then(() => console.log('chatgptspeak2 tests passed')).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
