interface DevApiProxyOptions {
  target: string;
  rewrite: (path: string) => string;
  ws?: boolean;
}

export function createDevApiProxy(apiBaseUrl: string): Record<string, DevApiProxyOptions> {
  const apiUrl = new URL(apiBaseUrl);
  const basePath = apiUrl.pathname.replace(/\/+$/, '');
  const rewrite = (path: string) => `${basePath}${path}`;
  const httpProxy: DevApiProxyOptions = { target: apiUrl.origin, rewrite };

  return {
    '/api': httpProxy,
    '/socket.io': { ...httpProxy, ws: true },
  };
}
