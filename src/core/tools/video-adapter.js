/**
 * Video Tool Adapter (`src/core/tools/video-adapter.js`)
 *
 * Lightweight, zero-dependency wrapper around local `ffmpeg` / `ffprobe`.
 * Uses `execFile` with strict argument arrays (never shell string interpolation)
 * and degrades gracefully with structured `ToolResult` errors when binaries
 * are not installed on the current machine.
 *
 * Intended to be registered into `createOfficeBrowserToolRegistry()` or routed
 * to a `worker-node` tagged with `has:ffmpeg` via the registry coordinator.
 */

import { execFile as nodeExecFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(nodeExecFile);

const ok = (data) => ({ ok: true, data });
const fail = (code, message, detail = null) => ({
  ok: false,
  error: detail !== null ? { code, message, detail } : { code, message },
});

function parseFrameRate(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const parts = raw.split('/').map(Number);
  if (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1]) && parts[1] > 0) {
    return Number((parts[0] / parts[1]).toFixed(3));
  }
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function normalizeMissingBinaryError(bin, err) {
  if (err?.code === 'ENOENT') {
    return fail(
      'DEPENDENCY_MISSING',
      `${bin} is not installed or not on PATH`,
      { binary: bin, installHint: 'Install ffmpeg (macOS: brew install ffmpeg; Win: winget install Gyan.FFmpeg)' },
    );
  }
  return fail('EXEC_FAILED', err?.message || `${bin} execution failed`, {
    binary: bin,
    stderr: err?.stderr ? String(err.stderr).slice(0, 800) : null,
  });
}

async function ensureReadableFile(filePath, label = 'inputPath') {
  if (!filePath || typeof filePath !== 'string') {
    return fail('INVALID_ARGS', `${label} must be a non-empty file path`);
  }
  try {
    await fs.access(filePath);
    return null;
  } catch {
    return fail('ENOENT', `Input file not found: ${filePath}`, { path: filePath });
  }
}

