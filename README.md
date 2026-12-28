# Amazon IVS vs AWS Elemental: a live latency demo

This repo sends one live test stream to Amazon Interactive Video Service (IVS) and to an AWS
Elemental Media Services pipeline at the same time, and measures how far behind real time each one
plays in a browser. Both services get identical frames from one encoder, so differences in the
results come from the service and the player, not the source.

```mermaid
flowchart LR
    SRC["Test source<br/>UTC clock + QR code in every frame"] -->|RTMPS| IVS["IVS channel<br/>(low latency)"]
    SRC -->|RTMPS, 720p| STG["IVS real-time stage"]
    SRC -->|RTMP| ML["MediaLive"]
    ML --> MP["MediaPackage v2<br/>LL-HLS 1 s + HLS 6 s"]
    MP --> CF["CloudFront"]
    IVS --> H["Browser harness"]
    STG --> H
    CF --> H
```

The source is an FFmpeg test pattern that burns the current UTC time into every frame, as text and
as a QR code holding epoch milliseconds. The harness plays every path side by side in one Chromium
window. About once a second it takes a screenshot, decodes the QR code in each player, and subtracts
that time from a clock the page draws in the same screenshot. The source and the browser run on the
same machine, so they share one clock, and the difference is the glass-to-glass latency.

## The paths

| Path | Delivery | Player | Role |
|---|---|---|---|
| A | IVS channel, low-latency mode | IVS Web Player SDK | Head-to-head |
| B | MediaLive → MediaPackage v2 Low-Latency HLS (1 s segments) → CloudFront | hls.js, `lowLatencyMode` | Head-to-head |
| C | The same channel → a MediaPackage v2 HLS endpoint with 6 s segments → CloudFront | hls.js, defaults | Reference: Elemental without opting into low latency |
| D | IVS real-time stage, published over RTMPS (720p) | IVS Web Broadcast SDK, subscribe-only | IVS's real-time tier, with no Elemental counterpart |
| E | A 2160p push to both services | FFmpeg decodes the output | Format ceiling: IVS ends the session with a resolution limit breach, MediaLive produces a 4K HEVC rendition |

A and B are each service's low-latency offering, set up the way AWS recommends. E checks acceptance
and output, not latency, so it runs as a separate script instead of in the harness.

## Results from our runs

Three 10-minute Runs on 2026-12-28, from an office in El Salvador against `us-east-1`, with all four
latency paths running (p50 over 1,800 samples per path, every frame decoded):

| Path | p50 | Range of the three Runs' medians |
|---|---|---|
| A: IVS low-latency | 2.17 s | 2.12–4.32 s |
| B: Elemental LL-HLS | 6.92 s | 6.33–12.98 s |
| C: Elemental default HLS (reference) | 24.72 s | 23.50–24.92 s |
| D: IVS real-time stage | 1.04 s | 1.02–1.06 s |

In the B Run at 12.98 s, the LL-HLS player fell behind early in the Run and stayed there, because
hls.js's defaults don't return to the live edge. Your numbers will depend on your distance to the
Region and your network: the source and the viewer both travel to `us-east-1` and back.

## Repository layout

