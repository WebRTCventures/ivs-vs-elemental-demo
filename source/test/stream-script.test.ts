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
# Keep a copy of the filtergraph file (with --stage it's a /dev/fd/N that's gone after the call).
for ((i = 1; i < $#; i++)); do
  [[ \${!i} == -/filter_complex ]] && { j=$((i + 1)); cat "\${!j}" > "$STUB_GRAPH"; }
done
echo "Output #0, tee, to '\${@: -1}':" >&2
echo "[tee @ 0x1] Slave '\${@: -1}': error opening: Connection refused" >&2
exit "\${STUB_EXIT:-0}"
`,
);
chmodSync(join(dir, 'ffmpeg'), 0o755);

const KEYS = {
  IVS_STREAM_KEY: 'sk_us-east-1_TopSecretIvsKey',
  MEDIALIVE_STREAM_NAME: 'TopSecretMlName',
  IVS_STAGE_STREAM_KEY: 'rt_123_us-east-1_AbC_TopSecretStageKey',
};
const GOOD_LIVE = {
  IVS_INGEST_URL: 'rtmps://example.global-contribute.live-video.net:443/app/',
  MEDIALIVE_INPUT_URL: 'rtmp://203.0.113.10:1935/live',
  IVS_STREAM_KEY: KEYS.IVS_STREAM_KEY,
  MEDIALIVE_STREAM_NAME: KEYS.MEDIALIVE_STREAM_NAME,
};
const GOOD_STAGE = {
  ...GOOD_LIVE,
  IVS_STAGE_INGEST_URL: 'rtmps://example.global-contribute.live-video.net:443/app/',
  IVS_STAGE_STREAM_KEY: KEYS.IVS_STAGE_STREAM_KEY,
};

interface Run {
  status: number | null;
  out: string;
  argv: string[] | null;
  graph: string | null; // the filtergraph file FFmpeg was given
}

let n = 0;
function run(args: string[], env: Record<string, string | undefined> = {}): Run {
  const argvFile = join(dir, `argv-${n}`);
  const graphFile = join(dir, `graph-${n++}`);
  const base: Record<string, string | undefined> = { ...process.env };
  for (const k of ['IVS_INGEST_URL', 'IVS_STREAM_KEY', 'MEDIALIVE_INPUT_URL', 'MEDIALIVE_STREAM_NAME', 'IVS_STAGE_INGEST_URL', 'IVS_STAGE_STREAM_KEY'])
    delete base[k];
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
      STUB_GRAPH: graphFile,
      ...env,
    },
  });
  const argv = existsSync(argvFile) ? readFileSync(argvFile, 'utf8').trimEnd().split('\n') : null;
  const graph = existsSync(graphFile) ? readFileSync(graphFile, 'utf8') : null;
  return { status: r.status, out: r.stdout + r.stderr, argv, graph };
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

// --- --stage (path D) -----------------------------------------------------------------------------

const FLV = 'f=flv:onfail=ignore:flvflags=no_duration_filesize';
const MAIN_ENCODE = [
  '-c:v', 'libx264', '-profile:v', 'main', '-preset', 'veryfast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p',
  '-b:v', '6M', '-minrate', '6M', '-maxrate', '6M', '-bufsize', '6M', '-x264-params', 'nal-hrd=cbr',
  '-g', '30', '-keyint_min', '30', '-sc_threshold', '0',
  '-c:a', 'aac', '-profile:a', 'aac_low', '-b:a', '128k', '-ar', '48000', '-ac', '2', '-flags', '+global_header',
];
const HEAD = ['-hide_banner', '-nostats', '-loglevel', 'warning', '-nostdin', '-/filter_complex'];
const SPLIT = '[v]split[vmain][vfull];[vfull]scale=1280:720[vstage];[a]asplit[amain][astage]';

describe('without --stage, the argv is exactly the one before path D', () => {
  // Spec 4's Runs were taken with this encode: a change here would change arms A to C.
  it('live', () => {
    expect(run(['live'], GOOD_LIVE).argv).toEqual([
      ...HEAD, 'filter.txt', '-map', '[v]', '-map', '[a]', ...MAIN_ENCODE, '-f', 'tee',
      `[${FLV}]rtmps://example.global-contribute.live-video.net:443/app/sk_us-east-1_TopSecretIvsKey|[${FLV}]rtmp://203.0.113.10:1935/live/TopSecretMlName`,
    ]);
  });

  it('local', () => {
    const out = join(dir, 'snap.mp4');
    expect(run(['local', out, '5']).argv).toEqual([
      ...HEAD, 'filter.txt', '-map', '[v]', '-map', '[a]', ...MAIN_ENCODE,
      '-t', '5', '-metadata', 'creation_time=now', '-f', 'tee', `[f=mp4:movflags=+faststart]${out}`,
    ]);
  });

  it('ignores the stage variables', () => {
    const r = run(['live'], { ...GOOD_LIVE, IVS_STAGE_INGEST_URL: 'not a url', IVS_STAGE_STREAM_KEY: 'bad|key' });
    expect(r.status).toBe(0);
    expect(r.argv).toEqual(run(['live'], GOOD_LIVE).argv);
  });
});

