// Stdio transport for local MCP servers: newline-delimited JSON-RPC over a child process.

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { Channel } from './channel';
import { McpError, serverRequestReply } from './channel';

export interface StdioChannelOptions {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  timeoutMs?: number;
  onStderr?: (chunk: string) => void;
}

interface Pending {
  resolve: (v: any) => void;
  reject: (e: any) => void;
  timer: any;
  method: string;
}

export class StdioChannel implements Channel {
  private proc: ChildProcessWithoutNullStreams;
  private buffer = '';
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private stderr = '';

  constructor(private opts: StdioChannelOptions) {
    this.proc = spawn(opts.command, opts.args ?? [], {
      cwd: opts.cwd,
      env: { ...process.env, ...(opts.env ?? {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
    }) as ChildProcessWithoutNullStreams;

    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk: string) => this.onData(chunk));
    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-8000);
      this.opts.onStderr?.(chunk);
    });
    this.proc.on('exit', (code) => {
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new McpError(`server process exited (code ${code}) during ${p.method}. stderr: ${this.stderr.slice(-500)}`));
      }
      this.pending.clear();
    });
    this.proc.on('error', (err: any) => {
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new McpError(`failed to start server: ${err?.message ?? err}`));
      }
      this.pending.clear();
    });
  }

  get stderrTail() {
    return this.stderr;
  }

  private onData(chunk: string) {
    this.buffer += chunk;
    let idx: number;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        continue; // server logging on stdout; ignore
      }
      if (msg && typeof msg.method === 'string' && msg.id !== undefined && msg.id !== null) {
        // server -> client request: answer so the server never blocks waiting on us
        this.proc.stdin.write(JSON.stringify(serverRequestReply(msg.method, msg.id)) + '\n');
        continue;
      }
      if (msg && typeof msg.id === 'number' && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new McpError(`${p.method} failed: ${msg.error.message ?? JSON.stringify(msg.error)}`, msg.error.code));
        else p.resolve(msg.result);
      }
    }
  }

  async request(method: string, params?: any): Promise<any> {
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params: params ?? {} });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new McpError(`${method} timed out. stderr: ${this.stderr.slice(-400)}`));
      }, this.opts.timeoutMs ?? 30000);
      this.pending.set(id, { resolve, reject, timer, method });
      this.proc.stdin.write(payload + '\n', (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(new McpError(`write failed: ${err.message}`));
        }
      });
    });
  }

  async notify(method: string, params?: any): Promise<void> {
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params: params ?? {} }) + '\n');
  }

  async close(): Promise<void> {
    try {
      this.proc.stdin.end();
      this.proc.kill('SIGTERM');
      setTimeout(() => {
        try {
          this.proc.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      }, 1500);
    } catch {
      /* ignore */
    }
  }
}
