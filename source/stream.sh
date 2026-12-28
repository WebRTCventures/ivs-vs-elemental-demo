#!/usr/bin/env bash
# Live latency test source: one encode of an FFmpeg test pattern that carries the UTC time in every
# frame, as clock text and as a QR code holding epoch milliseconds.
#
# Usage:
#   stream.sh check                    check that this FFmpeg can draw the clock and the QR code
#   stream.sh local [--stage|--uhd] [OUT.mp4] [SECS]   record SECS seconds (default 30) to an MP4 for offline checks
#   stream.sh live [--stage|--uhd]                     send to IVS (RTMPS) and MediaLive (RTMP) at the same time
#
# Live mode reads IVS_INGEST_URL, IVS_STREAM_KEY, MEDIALIVE_INPUT_URL and MEDIALIVE_STREAM_NAME from
# the environment. Keys are never printed.
#
# --stage adds a second, 720p encode of the same frames for the IVS real-time stage (path D). Live
# mode then also reads IVS_STAGE_INGEST_URL and IVS_STAGE_STREAM_KEY (infra/scripts/stage-env.sh).
# Local mode writes it next to OUT, as <OUT without .mp4>-stage.mp4.
#
# --uhd is for the format-ceiling check (path E, infra/scripts/ceiling-check.sh), not for latency
# runs: the same frames scaled to 3840x2160 and sent, in place of the 1080p encode, to the same two
# destinations. 8 Mbps keeps it under IVS's 8.5 Mbps limit, so resolution is the only IVS limit it
# breaks. x264 veryfast keeps 2160p30 in real time on about 2 cores of a current laptop CPU.
#
# filter.txt (FFmpeg can't parse comments in a filtergraph file, so they live here):
#   testsrc2   1920x1080 @ 30 fps test pattern
#   realtime   release frames at wall-clock pace, so the clock values are ~33 ms apart
#   drawtext   UTC clock HH:MM:SS.mmm from clock.txt: %{gmtime:%H\:%M\:%S.%3N}
#   qrencode   QR code with epoch ms from qr.txt: %{gmtime:%s%3N}, 360 px incl. quiet zone, level H
#   format     yuv420p for the encoder
#   sine       1 kHz tone, paced by arealtime, upmixed to 48 kHz stereo by aformat
set -euo pipefail

ORIG_PWD=$PWD
cd "$(dirname "$0")"
# %s in qr.txt is only the true Unix epoch when the process time zone is UTC.
export TZ=UTC

# The one encode, shared by every mode.
ENCODE=(
  -c:v libx264 -profile:v main -preset veryfast -tune zerolatency -pix_fmt yuv420p
  -b:v 6M -minrate 6M -maxrate 6M -bufsize 6M -x264-params nal-hrd=cbr # CBR, bufsize <= bitrate
  -g 30 -keyint_min 30 -sc_threshold 0                                  # 1 s GOP, no scene-cut keys
  -c:a aac -profile:a aac_low -b:a 128k -ar 48000 -ac 2                 # AAC-LC stereo 48 kHz
  -flags +global_header # tee can't tell the encoder that FLV and MP4 need global headers
)

# The stage takes only H.264 Baseline at 720p or less, with no B-frames, and wants x264's sliced
# threads off (zerolatency turns them on), so it gets its own encode of the same frames.
STAGE_ENCODE=(
  -c:v libx264 -profile:v baseline -preset veryfast -tune zerolatency -pix_fmt yuv420p -bf 0
  -b:v 2500k -minrate 2500k -maxrate 2500k -bufsize 2500k -x264-params nal-hrd=cbr:sliced-threads=0
  -g 30 -keyint_min 30 -sc_threshold 0                                   # 1 s IDR interval
  -c:a aac -profile:a aac_low -b:a 128k -ar 48000 -ac 2                  # AAC-LC, under 160 kbps
  -flags +global_header
)

# --uhd: the same frames at 2160p for the format-ceiling check (path E). Level 5.1: 2160p30 has more
# macroblocks per frame than level 5 allows. 8 Mbps: under IVS's 8.5 Mbps and MediaLive's 10 Mbps tier.
UHD_ENCODE=(
  -c:v libx264 -profile:v main -level:v 5.1 -preset veryfast -tune zerolatency -pix_fmt yuv420p
  -b:v 8M -minrate 8M -maxrate 8M -bufsize 8M -x264-params nal-hrd=cbr  # CBR, bufsize <= bitrate
  -g 30 -keyint_min 30 -sc_threshold 0                                  # 1 s GOP, no scene-cut keys
  -c:a aac -profile:a aac_low -b:a 128k -ar 48000 -ac 2                 # AAC-LC stereo 48 kHz
  -flags +global_header
)

