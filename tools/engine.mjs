#!/usr/bin/env node
// Headless ModelLab 控制器：静态服务（工作台 / 暂存 / 库）+ Chrome CDP。
// 几何引擎零移植：所有几何/UV/审计操作都在页面里跑 window.ModelLab。
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.bbmodel': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
};

export const CHROME_CANDIDATES = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
];

function findChrome() {
  const p = CHROME_CANDIDATES.find((x) => fs.existsSync(x));
  if (!p) throw new Error('找不到 Chrome/Edge，试过:\n' + CHROME_CANDIDATES.join('\n'));
  return p;
}

function serveMounts(mounts) {
  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      let rel = decodeURIComponent(url.pathname);
      if (rel === '/' || rel === '') rel = '/lab/model-lab.html';
      const seg = rel.split('/')[1];
      const mount = mounts[seg];
      if (!mount) return res.writeHead(404, { 'content-type': 'text/plain' }).end('no mount');
      const rest = rel.slice(seg.length + 2);
      const file = path.normalize(path.join(mount, rest));
      if (!file.startsWith(path.normalize(mount))) return res.writeHead(403).end('forbidden');
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) return res.writeHead(404).end('not found');
      res.writeHead(200, {
        'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'cache-control': 'no-store',
        'access-control-allow-origin': '*',
      });
      res.end(fs.readFileSync(file));
    } catch (e) {
      res.writeHead(500, { 'content-type': 'text/plain' }).end(String(e));
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

export class Engine {
  constructor({ workbench, stage, library, chrome } = {}) {
    this.workbench = path.resolve(workbench);
    this.stage = path.resolve(stage);
    this.library = library ? path.resolve(library) : null;
    this.chromePath = chrome || findChrome();
    this.server = null;
    this.port = 0;
    this.chrome = null;
    this.ws = null;
    this.nextId = 0;
    this.pending = new Map();
    this.profile = null;
  }

  url(rel) { return `http://127.0.0.1:${this.port}${rel}`; }

  async start() {
    fs.mkdirSync(this.stage, { recursive: true });
    const mounts = { lab: this.workbench, stage: this.stage };
    if (this.library) mounts.lib = this.library;
    const { server, port } = await serveMounts(mounts);
    this.server = server;
    this.port = port;

    this.profile = fs.mkdtempSync(path.join(os.tmpdir(), 'partkit-chrome-'));
    this.chrome = spawn(this.chromePath, [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${this.profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--mute-audio',
      '--enable-unsafe-swiftshader',
      '--window-size=1400,1000',
      'about:blank',
    ], { stdio: 'ignore' });

    const cdpPort = await this.#waitCdpPort();
    const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    const page = list.find((t) => t.type === 'page');
    if (!page) throw new Error('Chrome 没有可用页面目标');
    this.ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', rej, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const p = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
      }
    });
    await this.#send('Page.enable');
    await this.#send('Runtime.enable');
    await this.#send('Page.navigate', { url: this.url('/lab/model-lab.html') });
    const t0 = Date.now();
    while (Date.now() - t0 < 40000) {
      try { if (await this.evaluate('!!(window.ModelLab && ModelLab.state.ready)')) return this; } catch (e) { /* 页面还没就绪 */ }
      await sleep(250);
    }
    throw new Error('ModelLab 页面 40s 内未就绪');
  }

  async #waitCdpPort(timeout = 25000) {
    const file = path.join(this.profile, 'DevToolsActivePort');
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      if (fs.existsSync(file)) {
        const txt = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
        if (txt[0]) return Number(txt[0]);
      }
      await sleep(120);
    }
    throw new Error('Chrome DevTools 端口未出现');
  }

  #send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const res = await this.#send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) {
      const d = res.exceptionDetails;
      throw new Error((d.exception && (d.exception.description || d.exception.value)) || d.text);
    }
    return res.result.value;
  }

  /* 整页截图（含左右面板），用于交付"带右栏、选中相关骨"的验收图 */
  async capturePage() {
    await this.#send('Page.bringToFront').catch(() => {});
    const res = await this.#send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    return res.data;
  }

  /* 把一个函数 + JSON 参数送进页面执行（参数走 JSON，避免字符串拼接出错） */
  async run(fnSource, ...args) {
    const expr = `(async () => { const fn = ${fnSource}; return await fn(...${JSON.stringify(args)}); })()`;
    return this.evaluate(expr);
  }

  async close() {
    try { this.ws && this.ws.close(); } catch (e) { /* ignore */ }
    try { this.chrome && this.chrome.kill(); } catch (e) { /* ignore */ }
    try { this.server && this.server.close(); } catch (e) { /* ignore */ }
    await sleep(120);
    try { this.profile && fs.rmSync(this.profile, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
}
