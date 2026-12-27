import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import ffmpegStatic from 'ffmpeg-static';

const execFileAsync = promisify(execFile);

export function resolveFfmpegPath(configuredPath) {
    if (configuredPath) { return configuredPath; }
    return ffmpegStatic && existsSync(ffmpegStatic) ? ffmpegStatic : 'ffmpeg';
}

export async function analyzeVolume(audiofile, ffmpegPath) {
    const {stderr} = await execFileAsync(resolveFfmpegPath(ffmpegPath), [
        '-hide_banner', '-nostdin', '-nostats', '-i', audiofile,
        '-filter_complex', 'volumedetect', '-f', 'null', '-'
    ]);
    const mean = stderr.match(/mean_volume: (-?[0-9.]+|-inf) dB/);
    const max = stderr.match(/max_volume: (-?[0-9.]+|-inf) dB/);
    if (!mean || !max) { throw new Error('FFmpeg did not return volume measurements.'); }
    const parseVolume = value => value === '-inf' ? -Infinity : Number(value);
    return {mean_volume: parseVolume(mean[1]), max_volume: parseVolume(max[1])};
}
