// 端到端检查：真 Chromium（Playwright）跑打过补丁的 index.html。
//
// 为什么要起本地 http 服务：IndexedDB 在 file:// 下不可靠（opaque origin），而页面 boot
// 第一件事就是 await idbGet('nest_messages')。所以起一个只读静态服务，工作目录 = staging/。
//
// staging/ 里放的是「除 index.html 之外那几份真实文件」（theme-system.js / supabase.js /
// ombre-backend.js …，直接从 home 拷）+ 打过补丁的 index.new.html + vendor/。外网一律拦掉：
// 只有 marked 那一份走本地替身，别的请求（字体、supabase、花园后端）全部 abort，不真联网。
//
// 断言清单：
//   A. 叠着（3+ 张）：.cps / .cps-cards 在、卡片张数 = 图片数、有一张 data-pos="0"、贴边正确
//   B. 点 .cps-toggle 展开：每张一个 .cps-item、按钮变「收起」、高度真的长出来
//   C. 展开态撑得过整窗重建（renderAllMessages）—— 最容易回归的一条
//   D. 收起回叠着
//   E. 左右拨：最上面那张换人；翻到第几张也撑得过重建
//   F. 多条消息各自独立
//   G. 暗色（html.dark）下 --cps-button-bg 跟着变
//   H. 两张不叠：排一列、没按钮；单图仍是老的 .photo-single
//   I. 坏图：先退本地缩略图，再失败才 .img-load-error
//   J. 截图导出（ctx === null）直接摊开
import path from 'node:path';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';

const HERE = import.meta.dirname;
const HOME = 'C:\\Users\\MI\\Desktop\\home';
const STAGING = path.join(HERE, 'staging');
const ART = path.join(HERE, 'artifacts');
fs.mkdirSync(ART, { recursive: true });

// playwright 装在 npx 缓存里（这台机器没给工作区装依赖），按绝对路径取
const PW = process.env.PW_MODULE || path.join(
  'C:\\Users\\MI\\AppData\\Local\\npm-cache\\_npx', 'e41f203b7505f1fb', 'node_modules', 'playwright');
const { chromium } = createRequire(path.join(PW, 'package.json'))(PW);

/* ── staging：真文件 + 打补丁的 index.html + vendor ── */
for (const f of ['theme-system.js', 'supabase.js', 'ombre-backend.js', 'manifest.webmanifest', 'sw.js']) {
  const src = path.join(HOME, f);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(STAGING, f));
}
fs.copyFileSync(path.join(HERE, 'index.new.html'), path.join(STAGING, 'index.new.html'));
fs.cpSync(path.join(HERE, 'vendor'), path.join(STAGING, 'vendor'), { recursive: true });
const MARKED = fs.readFileSync(path.join(HERE, 'marked.min.js'), 'utf8');

const results = [];
const check = (name, pass, detail = '') => {
  results.push({ name, pass: !!pass, detail: String(detail) });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '   ' + detail : ''}`);
};

const svg = (color, w, h) => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="${color}"/></svg>`);
const TINY_GIF = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

const now = Date.now();
const MESSAGES = [
  { id: 'm1', role: 'user', text: '三张', time: '10:00', createdAt: now - 7000,
    images: [svg('#d9534f', 1200, 800), svg('#f0ad4e', 900, 1600), svg('#5bc0de', 1080, 1080)] },
  { id: 'm2', role: 'ai', text: '五张', time: '10:01', createdAt: now - 6500,
    images: [svg('#5cb85c', 1200, 900), svg('#8e6fd0', 800, 1400), svg('#20c997', 1080, 1080), svg('#e83e8c', 1000, 1000), svg('#6c757d', 1200, 700)] },
  { id: 'm3', role: 'user', text: '两张', time: '10:02', createdAt: now - 6000,
    images: [svg('#007bff', 1200, 800), svg('#6610f2', 800, 1200)] },
  { id: 'm4', role: 'ai', text: '一张', time: '10:03', createdAt: now - 5000,
    images: [svg('#fd7e14', 1200, 800)] },
];