export function createVideoAdapter({
  ffmpegBin = process.env.FFMPEG_PATH || 'ffmpeg',
  ffprobeBin = process.env.FFPROBE_PATH || 'ffprobe',
  timeoutMs = 120_000,
  execFileImpl = execFileAsync,
} = {}) {
  async function runBinary(bin, args) {
    try {
      const result = await execFileImpl(bin, args, {
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
      });
      return {
        ok: true,
        stdout: String(result?.stdout ?? ''),
        stderr: String(result?.stderr ?? ''),
      };
    } catch (err) {
      return normalizeMissingBinaryError(bin, err);
    }
  }

  async function detectFfmpeg() {
    const [ffmpegRes, ffprobeRes] = await Promise.all([
      runBinary(ffmpegBin, ['-version']),
      runBinary(ffprobeBin, ['-version']),
    ]);

    const firstLine = (text) => (text ? text.split(/\r?\n/)[0].trim() : null);
    return ok({
      ffmpeg: {
        available: ffmpegRes.ok,
        binary: ffmpegBin,
        version: ffmpegRes.ok ? firstLine(ffmpegRes.stdout) : null,
        error: ffmpegRes.ok ? null : ffmpegRes.error?.code,
      },
      ffprobe: {
        available: ffprobeRes.ok,
        binary: ffprobeBin,
        version: ffprobeRes.ok ? firstLine(ffprobeRes.stdout) : null,
        error: ffprobeRes.ok ? null : ffprobeRes.error?.code,
      },
    });
  }

  async function getMetadata({ inputPath, path: altPath } = {}) {
    const target = inputPath || altPath;
    const fileErr = await ensureReadableFile(target);
    if (fileErr) return fileErr;

    const res = await runBinary(ffprobeBin, [
      '-v', 'quiet',
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      target,
    ]);
    if (!res.ok) return res;

    let parsed;
    try {
      parsed = JSON.parse(res.stdout || '{}');
    } catch {
      return fail('PARSE_ERROR', 'Failed to parse ffprobe JSON output');
    }

    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const videoStream = streams.find((s) => s.codec_type === 'video') ?? null;
    const audioStream = streams.find((s) => s.codec_type === 'audio') ?? null;
    const fmt = parsed.format ?? {};

    return ok({
      path: target,
      formatName: fmt.format_name ?? null,
      durationSec: fmt.duration ? Number(fmt.duration) : null,
      sizeBytes: fmt.size ? Number(fmt.size) : null,
      bitRate: fmt.bit_rate ? Number(fmt.bit_rate) : null,
      hasVideo: Boolean(videoStream),
      hasAudio: Boolean(audioStream),
      width: videoStream?.width ?? null,
      height: videoStream?.height ?? null,
      fps: parseFrameRate(videoStream?.avg_frame_rate || videoStream?.r_frame_rate),
      videoCodec: videoStream?.codec_name ?? null,
      audioCodec: audioStream?.codec_name ?? null,
      sampleRate: audioStream?.sample_rate ? Number(audioStream.sample_rate) : null,
      streamCount: streams.length,
    });
  }

  async function extractFrames({
    inputPath,
    path: altPath,
    outputDir,
    intervalSec = 5,
    maxFrames = 24,
    format = 'png',
    timestampsSec = null,
  } = {}) {
    const target = inputPath || altPath;
    const fileErr = await ensureReadableFile(target);
    if (fileErr) return fileErr;
    if (!outputDir || typeof outputDir !== 'string') {
      return fail('INVALID_ARGS', 'outputDir is required');
    }

    const safeExt = format === 'jpg' || format === 'jpeg' ? 'jpg' : 'png';
    await fs.mkdir(outputDir, { recursive: true });
    const frames = [];

    if (Array.isArray(timestampsSec) && timestampsSec.length > 0) {
      const capped = timestampsSec.slice(0, maxFrames);
      for (let i = 0; i < capped.length; i += 1) {
        const ts = Number(capped[i]);
        if (!Number.isFinite(ts) || ts < 0) continue;
        const outPath = path.join(outputDir, `frame_${String(i + 1).padStart(3, '0')}.${safeExt}`);
        const res = await runBinary(ffmpegBin, [
          '-y',
          '-ss', String(ts),
          '-i', target,
          '-frames:v', '1',
          outPath,
        ]);
        if (!res.ok) return res;
        frames.push({ path: outPath, timestampSec: ts });
      }
      return ok({ outputDir, count: frames.length, frames });
    }

    const safeInterval = Math.max(0.25, Number(intervalSec) || 5);
    const pattern = path.join(outputDir, `frame_%03d.${safeExt}`);
    const res = await runBinary(ffmpegBin, [
      '-y',
      '-i', target,
      '-vf', `fps=1/${safeInterval}`,
      '-frames:v', String(Math.max(1, Number(maxFrames) || 24)),
      pattern,
    ]);
    if (!res.ok) return res;

    const files = (await fs.readdir(outputDir))
      .filter((name) => name.startsWith('frame_') && name.endsWith(`.${safeExt}`))
      .sort()
      .map((name, idx) => ({
        path: path.join(outputDir, name),
        timestampSec: Number((idx * safeInterval).toFixed(2)),
      }));

    return ok({ outputDir, count: files.length, frames: files });
  }

  async function extractAudio({
    inputPath,
    path: altPath,
    outputPath,
    format = 'wav',
    sampleRate = 16_000,
    channels = 1,
  } = {}) {
    const target = inputPath || altPath;
    const fileErr = await ensureReadableFile(target);
    if (fileErr) return fileErr;
    if (!outputPath || typeof outputPath !== 'string') {
      return fail('INVALID_ARGS', 'outputPath is required');
    }

    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    const args = ['-y', '-i', target, '-vn'];
    if (format === 'wav') {
      args.push('-acodec', 'pcm_s16le', '-ar', String(sampleRate), '-ac', String(channels));
    } else if (format === 'mp3') {
      args.push('-acodec', 'libmp3lame', '-q:a', '4');
    } else if (format === 'm4a') {
      args.push('-acodec', 'aac', '-b:a', '128k');
    }
    args.push(outputPath);

    const res = await runBinary(ffmpegBin, args);
    if (!res.ok) return res;
    return ok({ inputPath: target, outputPath, format, sampleRate, channels });
  }

  async function trimClip({
    inputPath,
    path: altPath,
    outputPath,
    startSec = 0,
    durationSec = null,
    endSec = null,
    reencode = false,
  } = {}) {
    const target = inputPath || altPath;
    const fileErr = await ensureReadableFile(target);
    if (fileErr) return fileErr;
    if (!outputPath || typeof outputPath !== 'string') {
      return fail('INVALID_ARGS', 'outputPath is required');
    }

    const start = Math.max(0, Number(startSec) || 0);
    let dur = durationSec !== null ? Number(durationSec) : null;
    if (dur === null && endSec !== null) {
      dur = Number(endSec) - start;
    }
    if (dur !== null && (!Number.isFinite(dur) || dur <= 0)) {
      return fail('INVALID_ARGS', 'Clip duration (or endSec - startSec) must be > 0');
    }

    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    const args = ['-y', '-ss', String(start), '-i', target];
    if (dur !== null) args.push('-t', String(dur));
    if (!reencode) args.push('-c', 'copy');
    args.push(outputPath);

    const res = await runBinary(ffmpegBin, args);
    if (!res.ok) return res;
    return ok({ inputPath: target, outputPath, startSec: start, durationSec: dur, reencode });
  }

  async function concatClips({ inputPaths, outputPath, reencode = false } = {}) {
    if (!Array.isArray(inputPaths) || inputPaths.length < 2) {
      return fail('INVALID_ARGS', 'concatClips requires at least 2 inputPaths');
    }
    if (!outputPath || typeof outputPath !== 'string') {
      return fail('INVALID_ARGS', 'outputPath is required');
    }

    for (const p of inputPaths) {
      const fileErr = await ensureReadableFile(p, 'inputPaths[]');
      if (fileErr) return fileErr;
    }

    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'starnight-concat-'));
    const listFile = path.join(tempDir, 'list.txt');

    try {
      const lines = inputPaths.map((p) => `file '${String(p).replace(/'/g, "'\\''")}'`);
      await fs.writeFile(listFile, `${lines.join('\n')}\n`, 'utf8');

      const args = ['-y', '-f', 'concat', '-safe', '0', '-i', listFile];
      if (!reencode) args.push('-c', 'copy');
      args.push(outputPath);

      const res = await runBinary(ffmpegBin, args);
      if (!res.ok) return res;
      return ok({ inputPaths, outputPath, count: inputPaths.length, reencode });
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  }

  return {
    detectFfmpeg,
    getMetadata,
    extractFrames,
    extractAudio,
    trimClip,
    concatClips,
  };
}

