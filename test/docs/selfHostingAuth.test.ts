import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

describe('self-hosting authentication deployment examples', () => {
  it('documents the built-in owner bootstrap without a password Secret', () => {
    const documentation = readFileSync('site/docs/usage/self-hosting.md', 'utf8');

    expect(documentation).toContain('built-in versioned password hash');
    expect(documentation).toContain('shared out-of-band with the instance operator');
    expect(documentation).not.toContain('PROMPTFOO_AUTH_INITIAL_PASSWORD_FILE');
    expect(documentation).not.toContain('auth.bootstrapSecret');
  });

  it('does not describe a Docker bridge-published HTTP port as loopback', () => {
    const documentation = readFileSync('site/docs/usage/self-hosting.md', 'utf8');

    expect(documentation).toContain('--network host');
    expect(documentation).toContain("Docker's default bridge network");
    expect(documentation).toContain('login is rejected');
    expect(documentation).toContain('HTTPS reverse proxy');
    expect(documentation).toContain('proxy_set_header X-Forwarded-Proto $scheme;');
  });
});
