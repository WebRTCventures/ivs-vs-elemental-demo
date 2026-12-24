// The verifier's stream check (streamFailures) on ffprobe answers, without FFmpeg. The values are what
// ffprobe reported for real stream.sh recordings: 1080p (spec 1) and 2160p (spec 6, spike 1.2).
import { describe, expect, it } from 'vitest';
import type { StreamInfo } from '../src/media.js';
import { streamFailures } from '../src/verify.js';

const AUDIO: StreamInfo = { codec_type: 'audio', codec_name: 'aac', profile: 'LC', sample_rate: '48000', channels: 2 };
const UHD: StreamInfo = {
  codec_type: 'video', codec_name: 'h264', profile: 'Main', width: 3840, height: 2160, pix_fmt: 'yuv420p', r_frame_rate: '30/1', level: 51,
};
const MAIN: StreamInfo = { ...UHD, width: 1920, height: 1080, level: 40 };

describe("streamFailures, encode 'uhd'", () => {
  it('accepts H.264 Main 3840x2160 at level 5.1 with AAC-LC stereo', () => {
    expect(streamFailures([UHD, AUDIO], 'uhd')).toEqual([]);
  });

  it.each([50, 42])('accepts a lower level (%i)', (level) => {
    expect(streamFailures([{ ...UHD, level }, AUDIO], 'uhd')).toEqual([]);
  });

  it.each([[52], [0], [undefined]])('rejects level %s', (level) => {
    expect(streamFailures([{ ...UHD, level }, AUDIO], 'uhd')).toEqual([
      { check: 'video', detail: `level is ${level}, expected 5.1 or lower` },
    ]);
  });

  it('rejects a 1080p file, and the wrong profile or frame rate', () => {
    const details = streamFailures([{ ...MAIN, profile: 'High', r_frame_rate: '60/1' }, AUDIO], 'uhd').map((f) => f.detail);
    expect(details).toEqual([
      'profile is High, expected Main',
      'width is 1920, expected 3840',
      'height is 1080, expected 2160',
      'r_frame_rate is 60/1, expected 30/1',
    ]);
  });

  it('checks the audio as for the other encodes', () => {
    expect(streamFailures([UHD, { ...AUDIO, channels: 6 }], 'uhd')).toEqual([{ check: 'audio', detail: 'channels is 6, expected 2' }]);
  });
});

describe('streamFailures, the other encodes', () => {
  it('main: the 1080p file passes, the 2160p one does not', () => {
    expect(streamFailures([MAIN, AUDIO])).toEqual([]);
    expect(streamFailures([UHD, AUDIO]).map((f) => f.detail)).toEqual(['width is 3840, expected 1920', 'height is 2160, expected 1080']);
  });

  it('main ignores the level (only the uhd encode sets one)', () => {
    expect(streamFailures([{ ...MAIN, level: 52 }, AUDIO])).toEqual([]);
  });

  it('counts streams', () => {
    expect(streamFailures([UHD], 'uhd')).toEqual([{ check: 'streams', detail: 'expected 1 video + 1 audio, got 1 + 0' }]);
  });
});