describe('live --stage', () => {
  const r = run(['live', '--stage'], GOOD_STAGE);
  const argv = r.argv ?? [];
  const maps = argv.flatMap((a, i) => (a === '-map' ? [i] : []));
  const stageArgs = argv.slice(maps[2]); // from the third -map on: the stage output

  it('runs one FFmpeg with two outputs: the main tee and the stage tee', () => {
    expect(r.status).toBe(0);
    expect(maps.map((i) => argv[i + 1])).toEqual(['[vmain]', '[amain]', '[vstage]', '[astage]']);
    expect(argv.filter((a) => a === '-f')).toHaveLength(2);
  });

  it('the main output is the same encode and the same two destinations', () => {
    const main = argv.slice(maps[1] + 2, maps[2]);
    expect(main).toEqual([
      ...MAIN_ENCODE, '-f', 'tee',
      `[${FLV}]rtmps://example.global-contribute.live-video.net:443/app/sk_us-east-1_TopSecretIvsKey|[${FLV}]rtmp://203.0.113.10:1935/live/TopSecretMlName`,
    ]);
  });

  it('the stage output is 720p-ready H.264 Baseline, no B-frames, no sliced threads, 2.5 Mbps CBR, 1 s IDR', () => {
    const pair = (k: string) => stageArgs[stageArgs.indexOf(k) + 1];
    expect(pair('-profile:v')).toBe('baseline');
    expect(pair('-bf')).toBe('0');
    expect(pair('-x264-params')).toBe('nal-hrd=cbr:sliced-threads=0');
    for (const k of ['-b:v', '-minrate', '-maxrate', '-bufsize']) expect(pair(k)).toBe('2500k');
    expect(pair('-g')).toBe('30');
    expect(pair('-keyint_min')).toBe('30');
    expect(pair('-sc_threshold')).toBe('0');
    expect(pair('-profile:a')).toBe('aac_low');
    expect(pair('-b:a')).toBe('128k');
    expect(pair('-ar')).toBe('48000');
  });

  it('the stage tee ends in a null slave, so a stage failure never stops FFmpeg', () => {
    expect(argv.at(-1)).toBe(
      `[${FLV}]rtmps://example.global-contribute.live-video.net:443/app/rt_123_us-east-1_AbC_TopSecretStageKey|[f=null]/dev/null`,
    );
  });

  it('the filtergraph is filter.txt plus the split chain', () => {
    const filter = readFileSync(fileURLToPath(new URL('../filter.txt', import.meta.url)), 'utf8');
    expect(argv[argv.indexOf('-/filter_complex') + 1]).toMatch(/^\/dev\/fd\/\d+$/);
    expect(r.graph).toBe(`${filter};\n${SPLIT}\n`);
  });

  it('names all three destinations with every key redacted', () => {
    expect(r.out).toContain(
      'Streaming to rtmps://example.global-contribute.live-video.net:443/app/<redacted>, rtmp://203.0.113.10:1935/live/<redacted>' +
        ' and rtmps://example.global-contribute.live-video.net:443/app/<redacted> (Ctrl-C to stop)',
    );
    // The stub echoed the stage tee (key included) to stderr, as FFmpeg does.
    expect(r.out).toContain('|[f=null]/dev/null');
    expectNoKeys(r);
  });

  it('--stage may come before or after the mode\'s other arguments', () => {
    const out = join(dir, 'order.mp4');
    expect(run(['local', out, '--stage', '5']).argv).toEqual(run(['local', '--stage', out, '5']).argv);
  });

  it('lists missing stage variables with the other problems', () => {
    const bad = run(['live', '--stage'], { IVS_INGEST_URL: GOOD_LIVE.IVS_INGEST_URL, IVS_STREAM_KEY: KEYS.IVS_STREAM_KEY });
    expect(bad.status).toBe(1);
    for (const v of ['MEDIALIVE_INPUT_URL', 'MEDIALIVE_STREAM_NAME', 'IVS_STAGE_INGEST_URL', 'IVS_STAGE_STREAM_KEY'])
      expect(bad.out).toContain(`${v} is not set`);
    expect(bad.argv).toBeNull();
  });

  it('rejects a stage URL that is not rtmps or has tee syntax, and an unsafe stage key, without printing it', () => {
    const key = 'rt_Secret|[f=flv]rtmp://evil';
    const a = run(['live', '--stage'], { ...GOOD_STAGE, IVS_STAGE_INGEST_URL: 'rtmp://x/app', IVS_STAGE_STREAM_KEY: key });
    expect(a.status).toBe(1);
    expect(a.out).toContain('IVS_STAGE_INGEST_URL must start with rtmps://');
    expect(a.out).toContain('IVS_STAGE_STREAM_KEY may only contain');
    expect(a.out).not.toContain(key);
    expect(a.argv).toBeNull();
    const b = run(['live', '--stage'], { ...GOOD_STAGE, IVS_STAGE_INGEST_URL: 'rtmps://x/a|b' });
    expect(b.out).toContain('IVS_STAGE_INGEST_URL must not contain');
    expectNoKeys(b);
  });
});

