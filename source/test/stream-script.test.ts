// Tests stream.sh argument, environment and capability handling against a stub `ffmpeg` placed first
// on PATH. No real encode or network is involved.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(new URL('../stream.sh', import.meta.url));
const ALL_FILTERS = 'qrencode quirc drawtext testsrc2 realtime';
const ALL_ENCODERS = 'libx264 aac';
const ALL_MUXERS = 'tee flv mp4';

const dir = mkdtempSync(join(tmpdir(), 'stream-sh-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// The stub answers the capability queries from env vars, prints a probe payload, and for an encode
// records its argv and echoes the output URL to stderr the way FFmpeg does (keys included).
writeFileSync(
  join(dir, 'ffmpeg'),
  `#!/usr/bin/env bash
case " $* " in
  *" -version "*) echo "ffmpeg version 0.0-stub"; exit 0 ;;
  *" -filters "*) for f in $STUB_FILTERS; do echo " T.. $f    V->V   stub"; done; exit 0 ;;
  *" -encoders "*) for f in $STUB_ENCODERS; do echo " V....D $f   stub"; done; exit 0 ;;
  *" -muxers "*) for f in $STUB_MUXERS; do echo "  E $f   stub"; done; exit 0 ;;
  *" -protocols "*) printf 'Supported file protocols:\\nInput:\\n  rtmp\\nOutput:\\n'; for p in $STUB_PROTOCOLS; do echo "  $p"; done; exit 0 ;;
  *quirc*)
    now=\${EPOCHREALTIME//[!0-9]/}; now=\${now:0:13}
    case $STUB_PAYLOAD in now) p=$now ;; now+*) p=$((now + \${STUB_PAYLOAD#now+})) ;; *) p=$STUB_PAYLOAD ;; esac
    echo "frame:0 pts:0"; echo "lavfi.quirc.0.payload=$p"; exit 0 ;;
esac
printf '%s\\n' "$@" > "$STUB_ARGV"
echo "Output #0, tee, to '\${@: -1}':" >&2
echo "[tee @ 0x1] Slave '\${@: -1}': error opening: Connection refused" >&2
exit "\${STUB_EXIT:-0}"
`,
);
chmodSync(join(dir, 'ffmpeg'), 0o755);

const KEYS = { IVS_STREAM_KEY: 'sk_us-east-1_TopSecretIvsKey', MEDIALIVE_STREAM_NAME: 'TopSecretMlName' };
const GOOD_LIVE = {
  IVS_INGEST_URL: 'rtmps://example.global-contribute.live-video.net:443/app/',
  MEDIALIVE_INPUT_URL: 'rtmp://203.0.113.10:1935/live',
  ...KEYS,
};

interface Run {
  status: number | null;
  out: string;
  argv: string[] | null;
}

let n = 0;
function run(args: string[], env: Record<string, string | undefined> = {}): Run {
  const argvFile = join(dir, `argv-${n++}`);
  const base: Record<string, string | undefined> = { ...process.env };
  for (const k of ['IVS_INGEST_URL', 'IVS_STREAM_KEY', 'MEDIALIVE_INPUT_URL', 'MEDIALIVE_STREAM_NAME']) delete base[k];
  const r = spawnSync('bash', [SCRIPT, ...args], {
    encoding: 'utf8',
    env: {
      ...base,
      PATH: `${dir}:${process.env.PATH}`,
      STUB_FILTERS: ALL_FILTERS,
      STUB_ENCODERS: ALL_ENCODERS,
      STUB_MUXERS: ALL_MUXERS,
      STUB_PROTOCOLS: 'rtmps rtmp file',
      STUB_PAYLOAD: 'now',
      STUB_ARGV: argvFile,
      ...env,
    },
  });
  const argv = existsSync(argvFile) ? readFileSync(argvFile, 'utf8').trimEnd().split('\n') : null;
  return { status: r.status, out: r.stdout + r.stderr, argv };
}

const expectNoKeys = (r: Run) => {
  for (const key of Object.values(KEYS)) expect(r.out).not.toContain(key);
};

describe('stream.sh usage', () => {
  it.each([[[]], [['bogus']]])('prints usage and exits 2 for %j without running an encode', (args) => {
    const r = run(args);
    expect(r.status).toBe(2);
    expect(r.out).toMatch(/Usage:/);
    expect(r.argv).toBeNull();
  });

  it('rejects a non-numeric duration', () => {
    const r = run(['local', join(dir, 'x.mp4'), 'abc']);
    expect(r.status).toBe(2);
    expect(r.argv).toBeNull();
  });
});

describe('capability check', () => {
  it('passes with a complete FFmpeg', () => {
    const r = run(['check']);
    expect(r.status).toBe(0);
    expect(r.out).toContain('FFmpeg OK');
  });

  it('names ffmpeg when it is not on PATH', () => {
    // A PATH with only the tools stream.sh needs before the check, and no ffmpeg.
    const bin = join(dir, 'no-ffmpeg-bin');
    mkdirSync(bin);
    const which = (t: string) => spawnSync('bash', ['-c', `command -v ${t}`], { encoding: 'utf8' }).stdout.trim();
    symlinkSync(which('dirname'), join(bin, 'dirname'));
    const r = spawnSync(which('bash'), [SCRIPT, 'check'], { encoding: 'utf8', env: { PATH: bin } });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('ffmpeg not found on PATH; enter the dev shell first');
  });

  it('names every missing capability at once', () => {
    const r = run(['check'], {
      STUB_FILTERS: 'drawtext testsrc2',
      STUB_ENCODERS: 'aac',
      STUB_MUXERS: 'flv mp4',
      STUB_PROTOCOLS: 'rtmp file',
    });
    expect(r.status).toBe(1);
    for (const s of ["'qrencode'", '--enable-libqrencode', "'quirc'", "'realtime'", "'libx264'", "'tee'", 'RTMPS', '%3N support: not verified']) {
      expect(r.out).toContain(s);
    }
  });

  it('reports %3N as not verified when only quirc is missing', () => {
    const r = run(['check'], { STUB_FILTERS: 'qrencode drawtext testsrc2 realtime' });
    expect(r.status).toBe(1);
    expect(r.out).toContain("'quirc'");
    expect(r.out).toContain('%3N support: not verified');
  });

  it('names %3N when the probe does not return 13 digits', () => {
    const r = run(['check'], { STUB_PAYLOAD: '1796422631%3N' });
    expect(r.status).toBe(1);
    expect(r.out).toContain('missing %3N millisecond support');
    expect(r.out).toContain("'1796422631%3N'");
  });

  it('names TZ when the probe epoch is off', () => {
    const r = run(['check'], { STUB_PAYLOAD: 'now+18000000' });
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/epoch conversion is off by \d+ ms; FFmpeg must run with TZ=UTC/);
  });

  it('runs before any encode', () => {
    const r = run(['local', join(dir, 'x.mp4'), '1'], { STUB_FILTERS: 'drawtext' });
    expect(r.status).toBe(1);
    expect(r.argv).toBeNull();
  });
});

describe('local mode', () => {
  it('needs no live variables and records with the shared encode', () => {
    const out = join(dir, 'rec.mp4');
    const r = run(['local', out]);
    expect(r.status).toBe(0);
    const argv = r.argv!;
    const pair = (k: string) => argv[argv.indexOf(k) + 1];
    expect(pair('-t')).toBe('30');
    expect(pair('-metadata')).toBe('creation_time=now');
    expect(pair('-/filter_complex')).toBe('filter.txt');
    expect(argv.at(-1)).toBe(`[f=mp4:movflags=+faststart]${out}`);
    expect(pair('-profile:v')).toBe('main');
    expect(pair('-tune')).toBe('zerolatency');
    expect(pair('-b:v')).toBe('6M');
    expect(pair('-bufsize')).toBe('6M');
    expect(pair('-g')).toBe('30');
    expect(pair('-sc_threshold')).toBe('0');
    expect(pair('-ar')).toBe('48000');
  });
});

describe('live mode', () => {
  it('names every missing variable', () => {
    const r = run(['live']);
    expect(r.status).toBe(1);
    for (const v of ['IVS_INGEST_URL', 'IVS_STREAM_KEY', 'MEDIALIVE_INPUT_URL', 'MEDIALIVE_STREAM_NAME']) {
      expect(r.out).toContain(`${v} is not set`);
    }
    expect(r.argv).toBeNull();
  });

  it('treats empty values as missing', () => {
    const r = run(['live'], { ...GOOD_LIVE, IVS_STREAM_KEY: '' });
    expect(r.status).toBe(1);
    expect(r.out).toContain('IVS_STREAM_KEY is not set');
  });

  it('rejects wrong schemes and tee syntax in URLs', () => {
    const r = run(['live'], { ...GOOD_LIVE, IVS_INGEST_URL: 'rtmp://x/app', MEDIALIVE_INPUT_URL: 'rtmp://a/b|c' });
    expect(r.status).toBe(1);
    expect(r.out).toContain('IVS_INGEST_URL must start with rtmps://');
    expect(r.out).toContain('MEDIALIVE_INPUT_URL must not contain');
    expect(r.argv).toBeNull();
    expectNoKeys(r);
  });

  it('rejects keys with unsafe characters without printing them', () => {
    const bad = { IVS_STREAM_KEY: 'sk_Secret|[f=flv]rtmp://evil', MEDIALIVE_STREAM_NAME: 'Secret Name' };
    const r = run(['live'], { ...GOOD_LIVE, ...bad });
    expect(r.status).toBe(1);
    expect(r.out).toContain('IVS_STREAM_KEY may only contain');
    expect(r.out).toContain('MEDIALIVE_STREAM_NAME may only contain');
    for (const v of Object.values(bad)) expect(r.out).not.toContain(v);
    expect(r.argv).toBeNull();
  });

  it('fans out to both destinations with onfail=ignore and the same encode, never printing keys', () => {
    const r = run(['live'], GOOD_LIVE);
    expect(r.status).toBe(0);
    const argv = r.argv!;
    expect(argv.at(-1)).toBe(
      '[f=flv:onfail=ignore:flvflags=no_duration_filesize]rtmps://example.global-contribute.live-video.net:443/app/sk_us-east-1_TopSecretIvsKey' +
        '|[f=flv:onfail=ignore:flvflags=no_duration_filesize]rtmp://203.0.113.10:1935/live/TopSecretMlName',
    );
    expect(argv).not.toContain('-t');
    expect(argv[argv.indexOf('-g') + 1]).toBe('30');
    // The stub echoed both URLs to stderr like FFmpeg does; the redactor must have replaced the keys.
    expect(r.out).toContain('<redacted>');
    expectNoKeys(r);
  });

  it('exits non-zero when FFmpeg fails (both tee outputs down)', () => {
    const r = run(['live'], { ...GOOD_LIVE, STUB_EXIT: '145' });
    expect(r.status).toBe(145);
    expectNoKeys(r);
  });
});
