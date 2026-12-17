// Independent detection layer: Node publishes every client TCP socket on the
// `net.client.socket` diagnostics channel. A socket that connects without having passed the
// guard's net patch (for example one opened with a reference captured before the guard loaded)
// is logged as a detected bypass and destroyed when enforcing.
import dc from 'node:diagnostics_channel';
import { DENY } from '../decide.js';

/** @param {import('../guard.js').Guard} guard */
export function install(guard) {
  dc.subscribe('net.client.socket', ({ socket }) => {
    socket.once('connect', () => {
      if (guard.approvedSockets.has(socket)) return;
      const host = socket._host ?? socket.remoteAddress ?? null;
      guard.record('socket-observed', { scheme: 'tcp', host, port: socket.remotePort ?? null }, {
        decision: DENY,
        flowId: null,
        reason: 'bypass detected after connect: socket did not pass through the guard',
        identityLinked: false,
      });
      if (guard.enforcing) socket.destroy(new Error('Ripyu guard: socket opened outside the guard was destroyed'));
    });
  });
}
