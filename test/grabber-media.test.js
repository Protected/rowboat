import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import FFmpeg from 'ffmpeg-fluent/compat';

import Grabber from '../behavior/Grabber.js';
import { analyzeVolume } from '../behavior/Grabber/loudness.js';

async function collect(stream) {
    const chunks = [];
    for await (const chunk of stream) { chunks.push(chunk); }
    return Buffer.concat(chunks);
}

test('YouTube metadata and audio are shared between chapter downloads', async () => {
    const grabber = Object.create(Grabber.prototype);
    grabber._cache = {};
    let lookups = 0, downloads = 0;
    const info = {
        videoDetails: {
            id: 'video', lengthSeconds: 30,
            chapters: Object.freeze([{title: 'First', startTime: 0}, {title: 'Second', startTime: 12}])
        }
    };
    grabber._youtube = {
        getInfo: async () => { lookups++; return info; },
        download: (value, options) => {
            downloads++;
            assert.equal(value, info);
            assert.deepEqual(options.filter, {hasAudio: true, hasVideo: false});
            return Readable.from([Buffer.from('audio'), Buffer.from(' data')]);
        }
    };
    const [first, second] = await Promise.all([grabber.youtubeInfo('url'), grabber.youtubeInfo('url')]);
    assert.equal(first, second);
    assert.equal(lookups, 1);
    assert.deepEqual(await grabber.youtubeChapters('url'), [
        {title: 'First', start_time: 0, end_time: 12},
        {title: 'Second', start_time: 12, end_time: 30}
    ]);
    const a = grabber.youtubeDownload('url');
    const b = grabber.youtubeDownload('url');
    const results = await Promise.all([collect(a), collect(b)]);
    assert.deepEqual(results.map(x => x.toString()), ['audio data', 'audio data']);
    assert.equal((await collect(grabber.youtubeDownload('url'))).toString(), 'audio data');
    assert.equal(downloads, 1);
});

function testWav() {
    const samples = 44100;
    const wav = Buffer.alloc(44 + samples * 2);
    wav.write('RIFF', 0);
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(44100, 24);
    wav.writeUInt32LE(88200, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(samples * 2, 40);
    for (let i = 0; i < samples; i++) {
        wav.writeInt16LE(Math.round(4000 * Math.sin(2 * Math.PI * 440 * i / 44100)), 44 + i * 2);
    }
    return wav;
}

test('FFmpeg compatibility supports probing, reformatting, and volume analysis', async (t) => {
    if (spawnSync('ffmpeg', ['-version']).status !== 0 || spawnSync('ffprobe', ['-version']).status !== 0) {
        t.skip('System ffmpeg and ffprobe are required for the integration test');
        return;
    }
    const directory = await mkdtemp(join(tmpdir(), 'rowboat-media-'));
    t.after(() => rm(directory, {recursive: true, force: true}));
    const input = join(directory, 'sample.wav');
    await writeFile(input, testWav());
    FFmpeg.setFfmpegPath('ffmpeg');
    FFmpeg.setFfprobePath('ffprobe');
    const info = await new Promise((resolve, reject) => {
        FFmpeg(input).ffprobe((error, result) => error ? reject(error) : resolve(result));
    });
    assert.equal(info.format.duration, 1);
    const volume = await analyzeVolume(input, 'ffmpeg');
    assert.ok(Number.isFinite(volume.mean_volume));
    const streamed = new FFmpeg(Readable.from([testWav()])).seekInput(0.1).duration(0.5).format('flac').pipe();
    assert.equal((await collect(streamed)).subarray(0, 4).toString(), 'fLaC');
    const grabber = Object.create(Grabber.prototype);
    grabber._preparing = 0;
    grabber._usage = 0;
    grabber.param = key => ({downloadPath: directory})[key];
    const song = await grabber.reformat({hash: 'sample', format: 'wav'}, 'flac');
    const converted = await readFile(join(directory, song.hash + '.flac'));
    assert.equal(converted.subarray(0, 4).toString(), 'fLaC');
});