LIVE_VARS=(IVS_INGEST_URL IVS_STREAM_KEY MEDIALIVE_INPUT_URL MEDIALIVE_STREAM_NAME)
STAGE_VARS=(IVS_STAGE_INGEST_URL IVS_STAGE_STREAM_KEY)

usage() {
  cat >&2 <<'EOF'
Usage:
  stream.sh check                              check that this FFmpeg can draw the clock and the QR code
  stream.sh local [--stage|--uhd] [OUT.mp4] [SECS]   record SECS seconds (default 30) to an MP4
  stream.sh live [--stage|--uhd]                     send to IVS and MediaLive (needs the four env vars)
  --stage  also encode 720p for the IVS real-time stage (live: needs IVS_STAGE_INGEST_URL and
           IVS_STAGE_STREAM_KEY; local: writes <OUT>-stage.mp4 next to OUT)
  --uhd    send 2160p at 8 Mbps instead of 1080p, for the format-ceiling check (not for latency runs)
EOF
  exit 2
}

die() {
  printf 'stream.sh: %s\n' "$@" >&2
  exit 1
}

# Names in field 2 of `ffmpeg -filters|-encoders|-muxers`, or field 1 of the -protocols Output list.
ffmpeg_list() {
  case $1 in
    protocols) ffmpeg -hide_banner -protocols 2>/dev/null | awk '/^Output:/ { out = 1; next } out { print $1 }' ;;
    *) ffmpeg -hide_banner "-$1" 2>/dev/null | awk '{ print $2 }' ;;
  esac
}

