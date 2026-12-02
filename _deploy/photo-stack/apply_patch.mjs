// 把 index.html 里那套自己写的「照片叠」整段换成 chat-photo-stack（vendor/chat-photo-stack.*）。
//
// 用法：
//   node apply_patch.mjs <输入 index.html> <输出 index.html>
// 只做 6 件事，每一件都要求锚点唯一（多了少了都直接报错，不猜）：
//   1. <head> 里加 vendor/chat-photo-stack.css（放在站点自己那段 <style> 之前，好让站内变量覆盖生效）
//   2. theme-system.js 之后加 vendor/chat-photo-stack.js（经典脚本，同步于主脚本之前）
//   3. 删掉 .photo-stack / .photo-list / .photo-group-toggle-btn 那批 CSS，换成把 --cps-* 接到站内主题
//   4. 删掉 buildCollapsedStack / buildExpandedList / buildPhotoGroup 那一整段，换成薄适配层
//   5. 多图挂载点：buildMsgRow 里把 ctx 一起传下去（截图导出 ctx === null，要摊开拍）
//   6. deleteMessage 里 photoDeckStates → photoStackStates；截图舞台里隐藏的按钮类名跟着换
import fs from 'node:fs';
import path from 'node:path';

const HERE = import.meta.dirname;
const [inFile, outFile] = process.argv.slice(2);
if (!inFile || !outFile) {
  console.error('用法: node apply_patch.mjs <in index.html> <out index.html>');
  process.exit(2);
}

let html = fs.readFileSync(inFile, 'utf8');
const one = (needle, label) => {
  const n = html.split(needle).length - 1;
  if (n !== 1) throw new Error(`锚点「${label}」出现 ${n} 次（应为 1 次）——index.html 结构变了，请对照重写`);
};
const swap = (needle, replacement, label) => { one(needle, label); html = html.replace(needle, replacement); };

/* ── 1. 样式表 ── */
swap(
  '<link href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@500;600&family=Inter:wght@400;500&display=swap" rel="stylesheet">\n<script src="https://cdn.jsdelivr.net/npm/marked/marked.min.js"></script>\n<style>',
  '<link href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@500;600&family=Inter:wght@400;500&display=swap" rel="stylesheet">\n<script src="https://cdn.jsdelivr.net/npm/marked/marked.min.js"></script>\n<!-- 照片叠：TheSAAADSalmon/chat-photo-stack（MIT）。wiki: 见 vendor/chat-photo-stack.LICENSE。\n     必须排在下面那段站内 <style> 之前：站内要用 --cps-* 变量和 html.dark 覆盖它。 -->\n<link rel="stylesheet" href="vendor/chat-photo-stack.css">\n<style>',
  'head 样式表');

/* ── 2. 脚本（经典脚本、放在主脚本之前；module 会被 defer 到主脚本之后，拿不到） ── */
swap(
  '<script src="theme-system.js"></script>',
  '<script src="theme-system.js"></script>\n<script src="vendor/chat-photo-stack.js"></script>',
  'theme-system.js');

/* ── 3. CSS：删旧的那套，换成站内主题变量 ── */
const cssStart = html.indexOf('.photo-single { width: 168px;');
const cssEndAnchor = '\n\n.msg-files { font-size: 12px;';
const cssEnd = html.indexOf(cssEndAnchor, cssStart);
if (cssStart < 0 || cssEnd < 0) throw new Error('CSS 段（.photo-single … .msg-files）找不到，index.html 结构变了');
const OLD_CSS = html.slice(cssStart, cssEnd);
for (const must of ['.photo-stack-card', '.photo-list-item', '.photo-group-toggle-btn', '.photo-group-content']) {
  if (!OLD_CSS.includes(must)) throw new Error(`CSS 段里没找到 ${must}，怕删错，中止`);
}
const NEW_CSS = `/* 单图：保持原样（168 方图 + 同款阴影），点开看大图走附件预览那条路 */
.photo-single { width: 168px; height: 168px; border-radius: 12px; overflow: hidden; margin-bottom: 6px; background: var(--bg-elevated); box-shadow: 0 1px 3px rgba(20,30,40,0.12), 0 3px 8px rgba(20,30,40,0.06); }
.photo-single img { width: 100%; height: 100%; object-fit: cover; display: block; }

/* 多图 = chat-photo-stack（vendor/chat-photo-stack.css）。
   这里只做三件事：把 --cps-* 接回站内主题变量、把整摞按发送方贴边、暗色跟着 html.dark。 */
.photo-group { display: flex; flex-direction: column; max-width: 100%; margin-bottom: 6px; }
.photo-group.role-user { align-items: flex-end; margin-left: auto; }
.photo-group.role-ai { align-items: flex-start; margin-right: auto; }
.photo-group .cps {
  --cps-radius: 12px;
  --cps-shadow: 0 1px 3px rgba(20,30,40,0.12), 0 3px 8px rgba(20,30,40,0.06);
  --cps-button-bg: rgba(255,255,255,0.85);
  --cps-button-color: rgba(20,30,36,0.76);
  --cps-button-font: 12px/1.3 -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif;
  --cps-gap: 8px;
}
.photo-group .cps-toggle { box-shadow: inset 0 0 0 1px rgba(255,255,255,0.5), 0 2px 6px rgba(20,30,40,0.10); }
.photo-group .cps-toggle:active { transform: translateY(-50%) scale(0.94); }
html.dark .photo-group .cps {
  --cps-shadow: 0 2px 10px rgba(0,0,0,0.35);
  --cps-button-bg: rgba(60,70,78,0.85);
  --cps-button-color: rgba(228,234,238,0.85);
}
html.dark .photo-group .cps-toggle { box-shadow: inset 0 0 0 1px rgba(255,255,255,0.12), 0 2px 6px rgba(0,0,0,0.25); }
@media (prefers-reduced-motion: reduce) {
  .photo-group .cps-toggle:active { transform: translateY(-50%); opacity: 0.7; }
}`;
html = html.slice(0, cssStart) + NEW_CSS + html.slice(cssEnd);

