// Thin wrappers around ffprobe and ffmpeg. Every call passes an argument array to spawn (no shell),
// so a recording path can't inject anything.

import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GrayImage } from './glyphs.js';
import { FRAME } from './layout.js';

interface RunResult {
  code: number;
  stdout: Buffer;
  stderr: string;
}

function run(cmd: string, args: string[]): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    let stderr = '';
    child.stdout.on('data', (b: Buffer) => out.push(b));
    child.stderr.on('data', (b: Buffer) => (stderr += b.toString()));
    child.on('error', reject); // e.g. ffmpeg not on PATH
    child.on('close', (code) => resolve({ code: code ?? -1, stdout: Buffer.concat(out), stderr }));
  });
}

async function runOk(cmd: string, args: string[]): Promise<Buffer> {
  const r = await run(cmd, args);
  if (r.code !== 0) throw new Error(`${cmd} exited with ${r.code}: ${r.stderr.trim()}`);
  return r.stdout;
}

export interface StreamInfo {
  codec_type: string;
  codec_name: string;
  profile?: string;
  width?: number;
  height?: number;
  pix_fmt?: string;
  r_frame_rate?: string;
  sample_rate?: string;
  channels?: number;
  nb_read_packets?: string;
  has_b_frames?: number;
  level?: number; // H.264: 51 for level 5.1
}

export interface RecordingInfo {
  streams: StreamInfo[];
  durationMs: number;
  creationMs: number | null;
}

export async function probeRecording(path: string): Promise<RecordingInfo> {
  const json = JSON.parse(
    (await runOk('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-count_packets', '-of', 'json', path])).toString(),
  );
  const created = json.format?.tags?.creation_time;
  return {
    streams: json.streams ?? [],
    durationMs: Math.round(Number(json.format?.duration ?? 0) * 1000),
    creationMs: created ? Date.parse(created) : null,
  };
}

/** Indices of video packets flagged as keyframes (no B-frames, so packet order = frame order). */
export async function keyframeIndices(path: string): Promise<number[]> {
  const out = await runOk('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=flags', '-of', 'csv=p=0', path]);
  return out
    .toString()
    .trim()
    .split('\n')
    .flatMap((flags, i) => (flags.includes('K') ? [i] : []));
}

/** Decodes the whole file; ok only if FFmpeg exits 0 and reports nothing. */
export async function decodeClean(path: string): Promise<{ ok: boolean; stderr: string }> {
  const r = await run('ffmpeg', ['-v', 'error', '-xerror', '-nostdin', '-i', path, '-f', 'null', '-']);
  return { ok: r.code === 0 && r.stderr.trim() === '', stderr: r.stderr.trim() };
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Raw frames for the given [start, end) frame ranges, cropped to rect, one Buffer per frame in
 * frame order. pixFmt 'rgba' (4 bytes per pixel) for jsQR, 'gray' (1 byte) for the clock reader.
 * scaleTo: scale each frame to this size first, so a 720p file can use the 1080p crop rectangles.
 */
export async function extractFrames(
  path: string,
  ranges: [number, number][],
  rect: Rect,
  pixFmt: 'rgba' | 'gray',
  opts: { scaleTo?: { width: number; height: number } } = {},
): Promise<Buffer[]> {
  const select = ranges.map(([a, b]) => `between(n,${a},${b - 1})`).join('+');
  const scale = opts.scaleTo ? `,scale=${opts.scaleTo.width}:${opts.scaleTo.height}` : '';
  const out = await runOk('ffmpeg', [
    '-v', 'error', '-nostdin', '-i', path,
    // Convert before cropping: crop on yuv420p rounds odd offsets/sizes to even and would shift the band.
    '-vf', `select='${select}'${scale},format=${pixFmt},crop=${rect.width}:${rect.height}:${rect.x}:${rect.y}`,
    '-fps_mode', 'passthrough', '-pix_fmt', pixFmt, '-f', 'rawvideo', '-',
  ]);
  const size = rect.width * rect.height * (pixFmt === 'rgba' ? 4 : 1);
  const frames: Buffer[] = [];
  for (let off = 0; off + size <= out.length; off += size) frames.push(out.subarray(off, off + size));
  return frames;
}

/**
 * Renders "dd:dd:dd.ddd" for each digit d with the exact drawtext filter from filter.txt, on a
 * black full-size frame, as grayscale. The templates then line up with the recording pixel for pixel.
 */
export async function renderClockTemplates(filterTxtPath: string): Promise<GrayImage[]> {
  const filter = await readFile(filterTxtPath, 'utf8');
  const line = filter.split('\n').find((l) => l.startsWith('drawtext='));
  if (!line || !line.includes('textfile=clock.txt')) throw new Error('no drawtext ... textfile=clock.txt line in filter.txt');
  const drawtext = line.replace(/,\s*$/, '');

  const dir = await mkdtemp(join(tmpdir(), 'clock-templates-'));
  try {
    const images: GrayImage[] = [];
    for (let d = 0; d < 10; d++) {
      const file = join(dir, `${d}.txt`);
      // Same escaping as clock.txt: ':' separates expansion arguments, so it's written as '\:'.
      await writeFile(file, `${d}${d}\\:${d}${d}\\:${d}${d}.${d}${d}${d}`);
      const graph = `color=black:s=${FRAME.width}x${FRAME.height}:d=0.04,${drawtext.replace('textfile=clock.txt', `textfile=${file}`)},format=gray`;
      const data = await runOk('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', graph, '-frames:v', '1', '-f', 'rawvideo', '-']);
      if (data.length !== FRAME.width * FRAME.height) throw new Error(`template ${d}: unexpected size ${data.length}`);
      images.push({ width: FRAME.width, height: FRAME.height, data: new Uint8Array(data) });
    }
    return images;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
