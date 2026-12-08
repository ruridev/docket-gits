'use strict';

// For Docker (compose.yaml): runs reach a model server only at 127.0.0.1:<port> (localBase in hermes.js), but on
// Windows the model server runs on the host, outside the container. For each port in DOCKET_RELAY this listens on
// the container's 127.0.0.1:<port> and passes each connection unchanged to the same port on the host
// (host.docker.internal, or DOCKET_RELAY_HOST). Unset (macOS and Linux without Docker), nothing is started.

const net = require('node:net');

// The ports in a comma-separated list; anything else is left out
const relayPorts = (spec) => [...new Set(String(spec || '').split(',').map((p) => Number(p.trim())).filter((p) => Number.isInteger(p) && p > 0 && p < 65536))];

function startRelays(spec = process.env.DOCKET_RELAY, host = process.env.DOCKET_RELAY_HOST || 'host.docker.internal') {
  return relayPorts(spec).map((port) => net.createServer((sock) => {
    const up = net.connect(port, host);
    const done = () => { sock.destroy(); up.destroy(); };
    for (const s of [sock, up]) for (const ev of ['end', 'close', 'error']) s.on(ev, done);
    sock.pipe(up);
    up.pipe(sock);
  }).on('error', (e) => console.error(`relay 127.0.0.1:${port}: ${e.code || e.message}`))
    .listen(port, '127.0.0.1', () => console.log(`relay: 127.0.0.1:${port} -> ${host}:${port}`)));
}

module.exports = { relayPorts, startRelays };