export function createVideoToolDefinitions(options = {}) {
  const adapter = createVideoAdapter(options);
  return [
    {
      name: 'video.detect_ffmpeg',
      description: 'Detect whether ffmpeg and ffprobe are installed locally and report versions.',
      risk: 'low',
      dataClassification: 'L0',
      approval: 'none',
      inputSchema: { type: 'object', properties: {} },
      handler: (args) => adapter.detectFfmpeg(args),
    },
    {
      name: 'video.get_metadata',
      description: 'Read video duration, resolution, FPS, codecs, and audio stream info via ffprobe.',
      risk: 'low',
      dataClassification: 'L1',
      approval: 'none',
      inputSchema: {
        type: 'object',
        required: ['inputPath'],
        properties: { inputPath: { type: 'string' } },
      },
      handler: (args) => adapter.getMetadata(args),
    },
    {
      name: 'video.extract_frames',
      description: 'Extract sampled or timestamped image frames from a video for visual inspection or OCR.',
      risk: 'medium',
      dataClassification: 'L1',
      approval: 'session',
      inputSchema: {
        type: 'object',
        required: ['inputPath', 'outputDir'],
        properties: {
          inputPath: { type: 'string' },
          outputDir: { type: 'string' },
          intervalSec: { type: 'number' },
          maxFrames: { type: 'number' },
          format: { type: 'string', enum: ['png', 'jpg'] },
          timestampsSec: { type: 'array', items: { type: 'number' } },
        },
      },
      handler: (args) => adapter.extractFrames(args),
    },
    {
      name: 'video.extract_audio',
      description: 'Extract audio track (default 16kHz mono WAV) from a video for transcription or editing.',
      risk: 'medium',
      dataClassification: 'L1',
      approval: 'session',
      inputSchema: {
        type: 'object',
        required: ['inputPath', 'outputPath'],
        properties: {
          inputPath: { type: 'string' },
          outputPath: { type: 'string' },
          format: { type: 'string', enum: ['wav', 'mp3', 'm4a'] },
          sampleRate: { type: 'number' },
          channels: { type: 'number' },
        },
      },
      handler: (args) => adapter.extractAudio(args),
    },
    {
      name: 'video.trim_clip',
      description: 'Trim a segment from a video clip between startSec and endSec (or durationSec).',
      risk: 'medium',
      dataClassification: 'L1',
      approval: 'session',
      inputSchema: {
        type: 'object',
        required: ['inputPath', 'outputPath'],
        properties: {
          inputPath: { type: 'string' },
          outputPath: { type: 'string' },
          startSec: { type: 'number' },
          durationSec: { type: 'number' },
          endSec: { type: 'number' },
          reencode: { type: 'boolean' },
        },
      },
      handler: (args) => adapter.trimClip(args),
    },
    {
      name: 'video.concat_clips',
      description: 'Concatenate multiple video clips into a single output file using ffmpeg concat demuxer.',
      risk: 'medium',
      dataClassification: 'L1',
      approval: 'session',
      inputSchema: {
        type: 'object',
        required: ['inputPaths', 'outputPath'],
        properties: {
          inputPaths: { type: 'array', items: { type: 'string' } },
          outputPath: { type: 'string' },
          reencode: { type: 'boolean' },
        },
      },
      handler: (args) => adapter.concatClips(args),
    },
  ];
}

export function registerVideoTools(registry, options = {}) {
  const defs = createVideoToolDefinitions(options);
  for (const def of defs) {
    registry.register?.(def);
  }
  return defs.length;
}
