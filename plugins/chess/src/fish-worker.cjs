// Isolate synchronous WASM search from the Next server's event loop.
const { parentPort } = require('node:worker_threads');
const fish = require('./stockfish-19-lite-single.cjs')();
fish.listener = (line) => parentPort.postMessage(line);
parentPort.on('message', (commands) => {
  for (const cmd of commands) fish.processCommand(cmd);
});
