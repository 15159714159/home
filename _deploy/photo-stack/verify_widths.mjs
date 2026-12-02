// 多宽度回归：不同的手机宽度下，这一摞 + 展开按钮是否越界 / 被裁掉。
// （#page-chat 是 overflow-x:hidden，越界不会出现滚动条，只会把按钮切掉，所以必须量。）
import path from 'node:path';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';

const HERE = import.meta.dirname;
const STAGING = path.join(HERE, 'staging');
const PW = path.join('C:\\Users\\MI\\AppData\\Local\\npm-cache\\_npx', 'e41f203b7505f1fb', 'node_modules', 'playwright');
const { chromium } = createRequire(path.join(PW, 'package.json'))(PW);
fs.copyFileSync(path.join(HERE, 'index.new.html'), path.join(STAGING, 'index.new.html'));

const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '');
  const file = path.join(STAGING, rel);
  if (!file.startsWith(STAGING) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end('nope'); return; }
  res.writeHead(200, { 'Content-Type': file.endsWith('.html') ? 'text/html; charset=utf-8' : file.endsWith('.css') ? 'text/css' : 'text/javascript' });
  res.end(fs.readFileSync(file));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch();
const rows = [];
for (const width of [320, 360, 375, 390, 430, 768]) {
  const page = await browser.newPage({ viewport: { width, height: 844 } });
  await page.addInitScript(() => {
    window.__dbReady = new Promise(resolve => {
      const req = indexedDB.open('nest_idb', 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
        if (!db.objectStoreNames.contains('thumbs')) db.createObjectStore('thumbs');
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('kv', 'readwrite');
        const s = (c, w, h) => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="${c}"/></svg>`);
        tx.objectStore('kv').put([
          { id: 'u', role: 'user', text: '自己', time: '10:00', createdAt: Date.now() - 6000, images: [s('#d9534f', 1200, 800), s('#f0ad4e', 900, 1600), s('#5bc0de', 1080, 1080)] },
          { id: 'a', role: 'ai', text: '别人', time: '10:01', createdAt: Date.now() - 5000, images: [s('#5cb85c', 1200, 900), s('#8e6fd0', 800, 1400), s('#20c997', 1080, 1080)] },
        ], 'nest_messages');
        tx.oncomplete = () => { db.close(); resolve(); };
      };
    });
  });
  await page.goto(ORIGIN + '/index.new.html', { waitUntil: 'load' });
  await page.waitForSelector('[data-msg-id="u"] .cps', { timeout: 15000 });
  await page.waitForTimeout(500);
  const m = await page.evaluate(() => {
    const out = {};
    for (const id of ['u', 'a']) {
      const cps = document.querySelector(`[data-msg-id="${id}"] .cps`);
      const t = cps.querySelector('.cps-toggle').getBoundingClientRect();
      const c = cps.getBoundingClientRect();
      out[id] = { cpsL: Math.round(c.left), cpsR: Math.round(c.right), btnL: Math.round(t.left), btnR: Math.round(t.right) };
    }
    const sc = document.getElementById('page-chat');
    out.viewport = window.innerWidth;
    out.clipped = sc.scrollWidth > sc.clientWidth + 1;
    return out;
  });
  rows.push({ width, ...m });
  await page.close();
}
await browser.close(); server.close();

console.log('width | 自己 cps L..R 按钮 L..R | 别人 cps L..R 按钮 L..R | 越界');
for (const r of rows) {
  const bad = r.clipped || r.u.btnL < 0 || r.u.btnR > r.width || r.a.btnL < 0 || r.a.btnR > r.width;
  console.log(`${String(r.width).padStart(5)} | ${r.u.cpsL}..${r.u.cpsR}  ${r.u.btnL}..${r.u.btnR} | ${r.a.cpsL}..${r.a.cpsR}  ${r.a.btnL}..${r.a.btnR} | ${bad ? 'BAD' : 'ok'}`);
}
const bads = rows.filter(r => r.clipped || r.u.btnL < 0 || r.u.btnR > r.width || r.a.btnL < 0 || r.a.btnR > r.width);
process.exit(bads.length ? 1 : 0);
