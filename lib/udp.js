import dgram from 'node:dgram';
import { decode, encode } from './osc.js';

/**
 * UDP link to one device. The socket is "connected", so the OS drops packets
 * from any other sender and tells us when the port is closed.
 */
export class OscLink {
  constructor({ host, port, onMessage = () => {}, onError = () => {} }) {
    Object.assign(this, { host, port, onMessage, onError, ready: false, closed: false });
    this.open();
  }

  open() {
    if (this.closed) return;
    const socket = dgram.createSocket('udp4');
    this.socket = socket;
    const fail = (err) => {
      if (this.closed || this.socket !== socket) return;
      this.onError(err);
      if (this.ready) return; // e.g. ECONNREFUSED: socket is still usable
      this.socket = null;
      try { socket.close(); } catch { /* already closed */ }
      this.retry = setTimeout(() => this.open(), 5000);
    };
    socket.on('error', fail);
    socket.on('message', (buf) => {
      const msg = decode(buf);
      if (msg && !this.closed) this.onMessage(msg);
    });
    socket.connect(this.port, this.host, (err) => {
      if (this.closed || this.socket !== socket) return;
      if (err) return fail(err);
      this.ready = true;
      this.onReady?.();
    });
  }

  /** Returns false if the packet could not even be attempted. */
  send(address, args = []) {
    if (!this.ready || this.closed) return false;
    this.socket.send(encode(address, args), (err) => { if (err && !this.closed) this.onError(err); });
    return true;
  }

  close() {
    this.closed = true;
    clearTimeout(this.retry);
    if (!this.socket) return;
    // Let any just-queued packets leave before closing.
    const s = this.socket;
    setTimeout(() => { try { s.close(); } catch { /* already closed */ } }, 50);
  }
}
