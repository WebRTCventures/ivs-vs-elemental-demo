import { describe, expect, it } from 'vitest';
import { redactor } from '../src/session.js';

describe('redactor', () => {
  const token = 'abc.DEF-ghi_jkl';
  const redact = redactor(token);

  it('replaces every raw and URL-encoded copy of the token', () => {
    const slashToken = 'a/b+c=';
    const r = redactor(slashToken);
    expect(r(`x ${slashToken} y ${encodeURIComponent(slashToken)} z ${slashToken}`)).toBe('x <redacted> y <redacted> z <redacted>');
  });

  it('redacts the token inside a harness.error message', () => {
    expect(redact(`D: stage join failed: bad token ${token}`)).toBe('D: stage join failed: bad token <redacted>');
  });

  it('leaves text without the token, and any text when there is no token, unchanged', () => {
    expect(redact('not playing after 120 s: D')).toBe('not playing after 120 s: D');
    expect(redactor()(token)).toBe(token);
    expect(redactor('')(token)).toBe(token);
  });
});