const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '');
  const file = path.join(STAGING, rel || 'index.new.html');
  if (!file.startsWith(STAGING) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end('nope'); return; }
  const type = file.endsWith('.html') ? 'text/html; charset=utf-8'
    : file.endsWith('.js') ? 'text/javascript; charset=utf-8'
    : file.endsWith('.css') ? 'text/css; charset=utf-8' : 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type });
  res.end(fs.readFileSync(file));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const PORT = server.address().port;
const ORIGIN = `http://127.0.0.1:${PORT}`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
const logs = [];
page.on('console', m => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', e => logs.push(`[pageerror] ${e.message}`));

await page.route('**/*', route => {
  const url = route.request().url();
  if (url.startsWith(ORIGIN + '/')) return route.continue();
  if (url.includes('marked.min.js')) return route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: MARKED });
  return route.abort();
});

await page.addInitScript(([seed]) => {
  // 灌数据：页面 boot 时 await idbGet('nest_messages') 会读到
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
      tx.objectStore('kv').put(seed, 'nest_messages');
      tx.oncomplete = () => { db.close(); resolve(); };
    };
  });
}, [MESSAGES]);

await page.goto(ORIGIN + '/index.new.html', { waitUntil: 'load' });
await page.waitForFunction(() => window.__dbReady, null, { timeout: 15000 });
await page.waitForSelector('[data-msg-id="m1"] .cps', { timeout: 15000 });
await page.waitForTimeout(800);

const box = sel => page.$eval(sel, el => { const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; });
const count = sel => page.$$eval(sel, els => els.length);

/* ── A. 叠着 ── */
const cards = await page.$$eval('[data-msg-id="m1"] .cps-card', els => els.map(e => e.dataset.pos));
check('A1 三张就叠成 .cps-cards', cards.length === 3, `card=${cards.length}`);
check('A2 有一张在最上面（data-pos="0"）', cards.includes('0'), cards.join(','));
check('A3 展开按钮写着张数', (await page.$eval('[data-msg-id="m1"] .cps-toggle', e => e.textContent.trim())) === '展开 3',
  await page.$eval('[data-msg-id="m1"] .cps-toggle', e => e.textContent.trim()));
const stackBox = await box('[data-msg-id="m1"] .cps-cards');
check('A4 整摞是 200×228 的固定框', stackBox.w === 200 && stackBox.h === 228, `${stackBox.w}×${stackBox.h}`);
check('A5 自己发的在右边', (await page.$eval('[data-msg-id="m1"] .cps', e => e.dataset.side)) === 'right',
  await page.$eval('[data-msg-id="m1"] .cps', e => e.dataset.side));
check('A6 别人发的在左边', (await page.$eval('[data-msg-id="m2"] .cps', e => e.dataset.side)) === 'left',
  await page.$eval('[data-msg-id="m2"] .cps', e => e.dataset.side));
await page.screenshot({ path: path.join(ART, 'collapsed.png') });

/* ── B. 展开 ── */
const collapsedH = (await box('[data-msg-id="m1"] .cps')).h;
await page.click('[data-msg-id="m1"] .cps-toggle');
await page.waitForTimeout(700);
const expandedH = (await box('[data-msg-id="m1"] .cps')).h;
check('B1 展开后每张一个 .cps-item', (await count('[data-msg-id="m1"] .cps-item')) === 3, `item=${await count('[data-msg-id="m1"] .cps-item')}`);
check('B2 按钮变「收起」', (await page.$eval('[data-msg-id="m1"] .cps-toggle', e => e.textContent.trim())) === '收起');
check('B3 高度跟着长出来', expandedH > collapsedH + 100, `${collapsedH} → ${expandedH}`);
await page.screenshot({ path: path.join(ART, 'expanded.png') });

/* ── C. 重建之后展开态还在 ── */
await page.evaluate(() => renderAllMessages());
await page.waitForTimeout(500);
check('C1 整窗重建后仍是展开态', (await count('[data-msg-id="m1"] .cps-item')) === 3, `item=${await count('[data-msg-id="m1"] .cps-item')}`);

/* ── D. 收起 ── */
await page.click('[data-msg-id="m1"] .cps-toggle');
await page.waitForTimeout(700);
check('D1 收起回到叠着', (await count('[data-msg-id="m1"] .cps-card')) === 3);
check('D2 按钮变回「展开 3」', (await page.$eval('[data-msg-id="m1"] .cps-toggle', e => e.textContent.trim())) === '展开 3');

