import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { isDisconnectEvent, sessionMinutes, sortEvents, summarizeSession, type StreamEvent, type StreamSession } from '../src/health.js';

const NAMES = ['Session Created', 'Stream Start', 'Session Ended', 'Stream End', 'Stream Failure',
  'Starvation Start', 'Starvation End', 'Ingest Bitrate', 'Ingest Resolution', 'Concurrent Viewers'];
const TYPES = ['IVS Stream State Change', 'IVS Stream Health Change', 'IVS Limit Breach'];
const T0 = Date.parse('2026-01-01T00:00:00Z');
const T1 = Date.parse('2027-01-01T00:00:00Z');

const iso = fc.integer({ min: T0, max: T1 }).map((t) => new Date(t).toISOString());
const event: fc.Arbitrary<StreamEvent> = fc.record(
  {
    name: fc.oneof(fc.constantFrom(...NAMES), fc.string()),
    type: fc.oneof(fc.constantFrom(...TYPES), fc.string()),
    eventTime: iso,
  },
  { requiredKeys: ['name', 'type'] },
);
const session = fc
  .record({
    start: fc.integer({ min: T0, max: T1 }),
    // Whole minutes too, so the >= boundary of the duration check gets hit.
    durationMs: fc.oneof(fc.integer({ min: 0, max: 7_200_000 }), fc.integer({ min: 0, max: 120 }).map((m) => m * 60_000)),
    ended: fc.boolean(),
    events: fc.array(event, { maxLength: 30 }),
  })
  .map(({ start, durationMs, ended, events }) => ({
    session: {
      streamId: 'st-x',
      startTime: new Date(start).toISOString(),
      endTime: ended ? new Date(start + durationMs).toISOString() : null,
      truncatedEvents: events,
    } satisfies StreamSession,
    now: start + durationMs,
  }));
const minMinutes = fc.integer({ min: 0, max: 60 });

describe('health properties', () => {
  // Feature: ivs-latency-stack, Property 1: The verdict is exactly "no disconnect events and long enough"
  test('Property 1: The verdict is exactly "no disconnect events and long enough"', () => {
    fc.assert(
      fc.property(session, minMinutes, ({ session: s, now }, min) => {
        const r = summarizeSession(s, { minMinutes: min, now });
        const longEnough = min === 0 || sessionMinutes(s, now) >= min;
        const expected = !s.truncatedEvents.some(isDisconnectEvent) && longEnough;
        expect(r.ok).toBe(expected);
        expect(r.disconnects.length === 0).toBe(r.ok);
      }),
      { numRuns: 200 },
    );
  });

  // Feature: ivs-latency-stack, Property 2: Events are printed oldest first, and none are lost
  test('Property 2: Events are printed oldest first, and none are lost', () => {
    fc.assert(
      fc.property(fc.array(fc.option(event, { nil: undefined }).map((e) => e ?? { name: 'untimed' }), { maxLength: 30 }), (events) => {
        const sorted = sortEvents(events);
        expect([...sorted].sort(byIdentity(events))).toEqual([...events].sort(byIdentity(events)));
        const times = sorted.filter((e) => e.eventTime).map((e) => Date.parse(e.eventTime!));
        for (let i = 1; i < times.length; i++) expect(times[i]).toBeGreaterThanOrEqual(times[i - 1]);
        const r = summarizeSession({ startTime: new Date(T0).toISOString(), truncatedEvents: events }, { minMinutes: 0, now: T0 });
        const block = r.lines.slice(r.lines.indexOf('events (oldest first):') + 1, r.lines.findIndex((l) => l.startsWith('result:')));
        const eventLines = block.filter((l) => l !== '  (none)');
        expect(eventLines.length).toBe(events.length);
      }),
      { numRuns: 200 },
    );
  });

  // Feature: ivs-latency-stack, Property 3: The verdict doesn't depend on event order
  test("Property 3: The verdict doesn't depend on event order", () => {
    fc.assert(
      fc.property(
        session.chain(({ session: s, now }) =>
          fc.shuffledSubarray(s.truncatedEvents, { minLength: s.truncatedEvents.length, maxLength: s.truncatedEvents.length })
            .map((shuffled) => ({ s, now, shuffled }))),
        minMinutes,
        ({ s, now, shuffled }, min) => {
          const a = summarizeSession(s, { minMinutes: min, now });
          const b = summarizeSession({ ...s, truncatedEvents: shuffled }, { minMinutes: min, now });
          expect(b.ok).toBe(a.ok);
          expect([...b.disconnects].sort()).toEqual([...a.disconnects].sort());
        },
      ),
      { numRuns: 200 },
    );
  });
});

/** Orders events by their position in `all`, so two arrays can be compared as multisets of objects. */
function byIdentity(all: StreamEvent[]) {
  return (x: StreamEvent, y: StreamEvent) => all.indexOf(x) - all.indexOf(y);
}