| Directory | What's in it |
|---|---|
| `source/` | The test source: `stream.sh`, the FFmpeg filtergraph (`filter.txt`), and a verifier that checks a local recording's QR timestamps |
| `infra/` | The AWS CDK app (TypeScript): `latency-demo-ivs` (paths A and D) and `latency-demo-elemental` (paths B, C and E's 4K rung), plus the scripts below |
| `harness/` | The browser page, the Playwright measurement script, CSV output and the summary tables |

Scripts in `infra/scripts/`:

| Script | What it does |
|---|---|
| `ivs-env.sh`, `stage-env.sh` | Source them (`. infra/scripts/ivs-env.sh`) to export the IVS channel and stage destinations for `stream.sh`. Stream keys are fetched at run time and never printed |
| `start-channel.sh`, `stop-channel.sh` | Start or stop the MediaLive channel and wait for it. The stack never starts it |
| `stage-token.sh` | Prints a short-lived subscribe-only token for the stage. The harness calls it |
| `ivs-health.sh` | Prints the IVS channel's latest stream session and exits 1 on a disconnect |
| `llhls-check.sh` | Checks that an LL-HLS blocking playlist request reaches MediaPackage through CloudFront |
| `ceiling-check.sh` | Path E: pushes 2160p to both services and writes a report |

## Prerequisites

- **Nix with flakes**, for the dev shell. It pins FFmpeg (with `qrencode` and `drawtext`), Node 22,
  the AWS CLI v2, jq, and the Chromium build Playwright uses. With [direnv](https://direnv.net/), run
  `direnv allow` once; otherwise run `nix develop`. It works on `x86_64-linux`, `aarch64-linux` and
  `aarch64-darwin`.
- **An AWS account** and credentials that can deploy CDK stacks and call IVS, IVS real-time,
  MediaLive and CloudFormation. If they're in a named profile, `export AWS_PROFILE=<profile>` in
  every terminal.
- **A desktop session** (X11, Wayland or macOS) for the harness. The browser runs headed.
- **A few CPU cores** for the source. Both latency encodes together used about 1.2 cores in our
  runs, and the 2160p encode for path E about 2.

Everything deploys to `us-east-1`. Set `LATENCY_DEMO_REGION` to use another Region.

## Run it

All commands run from the repo root inside the dev shell.

### 1. Install and check the source

```bash
(cd source && npm ci) && (cd infra && npm ci) && (cd harness && npm ci)
./source/stream.sh check                 # FFmpeg can draw the clock and the QR code
./source/stream.sh local /tmp/test.mp4 10 && (cd source && RECORDING=/tmp/test.mp4 npm run verify)   # optional offline check
```

### 2. Deploy both stacks

MediaLive accepts pushes only from the IP address you deploy with:

```bash
cd infra
npx cdk bootstrap aws://<account-id>/us-east-1      # once per account and Region
npx cdk deploy latency-demo-ivs
npx cdk deploy latency-demo-elemental -c myPublicIp=$(curl -s https://checkip.amazonaws.com)/32
cd ..
```

If your IP changes (a new network or VPN), deploy the Elemental stack again with the new address.

### 3. Start the channel, then the source

```bash
infra/scripts/start-channel.sh           # waits until RUNNING
out() { aws cloudformation describe-stacks --stack-name latency-demo-elemental --region "${LATENCY_DEMO_REGION:-us-east-1}" \
  --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text; }
export MEDIALIVE_INPUT_URL=$(out MediaLiveInputUrl) MEDIALIVE_STREAM_NAME=$(out MediaLiveStreamName)
. infra/scripts/ivs-env.sh
. infra/scripts/stage-env.sh
./source/stream.sh live --stage          # leave it running; --stage adds path D's 720p encode
```

Wait at least a minute before measuring, so path C's playlist is long enough.

### 4. Measure

In a second terminal:

```bash
cd harness
npm run config                           # writes players.json from the stack outputs
npm run probe                            # optional 30 s check: every player plays and decodes
npm run measure -- --note "<your location>, <network>"
```

A Run waits for every player, settles for 60 s, samples for 10 minutes and writes
`results/<run_id>.csv`. **Keep the browser window visible and in front for the whole Run.** A hidden
window slows playback, and the HLS players don't win that delay back. For comparable numbers, do three
Runs, each starting at least 15 minutes after the previous one started, then:

```bash
npm run summarize -- --per-run results/<run_1>.csv results/<run_2>.csv results/<run_3>.csv
```

It prints markdown tables: A against B, C as a reference, and D with its own error note. Read the
per-run rows too: if one Run stalls, it moves the pooled p95 on its own.

### 5. Stop the channel

```bash
infra/scripts/stop-channel.sh            # then Ctrl-C stream.sh
```

### Path E: the format ceiling

The 4K HEVC rung is behind a CDK flag, because it adds about $7.44 an hour while the channel runs.
Don't run the harness while it's deployed: the 2160p rendition then appears in the B and C playlists.

```bash
infra/scripts/stop-channel.sh
ip=$(curl -s https://checkip.amazonaws.com)
(cd infra && npx cdk deploy latency-demo-elemental -c myPublicIp=$ip/32 -c uhdRung=true)
. infra/scripts/ivs-env.sh
export MEDIALIVE_INPUT_URL=$(out MediaLiveInputUrl) MEDIALIVE_STREAM_NAME=$(out MediaLiveStreamName)
infra/scripts/ceiling-check.sh           # starts the channel, pushes 2160p for 120 s, reports, stops it
(cd infra && npx cdk deploy latency-demo-elemental -c myPublicIp=$ip/32)   # back without the rung
```

The report is in `recordings/ceiling-<UTC time>/report.md`. Exit status 0 means IVS refused the
stream and MediaLive's 2160p rendition decoded; `infra/src/ceiling-cli.ts` lists the other statuses. In our
run, IVS started the stream and ended the session about 5 s later with an `Ingest Resolution` limit
breach, and MediaLive delivered a 3840x2160 HEVC rendition.

## Cost

On-demand prices in `us-east-1`, with one viewer per path:

| What's running | About |
|---|---|
| Path A (IVS `STANDARD` input, Full HD output) | $2.14 an hour |
| Paths B and C (the MediaLive channel, MediaPackage, CloudFront) | $1.95 an hour |
| Path D (two stage participants: the source and the harness) | $0.14 an hour |
| Path E's 4K rung, on top of B and C | $7.44 an hour while the channel runs |
| Three measurement Runs, start to finish | $3.50 |
| One path E check | $0.82 of channel time in our run, plus under a minute of IVS input |
| The stacks with the channel stopped | $0.04 an hour ($0.05 with the 4K rung) |

IVS costs nothing while nothing streams. A stopped MediaLive channel still bills $0.01 an hour for
each input and output until you delete it. Stop the channel between sessions.

## Clean up

```bash
infra/scripts/stop-channel.sh
cd infra && npx cdk destroy latency-demo-elemental latency-demo-ivs
```

## Tests

```bash
(cd source && npm test) && (cd infra && npm test) && (cd harness && npm test)
```

The tests cover the pure parts (QR payload parsing, latency and percentile math, the CSV format, the
report logic) with property-based tests, and the CDK stacks with `aws-cdk-lib/assertions`. They need
no AWS account.

## What this demo leaves out

- **Production hardening:** a STANDARD (two-pipeline) MediaLive channel, MediaConnect for source
  failover, DRM or signed URLs, and private IVS channels with playback tokens.
- **Player tuning** beyond turning on low-latency mode where the player offers it.
- **Separate machines** for the source and the viewer, which would need clock synchronization.
- **Multichannel audio:** the source has one stereo AAC track.
