import net from 'node:net';

const guard = Symbol.for('tango.isolated.socket.guard');
const prototype = net.Socket.prototype as any;
if (!prototype[guard]) {
  const ownedPorts = new Set<number>([1, 20000 + (process.pid % 20000)]);
  const listen = net.Server.prototype.listen;
  net.Server.prototype.listen = function (...args: any[]) {
    let tracked = false;
    const track = () => {
      if (tracked) return;
      const address = this.address();
      if (address && typeof address === 'object') {
        tracked = true;
        ownedPorts.add(address.port);
        this.once('close', () => ownedPorts.delete(address.port));
      }
    };
    this.once('listening', track);
    const result = (listen as any).apply(this, args);
    track();
    return result;
  } as any;
  const connect = prototype.connect;
  prototype.connect = function (...args: any[]) {
    const input = Array.isArray(args[0]) ? args[0][0] : args[0];
    const options = typeof input === 'object' ? input : { port: input, host: typeof args[1] === 'string' ? args[1] : 'localhost' };
    if (options?.path || (typeof input === 'string' && !/^\d+$/.test(input))) return connect.apply(this, args);
    const host = String(options?.host ?? 'localhost').replace(/^\[|\]$/g, '');
    if (!['localhost', '127.0.0.1', '::1'].includes(host) || !ownedPorts.has(Number(options?.port))) {
      throw new Error('TANGO_NETWORK_BLOCKED_NON_FIXTURE');
    }
    return connect.apply(this, args);
  };
  prototype[guard] = true;
}
