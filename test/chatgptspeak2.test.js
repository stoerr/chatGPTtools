#!/usr/bin/env node
// Dependency-free local tests; no API calls.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { parseArgs, pcmToWav, synthesize, playSpeech } = require('../bin/chatgptspeak2');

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



class MockWebSocket extends EventTarget {
    static latest;
    constructor(url, protocols) {
        super();
        this.url = url;
        this.protocols = protocols;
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
        let finished = false;
        const playback = playSpeech('hello', defaults, 'test-key').then(() => { finished = true; });
        playback.catch(() => {});
        const ws = await nextRequest();
        ws.audio(chunks[0]);
        await waitFor(async () => {
            const received = await fs.readFile(capture).catch(error => {
                if (error.code === 'ENOENT') return null;
                throw error;
            });
            return received?.equals(chunks[0]);
        }, 'Audio did not reach player before response.done');
        assert.equal(finished, false);
        ws.audio(chunks[1]);
        ws.done();
        await playback;
        assert.equal(ws.closed, true);
        assert.deepEqual(await fs.readFile(capture), Buffer.concat(chunks));

        // File-output mode must still collect all PCM chunks.
        const buffered = synthesize('hello', defaults, 'test-key');
        const bufferedWs = await nextRequest();
        bufferedWs.audio(chunks[0]);
        bufferedWs.audio(chunks[1]);
        bufferedWs.done();
        assert.deepEqual(await buffered, Buffer.concat(chunks));
        assert.equal(bufferedWs.closed, true);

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
