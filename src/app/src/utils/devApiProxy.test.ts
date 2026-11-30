import { describe, expect, it } from 'vitest';
import { createDevApiProxy } from './devApiProxy';

describe('createDevApiProxy', () => {
  it('proxies HTTP APIs and Socket.IO through the same frontend origin', () => {
    const proxy = createDevApiProxy('http://localhost:15500');

    expect(proxy['/api']).toMatchObject({ target: 'http://localhost:15500' });
    expect(proxy['/socket.io']).toMatchObject({ target: 'http://localhost:15500', ws: true });
  });

  it('preserves an API base path for both HTTP and Socket.IO requests', () => {
    const proxy = createDevApiProxy('https://promptfoo.example.com/promptfoo/');

    expect(proxy['/api'].rewrite?.('/api/auth/session')).toBe('/promptfoo/api/auth/session');
    expect(proxy['/socket.io'].rewrite?.('/socket.io/')).toBe('/promptfoo/socket.io/');
  });
});
