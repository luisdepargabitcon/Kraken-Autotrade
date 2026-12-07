import net from 'node:net';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import './network-guard.ts';

for (const [host, port] of [['fixture.invalid', 443], ['127.0.0.1', 5432]] as const) {
  const socket = new net.Socket();
  assert.throws(() => socket.connect({ host, port }), /TANGO_NETWORK_BLOCKED_NON_FIXTURE/);
  socket.destroy();
}
const server = net.createServer(socket => socket.end('fixture'));
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
assert.ok(address && typeof address === 'object');
const port = address.port;
const received = await new Promise<string>((resolve, reject) => {
  const socket = net.createConnection({ host: '127.0.0.1', port });
  let text = '';
  socket.on('data', data => { text += data; });
  socket.on('end', () => resolve(text));
  socket.on('error', reject);
});
assert.equal(received, 'fixture');
await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
const closed = new net.Socket();
assert.throws(() => closed.connect({ host: '127.0.0.1', port }), /TANGO_NETWORK_BLOCKED_NON_FIXTURE/);
closed.destroy();
const immediate = net.createServer(socket => socket.end('immediate')).listen(0);
try {
  const immediateAddress = immediate.address();
  assert.ok(immediateAddress && typeof immediateAddress === 'object');
  const connected = net.createConnection({ host: '127.0.0.1', port: immediateAddress.port });
  const value = await new Promise<string>((resolve, reject) => {
    let text = '';
    connected.on('data', data => { text += data; });
    connected.on('end', () => resolve(text));
    connected.on('error', reject);
  });
  assert.equal(value, 'immediate');
} finally {
  await new Promise<void>((resolve, reject) => immediate.close(e => e ? reject(e) : resolve()));
}
const result = { passed: 5, failed: 0, checks: ['external host refused before DNS/socket connection', 'non-fixture local PostgreSQL port refused', 'owned ephemeral TCP fixture works', 'closed fixture port is no longer allowed'],
  note: 'The isolated Vitest setup additionally permits its own embedded PostgreSQL PID-derived port and inert dummy port 1. No public or private remote service contacted.' };
fs.writeFileSync(new URL('./network-guard-results.json', import.meta.url), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result));
