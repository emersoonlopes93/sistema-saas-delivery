// Defense in depth for offline tests: permit local HTTP test servers only.
const net = require('node:net');
const original = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const arg = args[0];
  const options = Array.isArray(arg) ? arg[0] : arg;
  const host = typeof options === 'object' && options !== null ? (options.host || options.hostname) : (typeof args[1] === 'string' ? args[1] : undefined);
  const port = typeof options === 'object' && options !== null ? options.port : typeof options === 'number' ? options : undefined;
  if (!port || !['localhost', '127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(host || 'localhost')) {
    throw new Error('Offline test blocked an outbound non-loopback connection');
  }
  return original.apply(this, args);
};