capability_check() {
  command -v ffmpeg >/dev/null ||
    die "ffmpeg not found on PATH; enter the dev shell first (direnv allow, or nix develop)"

  local problems=() filters encoders muxers protocols name
  filters=$(ffmpeg_list filters)
  encoders=$(ffmpeg_list encoders)
  muxers=$(ffmpeg_list muxers)
  protocols=$(ffmpeg_list protocols)

  local -A flag=([qrencode]=--enable-libqrencode [quirc]=--enable-libquirc
    [drawtext]=--enable-libfreetype [testsrc2]="" [realtime]="")
  for name in qrencode quirc drawtext testsrc2 realtime; do
    grep -qx "$name" <<<"$filters" ||
      problems+=("missing filter '$name'${flag[$name]:+ (build FFmpeg with ${flag[$name]})}")
  done
  for name in libx264 aac; do
    grep -qx "$name" <<<"$encoders" || problems+=("missing encoder '$name'")
  done
  for name in tee flv mp4; do
    grep -qx "$name" <<<"$muxers" || problems+=("missing muxer '$name'")
  done
  grep -qx rtmps <<<"$protocols" || problems+=("missing RTMPS output (FFmpeg needs gnutls or openssl)")

  # %3N probe: draw qr.txt as a QR code, read it back with quirc, expect 13 digits near our clock.
  if grep -qx qrencode <<<"$filters" && grep -qx quirc <<<"$filters"; then
    local payload now
    payload=$(ffmpeg -hide_banner -loglevel error -f lavfi \
      -i "color=white:s=400x400:r=30:d=0.1,qrencode=textfile=qr.txt:Q=360:x=20:y=20,quirc,metadata=print:file=-" \
      -f null - 2>/dev/null | sed -n 's/^lavfi\.quirc\.0\.payload=//p' | head -n 1)
    now=${EPOCHREALTIME//[!0-9]/}
    now=${now:0:13}
    if [[ ! $payload =~ ^[0-9]{13}$ ]]; then
      problems+=("missing %3N millisecond support in gmtime (probe returned '$payload', expected 13 digits)")
    elif ((payload - now > 2000 || now - payload > 2000)); then
      problems+=("epoch conversion is off by $((payload - now)) ms; FFmpeg must run with TZ=UTC")
    fi
  else
    problems+=("%3N support: not verified (the probe needs the qrencode and quirc filters)")
  fi

  if ((${#problems[@]})); then
    printf 'stream.sh: this FFmpeg (%s) cannot run the test source:\n' \
      "$(ffmpeg -version 2>/dev/null | awk 'NR == 1 { print $3 }')" >&2
    printf '  - %s\n' "${problems[@]}" >&2
    exit 1
  fi
  echo "FFmpeg OK: qrencode, %3N, drawtext, libx264, aac, tee, rtmps"
}

# Copy stdin to stdout, replacing each stream key with <redacted>. FFmpeg prints output URLs, keys
# included, even at -loglevel warning. Keys come from the environment, so they aren't in stream.sh's
# own command line, but FFmpeg's arguments hold them while it runs: other users on this machine can
# see them with ps. INT/TERM are ignored so the last lines still get flushed.
redact() {
  (
    trap '' INT TERM
    exec awk '
      BEGIN { if (ENVIRON["IVS_STREAM_KEY"] != "") K[1] = ENVIRON["IVS_STREAM_KEY"]
              if (ENVIRON["MEDIALIVE_STREAM_NAME"] != "") K[2] = ENVIRON["MEDIALIVE_STREAM_NAME"]
              if (ENVIRON["IVS_STAGE_STREAM_KEY"] != "") K[3] = ENVIRON["IVS_STAGE_STREAM_KEY"] }
      { s = $0
        for (n in K) while ((i = index(s, K[n])) > 0)
          s = substr(s, 1, i - 1) "<redacted>" substr(s, i + length(K[n]))
        print s; fflush() }'
  )
}

# filter.txt, then one more chain: both encodes get the same frames, the stage's copy scaled to 720p.
stage_graph() {
  cat filter.txt
  printf ';\n[v]split[vmain][vfull];[vfull]scale=1280:720[vstage];[a]asplit[amain][astage]\n'
}

# filter.txt, scaled 2x for --uhd. Nearest-neighbor keeps the QR modules and the clock sharp, and is
# cheap; scaling back down by 2 gives the 1080p frame again, so the 1080p verifier crop still works.
uhd_graph() {
  cat filter.txt
  printf ';\n[v]scale=3840:2160:flags=neighbor[vuhd]\n'
}

# run_ffmpeg GRAPH_FILE ARGS...
# Runs FFmpeg on the filtergraph in GRAPH_FILE. ARGS is everything after it: the maps, encodes and
# tee outputs. Exits 0 when stopped with Ctrl-C/SIGTERM, otherwise with FFmpeg's status (non-zero
# when every slave of a tee output has failed).
run_ffmpeg() {
  local graph=$1 pid redact_pid rc=0 interrupted=0
  shift
  exec 3> >(redact >&2)
  redact_pid=$!
  # set -m puts FFmpeg in its own process group, so a terminal Ctrl-C reaches only this script,
  # which forwards exactly one SIGINT. A second SIGINT makes FFmpeg quit without finalizing the file.
  set -m
  ffmpeg -hide_banner -nostats -loglevel warning -nostdin -/filter_complex "$graph" "$@" 2>&3 &
  pid=$!
  set +m
  exec 3>&-
  trap 'interrupted=1; kill -INT "$pid" 2>/dev/null || true' INT TERM
  while kill -0 "$pid" 2>/dev/null; do wait "$pid" || rc=$?; done # wait returns early on a trap
  wait "$pid" 2>/dev/null || rc=$?
  wait "$redact_pid" 2>/dev/null || true # let the last log lines through
  ((interrupted)) && exit 0
  exit "$rc"
}

# local_mode STAGE UHD [OUT.mp4] [SECS]   (STAGE: 1 with --stage, UHD: 1 with --uhd, else 0)
local_mode() {
  local stage=$1 uhd=$2 mp4="f=mp4:movflags=+faststart"
  shift 2
  local out=${1:-../recordings/local-$(date -u +%Y%m%dT%H%M%SZ).mp4} secs=${2:-30}
  [[ $secs =~ ^[1-9][0-9]*$ ]] || { echo "stream.sh: SECS must be a positive integer" >&2; usage; }
  # A relative OUT given by the user is relative to where they ran the script.
  [[ -n ${1:-} && $out != /* ]] && out=$ORIG_PWD/$out
  [[ $out == *[\|\[\]]* ]] && die "OUT must not contain | [ or ] (tee muxer syntax)"
  mkdir -p "$(dirname "$out")"
  out=$(cd "$(dirname "$out")" && pwd)/$(basename "$out")
  # -t and -metadata are per-output options, so each output gets its own.
  local per_output=(-t "$secs" -metadata creation_time=now)
  if ((stage)); then
    local stage_out=${out%.mp4}-stage.mp4
    echo "Recording ${secs}s to $out and $stage_out"
    run_ffmpeg <(stage_graph) \
      -map '[vmain]' -map '[amain]' "${ENCODE[@]}" "${per_output[@]}" -f tee "[$mp4]$out" \
      -map '[vstage]' -map '[astage]' "${STAGE_ENCODE[@]}" "${per_output[@]}" -f tee "[$mp4]$stage_out"
  elif ((uhd)); then
    echo "Recording ${secs}s of 2160p to $out"
    run_ffmpeg <(uhd_graph) -map '[vuhd]' -map '[a]' "${UHD_ENCODE[@]}" "${per_output[@]}" -f tee "[$mp4]$out"
  else
    echo "Recording ${secs}s to $out"
    run_ffmpeg filter.txt -map '[v]' -map '[a]' "${ENCODE[@]}" "${per_output[@]}" -f tee "[$mp4]$out"
  fi
}

# live_mode STAGE UHD   (STAGE: 1 with --stage, UHD: 1 with --uhd, else 0)
live_mode() {
  local stage=$1 uhd=$2 bad=() name ivs_url ml_url stage_url vars=("${LIVE_VARS[@]}") urls=(IVS_INGEST_URL MEDIALIVE_INPUT_URL)
  local keys=(IVS_STREAM_KEY MEDIALIVE_STREAM_NAME)
  ((stage)) && vars+=("${STAGE_VARS[@]}") urls+=(IVS_STAGE_INGEST_URL) keys+=(IVS_STAGE_STREAM_KEY)
  for name in "${vars[@]}"; do
    [[ -n ${!name:-} ]] || bad+=("$name is not set")
  done
  if [[ -n ${IVS_INGEST_URL:-} && $IVS_INGEST_URL != rtmps://* ]]; then
    bad+=("IVS_INGEST_URL must start with rtmps://")
  fi
  if [[ -n ${MEDIALIVE_INPUT_URL:-} && $MEDIALIVE_INPUT_URL != rtmp://* ]]; then
    bad+=("MEDIALIVE_INPUT_URL must start with rtmp://")
  fi
  if ((stage)) && [[ -n ${IVS_STAGE_INGEST_URL:-} && $IVS_STAGE_INGEST_URL != rtmps://* ]]; then
    bad+=("IVS_STAGE_INGEST_URL must start with rtmps://")
  fi
  for name in "${urls[@]}"; do
    [[ ${!name:-} == *[\|\[\]]* ]] && bad+=("$name must not contain | [ or ] (tee muxer syntax)")
  done
  for name in "${keys[@]}"; do
    [[ -n ${!name:-} && ! ${!name} =~ ^[A-Za-z0-9_-]+$ ]] &&
      bad+=("$name may only contain letters, digits, _ and - (value not shown)")
  done
  if ((${#bad[@]})); then
    printf 'stream.sh: live mode needs valid destinations:\n' >&2
    printf '  - %s\n' "${bad[@]}" >&2
    exit 1
  fi

  ivs_url=$IVS_INGEST_URL ml_url=$MEDIALIVE_INPUT_URL
  while [[ $ivs_url == */ ]]; do ivs_url=${ivs_url%/}; done
  while [[ $ml_url == */ ]]; do ml_url=${ml_url%/}; done
  # onfail=ignore: if one destination drops, keep sending to the other.
  # flvflags: a live stream can't seek back to write duration and size into the FLV header.
  local flv="f=flv:onfail=ignore:flvflags=no_duration_filesize"
  local main="[$flv]$ivs_url/$IVS_STREAM_KEY|[$flv]$ml_url/$MEDIALIVE_STREAM_NAME"
  if ((stage)); then
    stage_url=$IVS_STAGE_INGEST_URL
    while [[ $stage_url == */ ]]; do stage_url=${stage_url%/}; done
    echo "Streaming to $ivs_url/<redacted>, $ml_url/<redacted> and $stage_url/<redacted> (Ctrl-C to stop)"
    # A tee output only fails when all its slaves have failed, and a failed output would stop FFmpeg,
    # so a null slave keeps a stage disconnect from taking arms A to C down with it.
    run_ffmpeg <(stage_graph) \
      -map '[vmain]' -map '[amain]' "${ENCODE[@]}" -f tee "$main" \
      -map '[vstage]' -map '[astage]' "${STAGE_ENCODE[@]}" -f tee "[$flv]$stage_url/$IVS_STAGE_STREAM_KEY|[f=null]/dev/null"
  elif ((uhd)); then
    echo "Streaming 2160p to $ivs_url/<redacted> and $ml_url/<redacted> (Ctrl-C to stop)"
    run_ffmpeg <(uhd_graph) -map '[vuhd]' -map '[a]' "${UHD_ENCODE[@]}" -f tee "$main"
  else
    echo "Streaming to $ivs_url/<redacted> and $ml_url/<redacted> (Ctrl-C to stop)"
    run_ffmpeg filter.txt -map '[v]' -map '[a]' "${ENCODE[@]}" -f tee "$main"
  fi
}

# --stage or --uhd may come anywhere after the mode; any other --option is a usage error.
mode=${1:-} stage=0 uhd=0 args=()
for arg in "${@:2}"; do
  case $arg in
    --stage) stage=1 ;;
    --uhd) uhd=1 ;;
    --*) usage ;;
    *) args+=("$arg") ;;
  esac
done

((stage && uhd)) && usage # the 2160p check runs on its own

case $mode in
  check) ((stage || uhd)) && usage; capability_check ;;
  local) capability_check && local_mode "$stage" "$uhd" "${args[@]}" ;;
  live) capability_check && live_mode "$stage" "$uhd" ;;
  *) usage ;;
esac
