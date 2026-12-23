import { spawn } from 'node:child_process';

export class ProcessTimeoutError extends Error {
  constructor(command, timeoutMs) {
    super(`Process timed out`);
    this.name = 'ProcessTimeoutError';
    this.code = 'ETIMEDOUT';
    this.command = command;
    this.timeoutMs = timeoutMs;
  }
}

export class ProcessExitError extends Error {
  constructor(command, exitCode, stdout = '', stderr = '', signal = null) {
    const detail = String(stderr || stdout || '').trim().split(/\r?\n/).slice(-3).join(' | ');
    super(`${command} exit code ${exitCode ?? signal ?? 'unknown'}${detail ? `：${detail}` : ''}`);
    this.name = 'ProcessExitError';
    this.code = 'EPROCESS';
    this.command = command;
    this.exitCode = exitCode;
    this.signal = signal;
    this.stdout = stdout;
    this.stderr = stderr;
  }
}

export function execFileCapture(command, args = [], options = {}) {
  const {
    timeoutMs = 60_000,
    cwd,
    env,
    maxBuffer = 64 * 1024 * 1024,
    windowsHide = true,
  } = options;

  return new Promise((resolve, reject) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let overflowed = false;
    let timer = null;
    let child;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const succeed = (value) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };

    try {
      child = spawn(command, args.map((arg) => String(arg)), {
        cwd,
        env: env ? { ...process.env, ...env } : process.env,
        windowsHide,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
      });
    } catch (error) {
      reject(error);
      return;
    }

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill('SIGKILL');
        } catch {

        }
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
    }

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk) => {
      stdout += chunk;
      if (stdout.length > maxBuffer) {
        overflowed = true;
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
    });
    child.stderr?.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-maxBuffer);
    });
    child.on('error', (error) => {
      fail(error);
    });
    child.on('close', (code, signal) => {
      if (timedOut) {
        fail(new ProcessTimeoutError(command, timeoutMs));
        return;
      }
      if (overflowed) {
        fail(new Error(`${command} exceeded the output limit.`));
        return;
      }
      if (code !== 0) {
        fail(new ProcessExitError(command, code, stdout, stderr, signal));
        return;
      }
      succeed({ stdout, stderr, code: 0 });
    });
  });
}
