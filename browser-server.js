'use strict';

// The browser server of AI runs, started by browser.js inside jail.js's sandbox:
// node browser-server.js <playwright-core> <proxy port> [<port>]   (port: where it listens, 0 or none for any)
// Prints its endpoint as one JSON line, and stops when docket-gits closes its stdin (or goes away).
// Chromium's own sandbox can't start inside another sandbox (sandbox-exec, or bubblewrap's namespaces), so it is off
// here: the outer sandbox is the fence (no credentials, writes only to the temp folder, loopback only), for the page
// and the Playwright server alike.
// Every request of the page goes through the proxy, loopback included (<-loopback> takes away Chromium's default of
// going to localhost directly): on Linux the proxy is the only way out of the sandbox.

const [pkg, proxyPort, port = '0'] = process.argv.slice(2);
const { chromium } = require(pkg);

chromium.launchServer({ host: '127.0.0.1', port: Number(port), chromiumSandbox: false, proxy: { server: `http://127.0.0.1:${Number(proxyPort)}` },
  args: ['--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--proxy-bypass-list=<-loopback>'] }).then((server) => {
  process.stdout.write(`${JSON.stringify({ ws: server.wsEndpoint() })}\n`);
  const stop = () => server.close().finally(() => process.exit(0));
  process.stdin.on('end', stop);
  process.stdin.on('error', stop);
  process.stdin.resume();
}, (e) => {
  process.stderr.write(`${e.message}\n`);
  process.exit(1);
});