/* ── E. 左右拨 ── */
const topSrc = () => page.$$eval('[data-msg-id="m1"] .cps-card', els => {
  const c = els.find(e => e.dataset.pos === '0'); return c ? c.querySelector('img').src.slice(0, 140) : null;
});
const before = await topSrc();
const crd = await page.$eval('[data-msg-id="m1"] .cps-cards', el => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
await page.evaluate(({ x, y }) => {
  const cards = document.querySelector('[data-msg-id="m1"] .cps-cards');
  const touch = cx => new Touch({ identifier: 7, target: cards, clientX: cx, clientY: y });
  const fire = (type, cx) => {
    const list = type === 'touchend' ? [] : [touch(cx)];
    cards.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: list, targetTouches: list, changedTouches: [touch(cx)] }));
  };
  fire('touchstart', x);
  for (let i = 1; i <= 12; i++) fire('touchmove', x - i * 15);
  fire('touchend', x - 180);
}, crd);
await page.waitForTimeout(500);
const after = await topSrc();
check('E1 拨一下最上面那张换人', !!after && after !== before, after ? 'changed' : 'null');
await page.evaluate(() => renderAllMessages());
await page.waitForTimeout(500);
check('E2 翻到第几张也撑得过重建', (await topSrc()) === after);

/* ── F. 多条消息各自独立 ── */
check('F1 m2 自己还是叠着 5 张', (await count('[data-msg-id="m2"] .cps-card')) === 5, `card=${await count('[data-msg-id="m2"] .cps-card')}`);

/* ── H. 不到三张 / 单图 ── */
check('H1 两张不叠成 .cps-cards', (await count('[data-msg-id="m3"] .cps-cards')) === 0);
check('H2 两张排成一列', (await count('[data-msg-id="m3"] .cps-item')) === 2, `item=${await count('[data-msg-id="m3"] .cps-item')}`);
check('H3 两张没有展开按钮', (await count('[data-msg-id="m3"] .cps-toggle')) === 0);
check('H4 单图仍是老的 .photo-single', (await count('[data-msg-id="m4"] .photo-single')) === 1);

/* ── G. 暗色 ── */
const lightBg = await page.$eval('[data-msg-id="m2"] .cps', el => getComputedStyle(el).getPropertyValue('--cps-button-bg').trim());
await page.evaluate(() => document.documentElement.classList.add('dark'));
const darkBg = await page.$eval('[data-msg-id="m2"] .cps', el => getComputedStyle(el).getPropertyValue('--cps-button-bg').trim());
check('G1 暗色下按钮底色跟着 html.dark 换', lightBg !== darkBg, `${lightBg} → ${darkBg}`);
await page.screenshot({ path: path.join(ART, 'dark.png') });
await page.evaluate(() => document.documentElement.classList.remove('dark'));

/* ── I. 坏图兜底 ── */
const fallback = await page.evaluate(async (tiny) => {
  const host = document.createElement('div'); document.body.appendChild(host);
  const s = window.createPhotoStack(host, { images: [{ src: 'https://127.0.0.1:1/nope.png', fallback: tiny }], minCount: 3 });
  const img = host.querySelector('img');
  await new Promise(r => setTimeout(r, 600));
  const out = { usedFallback: img.src.startsWith('data:image/gif'), markedBroken: img.classList.contains('img-load-error') };
  s.destroy(); host.remove();
  return out;
}, TINY_GIF);
check('I1 远程图取不到 → 退回本地缩略图', fallback.usedFallback, JSON.stringify(fallback));
check('I2 缩略图在就不标裂图', !fallback.markedBroken, JSON.stringify(fallback));

/* ── J. 截图导出那条路（ctx === null ⇒ 摊开） ── */
const shot = await page.evaluate(() => {
  const m = messages.find(x => x.id === 'm2');
  const row = buildMsgRow(m, null, null, null, false);
  const host = document.createElement('div'); host.appendChild(row); document.body.appendChild(host);
  const out = { cards: host.querySelectorAll('.cps-cards').length, items: host.querySelectorAll('.cps-item').length };
  host.remove();
  return out;
});
check('J1 截图导出直接摊开', shot.cards === 0 && shot.items === 5, JSON.stringify(shot));

