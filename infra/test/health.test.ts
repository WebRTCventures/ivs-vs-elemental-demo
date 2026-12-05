// Examples for src/health.ts on GetStreamSession-shaped fixtures. IVS lists events newest first,
// and the fixtures keep that order.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { isDisconnectEvent, sortEvents, summarizeSession, type StreamSession } from '../src/health.js';

const fixture = (name: string): StreamSession =>
  JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', `session-${name}.json`), 'utf8')).streamSession;
const NOW = Date.parse('2026-12-06T15:20:00Z');

describe('summarizeSession', () => {
  test('clean 11.6-minute session passes and prints ingest settings and events oldest first', () => {
    const r = summarizeSession(fixture('clean'), { minMinutes: 10, now: NOW });
    expect(r.ok).toBe(true);
    expect(r.lines).toEqual([
      'stream st-1A2b3C4d5E6f7G8h9I0jKlMnO',
      'start  2026-12-06T15:00:02Z',
      'end    2026-12-06T15:11:40Z   (11.6 min)',
      'video  avc1.4D4028 Main 1920x1080 @ 30 fps, target 6000 kbps',
      'audio  mp4a.40.2 2 ch 48000 Hz, target 128 kbps',
      'events (oldest first):',
      '  2026-12-06T15:00:02Z  IVS Stream State Change  Session Created',
      '  2026-12-06T15:00:05Z  IVS Stream State Change  Stream Start',
      '  2026-12-06T15:11:40Z  IVS Stream State Change  Session Ended',
      '  2026-12-06T15:11:41Z  IVS Stream State Change  Stream End',
      'result: no disconnects (minimum 10 min)',
    ]);
  });

  test('starvation mid-session fails and names the event', () => {
    const r = summarizeSession(fixture('starvation'), { minMinutes: 10, now: NOW });
    expect(r.ok).toBe(false);
    expect(r.disconnects).toEqual(['2026-12-06T15:06:01Z Starvation Start']);
    expect(r.lines.at(-2)).toBe('result: 1 problem(s) (minimum 10 min):');
  });

  test('a session that ended after 3 minutes fails the duration check, unless it is off', () => {
    const short = fixture('short');
    expect(summarizeSession(short, { minMinutes: 10, now: NOW }).disconnects).toEqual([
      'session lasted 3.0 min, less than 10 min',
    ]);
    expect(summarizeSession(short, { minMinutes: 0, now: NOW }).ok).toBe(true);
  });

  test('a live session is measured to now', () => {
    const live = fixture('live');
    const r = summarizeSession(live, { minMinutes: 10, now: NOW });
    expect(r.lines[2]).toBe('end    live   (20.0 min so far)');
    expect(r.ok).toBe(true);
    const early = summarizeSession(live, { minMinutes: 10, now: Date.parse('2026-12-06T15:05:02Z') });
    expect(early.disconnects).toEqual(['session has been live for 5.0 min, less than 10 min']);
  });

  test('falls back to the deprecated singular ingestConfiguration (avcProfile)', () => {
    const r = summarizeSession(fixture('singular'), { minMinutes: 10, now: NOW });
    expect(r.lines[3]).toBe('video  avc1.4D4028 Main 1920x1080 @ 30 fps, target 6000 kbps');
  });

  test('missing fields print as ?', () => {
    const r = summarizeSession({}, { minMinutes: 10, now: NOW });
    expect(r.lines.slice(0, 7)).toEqual([
      'stream ?', 'start  ?', 'end    live   (? min so far)', 'video  ?', 'audio  ?',
      'events (oldest first):', '  (none)',
    ]);
    expect(r.disconnects).toEqual(['session has been live for an unknown time, less than 10 min']);
  });
});

describe('isDisconnectEvent', () => {
  test.each([
    [{ type: 'IVS Stream Health Change', name: 'Starvation Start' }, true],
    [{ type: 'IVS Stream State Change', name: 'Stream Failure' }, true],
    [{ type: 'IVS Limit Breach', name: 'Ingest Bitrate' }, true],
    [{ type: 'IVS Limit Breach', name: 'Ingest Resolution' }, true],
    [{ type: 'IVS Limit Breach', name: 'Concurrent Viewers' }, false],
    [{ type: 'IVS Stream Health Change', name: 'Starvation End' }, false],
    [{ type: 'IVS Stream State Change', name: 'Session Ended' }, false],
  ])('%o -> %s', (event, expected) => expect(isDisconnectEvent(event)).toBe(expected));
});

test('sortEvents keeps untimed events where they were', () => {
  const events = [{ name: 'c', eventTime: '2026-12-06T15:00:03Z' }, { name: 'x' }, { name: 'a', eventTime: '2026-12-06T15:00:01Z' }];
  expect(sortEvents(events).map((e) => e.name)).toEqual(['a', 'c', 'x']);
});
