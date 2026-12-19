// Preload only in offline CLI tests. Fail even if the SDK catches the error.
import { Socket } from 'node:net';
function denied() {
  process.exitCode = 1;
  throw Error('Offline evaluation attempted network access');
}
Socket.prototype.connect = denied;
globalThis.fetch = denied;