// 页面 boot 时会自己连 supabase / 花园后端，这里全被 route 拦掉了，那几条 "Failed to fetch"
// 是预期的（离线跑测试的代价）；只把别的 pageerror 当失败。
/* ── K. 几何：不越界、不压按钮、展开后按发送方贴边 ── */
const geom = await page.evaluate(() => {
  const out = {};
  const r = el => { const b = el.getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), b: Math.round(b.bottom), w: Math.round(b.width), h: Math.round(b.height) }; };
  const scroll = document.getElementById('page-chat');
  const pageRect = r(scroll);
  for (const id of ['m1', 'm2', 'm3']) {
    const row = document.querySelector(`[data-msg-id="${id}"]`);
    const cps = row.querySelector('.cps');
    const box = r(cps);
    const pile = cps.querySelector('.cps-cards');
    const toggle = cps.querySelector('.cps-toggle');
    out[id] = {
      box,
      pile: pile ? r(pile) : null,
      toggle: toggle ? r(toggle) : null,
      rowRight: Math.round(r(row).r),
      rowLeft: Math.round(r(row).l),
      pageLeft: pageRect.l, pageRight: pageRect.r,
    };
  }
  out.scrollW = scroll.scrollWidth; out.clientW = scroll.clientWidth;
  return out;
});
const inPage = g => g.box.l >= g.pageLeft - 1 && g.box.r <= g.pageRight + 1;
check('K1 m1/m2/m3 都没横向越界', inPage(geom.m1) && inPage(geom.m2) && inPage(geom.m3),
  JSON.stringify({ m1: geom.m1.box, m2: geom.m2.box, page: [geom.m1.pageLeft, geom.m1.pageRight] }));
check('K2 没有产生横向滚动', geom.scrollW <= geom.clientW + 1, `${geom.scrollW} vs ${geom.clientW}`);
const noOverlap = g => !g.toggle || !g.pile || g.toggle.l >= g.pile.r - 1 || g.toggle.r <= g.pile.l + 1;
check('K3 展开按钮压在照片边上、不盖住照片', noOverlap(geom.m1) && noOverlap(geom.m2) && noOverlap(geom.m3),
  JSON.stringify({ m1: [geom.m1.pile, geom.m1.toggle], m2: [geom.m2.pile, geom.m2.toggle] }));
check('K4 自己发的摞贴着右边', geom.m1.box.r >= geom.m1.pageRight - 24, `box.r=${geom.m1.box.r} page.r=${geom.m1.pageRight}`);
check('K5 别人发的摞贴着左边（头像那侧）', geom.m2.box.l <= geom.m2.pageLeft + 60, `box.l=${geom.m2.box.l} page.l=${geom.m2.pageLeft}`);

/* 展开后贴边：自己发的每一张都贴右，别人发的贴左 */
await page.click('[data-msg-id="m2"] .cps-toggle');
await page.waitForTimeout(700);
const align = await page.evaluate(() => {
  const items = [...document.querySelectorAll('[data-msg-id="m2"] .cps-item')].map(el => {
    const b = el.getBoundingClientRect(); return Math.round(b.right);
  });
  const cps = document.querySelector('[data-msg-id="m2"] .cps').getBoundingClientRect();
  return { rights: items, cpsRight: Math.round(cps.right) };
});
check('K6 展开后悄悄贴左（别人发的）', new Set(align.rights).size === 1 && align.rights[0] <= align.cpsRight,
  JSON.stringify(align));
await page.click('[data-msg-id="m2"] .cps-toggle');
await page.waitForTimeout(700);

const errs = logs.filter(l => l.includes('[pageerror]') && !/Failed to fetch|ERR_FAILED|net::/i.test(l));
check('Z1 没有 pageerror（离线连不上后端的那些不算）', errs.length === 0, errs.slice(0, 2).join(' | '));

await browser.close();
server.close();
fs.writeFileSync(path.join(ART, 'console.log'), logs.join('\n'));
const failed = results.filter(r => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
