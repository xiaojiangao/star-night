import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  createVideoAdapter,
  createVideoToolDefinitions,
  registerVideoTools,
} from '../src/core/tools/video-adapter.js';

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'starnight-video-test-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('createVideoToolDefinitions exposes all 6 video capabilities and registers cleanly', () => {
  const registered = [];
  const count = registerVideoTools({
    register(def) {
      registered.push(def.name);
    },
  });
  assert.equal(count, 6);
  assert.deepEqual(registered, [
    'video.detect_ffmpeg',
    'video.get_metadata',
    'video.extract_frames',
    'video.extract_audio',
    'video.trim_clip',
    'video.concat_clips',
  ]);
  assert.equal(createVideoToolDefinitions().length, 6);
});

test('detectFfmpeg degrades gracefully when binaries are missing', async () => {
  const adapter = createVideoAdapter({
    execFileImpl: async () => {
      const err = new Error('not found');
      err.code = 'ENOENT';
      throw err;
    },
  });
  const res = await adapter.detectFfmpeg();
  assert.equal(res.ok, true);
  assert.equal(res.data.ffmpeg.available, false);
  assert.equal(res.data.ffmpeg.error, 'DEPENDENCY_MISSING');
  assert.equal(res.data.ffprobe.available, false);
});

test('getMetadata parses ffprobe JSON output and handles missing input file', async () => {
  await withTempDir(async (dir) => {
    const sample = path.join(dir, 'clip.mp4');
    await fs.writeFile(sample, 'stub', 'utf8');

    const adapter = createVideoAdapter({
      execFileImpl: async () => ({
        stdout: JSON.stringify({
          format: { format_name: 'mov,mp4', duration: '12.5', size: '1024', bit_rate: '65536' },
          streams: [
            { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, avg_frame_rate: '30/1' },
            { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000' },
          ],
        }),
        stderr: '',
      }),
    });

    const missing = await adapter.getMetadata({ inputPath: path.join(dir, 'nope.mp4') });
    assert.equal(missing.ok, false);
    assert.equal(missing.error.code, 'ENOENT');

    const meta = await adapter.getMetadata({ inputPath: sample });
    assert.equal(meta.ok, true);
    assert.equal(meta.data.width, 1920);
    assert.equal(meta.data.height, 1080);
    assert.equal(meta.data.fps, 30);
    assert.equal(meta.data.hasAudio, true);
    assert.equal(meta.data.durationSec, 12.5);
  });
});

test('extractFrames, extractAudio, trimClip, and concatClips invoke ffmpeg with safe arg arrays', async () => {
  await withTempDir(async (dir) => {
    const clip1 = path.join(dir, 'a.mp4');
    const clip2 = path.join(dir, 'b.mp4');
    await fs.writeFile(clip1, 'a', 'utf8');
    await fs.writeFile(clip2, 'b', 'utf8');

    const calls = [];
    const adapter = createVideoAdapter({
      execFileImpl: async (bin, args) => {
        calls.push({ bin, args });
        return { stdout: '', stderr: '' };
      },
    });

    const framesDir = path.join(dir, 'frames');
    const fr = await adapter.extractFrames({
      inputPath: clip1,
      outputDir: framesDir,
      timestampsSec: [1, 3.5],
      format: 'jpg',
    });
    assert.equal(fr.ok, true);
    assert.equal(fr.data.count, 2);

    const aud = await adapter.extractAudio({
      inputPath: clip1,
      outputPath: path.join(dir, 'audio.wav'),
    });
    assert.equal(aud.ok, true);

    const badTrim = await adapter.trimClip({
      inputPath: clip1,
      outputPath: path.join(dir, 'bad.mp4'),
      startSec: 10,
      endSec: 5,
    });
    assert.equal(badTrim.ok, false);
    assert.equal(badTrim.error.code, 'INVALID_ARGS');

    const trim = await adapter.trimClip({
      inputPath: clip1,
      outputPath: path.join(dir, 'trim.mp4'),
      startSec: 2,
      endSec: 8,
    });
    assert.equal(trim.ok, true);
    assert.equal(trim.data.durationSec, 6);

    const concat = await adapter.concatClips({
      inputPaths: [clip1, clip2],
      outputPath: path.join(dir, 'merged.mp4'),
    });
    assert.equal(concat.ok, true);
    assert.equal(concat.data.count, 2);
    assert.ok(calls.length >= 5);
  });
});