describe('local --stage', () => {
  it('writes OUT and OUT-stage.mp4, each with its own -t and creation time', () => {
    const out = join(dir, 'two.mp4');
    const r = run(['local', '--stage', out, '5']);
    expect(r.status).toBe(0);
    const argv = r.argv!;
    const tees = argv.flatMap((a, i) => (a === 'tee' ? [argv[i + 1]] : []));
    expect(tees).toEqual([`[f=mp4:movflags=+faststart]${out}`, `[f=mp4:movflags=+faststart]${join(dir, 'two-stage.mp4')}`]);
    expect(argv.filter((a) => a === '-t')).toHaveLength(2);
    expect(argv.filter((a) => a === 'creation_time=now')).toHaveLength(2);
    expect(argv[argv.indexOf('-profile:v', argv.indexOf('[vstage]')) + 1]).toBe('baseline');
  });

  it('needs no live or stage variables', () => {
    expect(run(['local', '--stage', join(dir, 'novars.mp4'), '1']).status).toBe(0);
  });
});

describe('--stage usage errors', () => {
  it.each([[['check', '--stage']], [['live', '--bogus']], [['local', '--stages']]])('%j: usage, exit 2, no encode', (args) => {
    const r = run(args, GOOD_STAGE);
    expect(r.status).toBe(2);
    expect(r.out).toMatch(/Usage:/);
    expect(r.argv).toBeNull();
  });
});

// --- --uhd (path E) -------------------------------------------------------------------------------

