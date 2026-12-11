// Run by `pnpm doctor` in its own process, because the checks are synchronous. Prints `ok`, or why
// the connection failed. The server listens the way the build's API does, with no host, which means
// every address (`::`) where the computer has IPv6; the build's tests connect to it at 127.0.0.1.
import net from 'node:net';

const server = net.createServer((socket) => socket.end());

let answered = false;

function finish(answer, socket) {
  if (answered) return;
  answered = true;
  console.log(answer);
  socket?.destroy();
  server.close();
}

server.once('error', (error) => finish(`listen failed: ${error.code ?? error.message}`));
server.listen(0, () => {
  const socket = net.connect({ host: '127.0.0.1', port: server.address().port });
  socket.setTimeout(3000, () => finish('no answer within 3 s', socket));
  socket.once('connect', () => finish('ok', socket));
  socket.once('error', (error) => finish(error.code ?? error.message, socket));
});
