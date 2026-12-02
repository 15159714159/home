// 把上游 chat-photo-stack（MIT）转成本站能直接用的静态文件：
//   vendor/chat-photo-stack.js  —— 经典脚本（挂 window.createPhotoStack），不是 ES module
//   vendor/chat-photo-stack.css —— 原样
//   vendor/chat-photo-stack.LICENSE
//
// 为什么改成经典脚本：本站是「一个 index.html + 一堆经典 <script>」的老结构，主渲染路径是同步的
// （renderAllMessages() 在 boot 里直接跑）。<script type="module"> 一律 defer 到文档解析完，
// 那时候 buildMsgRow 已经用不到 createPhotoStack 了，所以只把 export 摘掉换成挂 window。
//
// 除 export 之外只有 4 处改动，全部以 [home] 标出，方便以后换上游版本时对 diff：
//   1) openAtStart —— 整窗重建 / repaintTail 的 refreshRow 会把这一行整行重造，得能按原状态还原
//   2) state()     —— 把「展开没有 / 翻到第几张」读回去，存进 photoStackStates
//   3) fallback    —— 远程图取不到时先退回本地缩略图（跟站内单图/列表同一套兜底）
//   4) lazy        —— 聊天记录可能同时挂几百张图，卡片里的 <img> 一律 loading="lazy"
import fs from 'node:fs';
import path from 'node:path';

const HERE = import.meta.dirname;
const SRC = path.join(HERE, 'chat-photo-stack.upstream.js');
const OUT = path.join(HERE, 'vendor');
fs.mkdirSync(OUT, { recursive: true });

let js = fs.readFileSync(SRC, 'utf8');
const swap = (needle, replacement, label) => {
  const n = js.split(needle).length - 1;
  if (n !== 1) throw new Error(`上游文件里 "${label}" 的锚点出现 ${n} 次（应为 1 次），可能上游改版了`);
  js = js.replace(needle, replacement);
};

/* ── export → 挂全局 ── */
swap('export function createPhotoStack(root, options){', 'function createPhotoStack(root, options){', 'createPhotoStack');
swap('\nexport default createPhotoStack;\n', '\nwindow.createPhotoStack = createPhotoStack;\n', 'default export');

/* ── [home] 1) 一开始就是展开态（重建一条已经展开的行时用） ── */
swap(
  'let open = count < minCount;          // too few to stack: just a column, no button',
  'let open = count < minCount || !!options.openAtStart;   // [home] 行被重建时按原状态还原',
  'open 初始化');

/* ── [home] 3) fallback + 4) lazy ── */
swap(
  '    img.alt = im.alt || "";\n    img.src = im.src;',
  `    img.alt = im.alt || "";
    img.loading = "lazy";   // [home] 长聊里同时挂着的图可能几百张
    img.src = im.src;
    /* [home] 远程图取不到 → 先退回本地缩略图，再失败才由 .img-load-error 接管（同单图/列表） */
    if (im.fallback){
      img.dataset.fallback = im.fallback;
      img.addEventListener("error", () => {
        const fb = img.dataset.fallback || "";
        if (fb && img.src !== fb){ img.dataset.fallback = ""; img.src = fb; return; }
        img.classList.add("img-load-error");
      });
    }`,
  'img.src 赋值');

/* ── [home] 2) 读回当前状态 ── */
swap(
  '    isOpen: () => open,',
  '    isOpen: () => open,\n    state: () => ({ open, current }),   // [home] 读回用户留在这一摞上的状态',
  'isOpen');

/* 文件头注明来源与补丁 */
const banner = js.indexOf('/*!');
const bannerEnd = js.indexOf('*/', banner) + 2;
js = js.slice(0, banner) + `/*!
 * chat-photo-stack — a pile of photos for chat bubbles.
 * Swipe through the pile; tap "expand" and the photos slide out into a column.
 *
 * 来源：https://github.com/TheSAAADSalmon/chat-photo-stack （MIT，LICENSE 见 chat-photo-stack.LICENSE）
 * 本站改动只有 4 处，代码里均以 [home] 标出：openAtStart / state() / fallback / lazy。
 * 换上游版本：把 src/chat-photo-stack.js 覆盖回 chat-photo-stack.upstream.js，重跑 build_vendor.mjs。
 * MIT License.
 */` + js.slice(bannerEnd);

fs.writeFileSync(path.join(OUT, 'chat-photo-stack.js'), js);
fs.copyFileSync(path.join(HERE, 'chat-photo-stack.upstream.css'), path.join(OUT, 'chat-photo-stack.css'));
fs.copyFileSync(path.join(HERE, 'LICENSE'), path.join(OUT, 'chat-photo-stack.LICENSE'));

for (const f of ['chat-photo-stack.js', 'chat-photo-stack.css', 'chat-photo-stack.LICENSE']) {
  console.log(f, fs.statSync(path.join(OUT, f)).size);
}
console.log('home 补丁数 =', (js.match(/\[home\]/g) || []).length);