const UHD_ENCODE = [
  '-c:v', 'libx264', '-profile:v', 'main', '-level:v', '5.1', '-preset', 'veryfast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p',
  '-b:v', '8M', '-minrate', '8M', '-maxrate', '8M', '-bufsize', '8M', '-x264-params', 'nal-hrd=cbr',
  '-g', '30', '-keyint_min', '30', '-sc_threshold', '0',
  '-c:a', 'aac', '-profile:a', 'aac_low', '-b:a', '128k', '-ar', '48000', '-ac', '2', '-flags', '+global_header',
];
const SCALE = '[v]scale=3840:2160:flags=neighbor[vuhd]';

describe('live --uhd', () => {
  const r = run(['live', '--uhd'], GOOD_LIVE);
  const argv = r.argv ?? [];

  it('sends one 2160p encode, 8 Mbps CBR at level 5.1, to the same tee as live', () => {
    expect(r.status).toBe(0);
    const tee = run(['live'], GOOD_LIVE).argv!.at(-1);
    expect(argv.slice(HEAD.length + 1)).toEqual(['-map', '[vuhd]', '-map', '[a]', ...UHD_ENCODE, '-f', 'tee', tee]);
  });

  it('the filtergraph is filter.txt plus the 2x nearest-neighbor scale', () => {
    const filter = readFileSync(fileURLToPath(new URL('../filter.txt', import.meta.url)), 'utf8');
    expect(argv[argv.indexOf('-/filter_complex') + 1]).toMatch(/^\/dev\/fd\/\d+$/);
    expect(r.graph).toBe(`${filter};\n${SCALE}\n`);
  });

  it('says 2160p and redacts both keys in its status line and in FFmpeg\'s stderr', () => {
    expect(r.out).toContain(
      'Streaming 2160p to rtmps://example.global-contribute.live-video.net:443/app/<redacted> and rtmp://203.0.113.10:1935/live/<redacted> (Ctrl-C to stop)',
    );
    expect(r.out).toContain("Slave '[f=flv:onfail=ignore:flvflags=no_duration_filesize]rtmps://example.global-contribute.live-video.net:443/app/<redacted>");
    expectNoKeys(r);
  });

  it('needs the same four variables as live, and no stage ones', () => {
    const bad = run(['live', '--uhd'], { IVS_INGEST_URL: GOOD_LIVE.IVS_INGEST_URL });
    expect(bad.status).toBe(1);
    for (const v of ['IVS_STREAM_KEY', 'MEDIALIVE_INPUT_URL', 'MEDIALIVE_STREAM_NAME']) expect(bad.out).toContain(`${v} is not set`);
    expect(bad.out).not.toContain('IVS_STAGE');
    expect(bad.argv).toBeNull();
  });

  it('the preset is fixed: UHD_PRESET no longer changes it', () => {
    expect(run(['live', '--uhd'], { ...GOOD_LIVE, UHD_PRESET: 'ultrafast' }).argv).toEqual(argv);
  });
});

describe('local --uhd', () => {
  it('records SECS seconds of the same encode to OUT', () => {
    const out = join(dir, 'uhd.mp4');
    const r = run(['local', '--uhd', out, '5']);
    expect(r.status).toBe(0);
    expect(r.out).toContain(`Recording 5s of 2160p to ${out}`);
    expect(r.argv!.slice(HEAD.length + 1)).toEqual([
      '-map', '[vuhd]', '-map', '[a]', ...UHD_ENCODE, '-t', '5', '-metadata', 'creation_time=now', '-f', 'tee', `[f=mp4:movflags=+faststart]${out}`,
    ]);
  });

  it('--uhd may come before or after the other arguments', () => {
    const out = join(dir, 'uhd-order.mp4');
    expect(run(['local', out, '--uhd', '5']).argv).toEqual(run(['local', '--uhd', out, '5']).argv);
  });
});

describe('--uhd usage errors', () => {
  it.each([[['live', '--uhd', '--stage']], [['local', '--stage', '--uhd']], [['check', '--uhd']]])('%j: usage, exit 2, no encode', (args) => {
    const r = run(args, GOOD_STAGE);
    expect(r.status).toBe(2);
    expect(r.out).toMatch(/Usage:/);
    expect(r.argv).toBeNull();
  });
});
