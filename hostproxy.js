'use strict';

// A run's way to the model providers off this PC (opencode-user.js plan): an HTTP proxy on 127.0.0.1 that connects
// only to the exact host:port pairs it was started with and refuses everything else, before any name lookup. HTTPS
// goes through as a CONNECT tunnel (the proxy never sees inside it); plain http to an allowed host:port is forwarded.
// It lives as long as its run. The sandbox lets the run reach only this port (and loopback model servers), so this
// list is all of the network the run has, besides docket-act.

const http = require('node:http');
const net = require('node:net');

const allowedOf = (list) => new Set(list.map((e) => `${String(e.host).toLowerCase()}:${Number(e.port)}`));

// host:port of a CONNECT target or an absolute URL, lower-cased, or null
function targetOf(req) {
  if (req.method === 'CONNECT') {
    const m = /^\[?([^\]]+?)\]?:(\d{1,5})$/.exec(req.url || '');
    return m ? { host: m[1].toLowerCase(), port: Number(m[2]) } : null;
  }
  try {
    const u = new URL(req.url);
    if (u.protocol !== 'http:') return null;
    return { host: u.hostname.toLowerCase(), port: Number(u.port) || 80, url: u };
  } catch {
    return null;
  }
}

/** Starts the proxy for hosts ([{ host, port }]). Resolves to { port, close() }. log(line): each refusal, for the run's log. */
function startHostProxy(hosts, { log = () => {} } = {}) {
  const allowed = allowedOf(hosts);
  const ok = (t) => t && allowed.has(`${t.host}:${t.port}`);
  const server = http.createServer((req, res) => {
    const t = targetOf(req);
    if (!ok(t)) {
      log(`refused ${req.method} ${t ? `${t.host}:${t.port}` : 'a request'}: not a host of the provider`);
      return res.writeHead(403).end();
    }
    const up = http.request({ host: t.host, port: t.port, path: t.url.pathname + t.url.search, method: req.method, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    up.on('error', () => res.destroy());
    req.pipe(up);
  });
  // Tunnels are no longer the server's connections: closed with it all the same
  const tunnels = new Set();
  server.on('connect', (req, sock, head) => {
    sock.on('error', () => {});
    tunnels.add(sock);
    sock.on('close', () => tunnels.delete(sock));
    const t = targetOf(req);
    if (!ok(t)) {
      log(`refused CONNECT ${t ? `${t.host}:${t.port}` : 'a request'}: not a host of the provider`);
      return sock.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    }
    const up = net.connect(t.port, t.host, () => {
      sock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head?.length) up.write(head);
      up.pipe(sock);
      sock.pipe(up);
    });
    up.on('error', () => sock.destroy());
    sock.on('close', () => up.destroy());
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({
      port: server.address().port,
      close: () => new Promise((done) => {
        for (const s of tunnels) s.destroy();
        server.closeAllConnections?.();
        server.close(() => done());
      }),
    }));
  });
}

module.exports = { startHostProxy, targetOf };
