#!/usr/bin/env node
// Dependency-free local tests; no API calls.
const assert = require('node:assert/strict');
const { parseArgs, pcmToWav } = require('../bin/chatgptspeak2');

const defaults = parseArgs(['Hallo Welt']);
assert.equal(defaults.model, 'gpt-realtime-2.1-mini');
assert.equal(defaults.voice, 'shimmer');
assert.equal(defaults.format, 'wav');
assert.equal(defaults.text, 'Hallo Welt');

const customized = parseArgs(['-v', 'marin', '-r', 'pcm', '-s', '1.5', '-o', 'out.pcm', '-f', 'text.txt']);
assert.equal(customized.voice, 'marin');
assert.equal(customized.speed, 1.5);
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

console.log('chatgptspeak2 tests passed');
