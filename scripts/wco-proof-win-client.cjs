// Own one PowerShell process for the entire proof. Native Add-Type/JIT is
// paid once; a failed or timed-out helper cannot stall every later operation.
const { spawn, spawnSync } = require('node:child_process');
const { createInterface } = require('node:readline');
const path = require('node:path');
const assert = require('node:assert/strict');

function startWindowsHelper() {
  const started = Date.now();
  const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'wco-proof-win.ps1')], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const diagnostics = { status: 'starting', stderrTail: '' };
  let pending, stopping = false;
  const lines = createInterface({ input: child.stdout });
  const closed = new Promise(resolve => child.once('close', resolve));
  function terminate() {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { timeout: 10_000, windowsHide: true, stdio: 'ignore' });
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }
  }
  function fail(reason) {
    if (diagnostics.failure) return;
    diagnostics.status = 'unavailable';
    diagnostics.failure = reason;
    pending?.reject(new Error(reason));
    if (!stopping) terminate();
  }
  function nextReply(timeout, label) {
    assert.ok(!pending, 'Native helper requests must be sequential');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => fail(`PowerShell native helper ${label} timed out after ${timeout} ms`), timeout);
      const settle = fn => value => { clearTimeout(timer); pending = undefined; fn(value); };
      pending = { resolve: settle(resolve), reject: settle(reject) };
    });
  }
  const ready = nextReply(90_000, 'startup').then(packet => {
    assert.equal(packet.ready, true, 'PowerShell helper did not send readiness');
    if (!diagnostics.failure) diagnostics.status = 'ready';
    diagnostics.startupMs = Date.now() - started;
  });
  // A launch error before the first measurement is still an explicitly
  // labelled fallback, not an unhandled rejection or repeated launch.
  ready.catch(error => fail(error.message));
  lines.on('line', line => {
    if (!pending) { if (!stopping) fail('Unexpected PowerShell helper output'); return; }
    try { pending.resolve(JSON.parse(line)); }
    catch (error) { fail(`Invalid PowerShell helper JSON: ${error.message}`); }
  });
  child.stderr.on('data', chunk => { diagnostics.stderrTail = (diagnostics.stderrTail + chunk.toString()).slice(-16_384); });
  child.on('error', error => fail(`PowerShell helper launch failed: ${error.message}`));
  child.stdin.on('error', error => { if (!stopping) fail(`PowerShell helper pipe failed: ${error.message}`); });
  child.once('close', (code, signal) => { if (!stopping) fail(`PowerShell helper exited (${signal ?? code})`); });
  return {
    diagnostics,
    async call(handle, mode, args = {}) {
      await ready;
      if (diagnostics.failure) throw new Error(diagnostics.failure);
      const reply = nextReply(20_000, mode);
      child.stdin.write(JSON.stringify({ handle, mode, ...args }) + '\n');
      const packet = await reply;
      if (!packet.ok) throw new Error(packet.error ?? 'PowerShell native operation failed');
      return packet.value;
    },
    async close() {
      stopping = true;
      pending?.reject(new Error('PowerShell helper closed before reply'));
      child.stdin.end();
      let timer;
      const exited = await Promise.race([closed.then(() => true), new Promise(resolve => { timer = setTimeout(() => resolve(false), 3000); })]);
      clearTimeout(timer);
      if (!exited) terminate();
      diagnostics.shutdown = exited ? 'closed' : 'terminated';
      lines.close();
    },
  };
}
module.exports = { startWindowsHelper };