/* ── 3b. 截图舞台里要藏的是新的按钮类 ── */
swap(
  '#shotStage .photo-group-toggle-btn { display: none !important; }',
  '#shotStage .cps-toggle { display: none !important; }',
  'shotStage 隐藏按钮');

/* ── 4. JS：删掉旧实现，换成适配层 ── */
const jsStart = html.indexOf('/* ============================================================\n照片卡片栈（多图消息）');
const jsEndAnchor = 'function sanitizeToolNoise(str) {';
const jsEnd = html.indexOf(jsEndAnchor, jsStart);
if (jsStart < 0 || jsEnd < 0) throw new Error('JS 段（照片卡片栈 … sanitizeToolNoise）找不到，index.html 结构变了');
const OLD_JS = html.slice(jsStart, jsEnd);
for (const must of ['photoDeckStates', 'buildCollapsedStack', 'buildExpandedList', 'function buildPhotoGroup']) {
  if (!OLD_JS.includes(must)) throw new Error(`JS 段里没找到 ${must}，怕删错，中止`);
}
const NEW_JS = fs.readFileSync(path.join(HERE, 'home_adapter.js'), 'utf8').replace(/\s*$/, '\n\n');
html = html.slice(0, jsStart) + NEW_JS + html.slice(jsEnd);

/* ── 5. 挂载点：把 ctx 一起传下去（原先是 (msg, 'user'|'ai', ctx)）── */
swap(
  "      col.appendChild(buildPhotoGroup(msg, msg.role === 'user' ? 'user' : 'ai', ctx));",
  "      col.appendChild(buildPhotoGroup(msg, msg.role === 'user' ? 'user' : 'ai', ctx));   // ctx 一起传：截图导出时 ctx === null，要摊开拍",
  '多图挂载点');

/* ── 6. 删消息时顺手清状态 ── */
swap('  photoDeckStates.delete(msg.id);', '  photoStackStates.delete(msg.id);', 'deleteMessage 状态清理');
swap(
  "  const ids = Array.from(selectedIds);\n  messages = messages.filter(m => !selectedIds.has(m.id));",
  "  const ids = Array.from(selectedIds);\n  messages = messages.filter(m => !selectedIds.has(m.id));\n  ids.forEach(id => photoStackStates.delete(id));   // 照片叠的展开/翻页状态跟着一起清，别留在 Map 里",
  'deleteSelected 状态清理');

/* 收尾自检：旧符号必须彻底消失，新符号必须在 */
const leftovers = ['photoDeckStates', 'buildCollapsedStack', 'buildExpandedList', 'photo-stack-card', 'photo-list-item', 'photo-group-toggle-btn', 'photo-group-content']
  .filter(s => html.includes(s));
if (leftovers.length) throw new Error('旧实现还有残留：' + leftovers.join(', '));
for (const need of ['createPhotoStack(', 'photoStackStates', 'vendor/chat-photo-stack.js', 'vendor/chat-photo-stack.css', '--cps-radius']) {
  if (!html.includes(need)) throw new Error('打完补丁反而缺了：' + need);
}
if (html.includes('export function createPhotoStack')) throw new Error('vendor 里的库没转成经典脚本');

fs.writeFileSync(outFile, html);
console.log('补丁完成 →', outFile, `${(html.length / 1024).toFixed(1)} KB`);
