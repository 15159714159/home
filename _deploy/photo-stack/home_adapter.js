/* ============================================================
照片叠（多图消息）—— 2026-12-02 整段换成 chat-photo-stack
（TheSAAADSalmon/chat-photo-stack，MIT；见 vendor/chat-photo-stack.LICENSE）

旧的那套（.photo-stack 三张牌 + 自己写的手势 + .photo-list 展开列 + 展开/收起按钮）
已经整段删掉，这里只剩一层薄适配：
 - 取图仍走 imgSrcOf / imgFallbackOf：离线先给本地缩略图，远程也取不到才判裂图
 - 「展开没有、翻到第几张」记在 photoStackStates 里。整窗重建（renderAllMessages 的
   innerHTML=''）和尾部增量重画（repaintTail 里 refreshRow 整行 replaceWith）都会把这一行
   重造，状态不能跟着 DOM 一起消失，重建时按记录还原。
 - 截图导出（ctx === null）没有交互语义：直接摊开，别把一摞叠着的图拍进 PNG。
 - 外层 .photo-group 只管贴边（自己发的靠右、别人发的靠左）和行间距；库自己的根节点
   再套一层，免得 .photo-group 的 display/align-items 跟 .cps / .cps-open 打架。
============================================================ */
const photoStackStates = new Map();   // msg.id -> { open, current }
function getPhotoStackState(msg) {
  let s = photoStackStates.get(msg.id);
  if (!s) { s = { open: false, current: 0 }; photoStackStates.set(msg.id, s); }
  return s;
}
function buildPhotoGroup(msg, role, ctx) {
  const group = document.createElement('div');
  group.className = 'photo-group role-' + role;
  const host = document.createElement('div');   // 库的根节点：.cps / .cps-open 挂在这一层
  group.appendChild(host);
  const state = getPhotoStackState(msg);
  const fixedOpen = ctx == null;
  const stack = createPhotoStack(host, {
    images: msg.images.map((src, i) => ({ src: imgSrcOf(msg, i), fallback: imgFallbackOf(msg, i), alt: '' })),
    side: role === 'user' ? 'right' : 'left',
    minCount: 3,          // 不到三张不叠，由库自己排成一列
    start: state.current,
    openAtStart: fixedOpen || state.open,
    expandLabel: n => '展开 ' + n,
    collapseLabel: '收起',
    onToggle: open => { if (!fixedOpen) state.open = open; },
  });
  if (fixedOpen) return group;
  // 翻页（左右拨）库不回调，所以在手势落地后统一读一次状态；点按钮那次也顺路记上。
  // 必须是冒泡阶段（库自己的监听挂在 .cps 上，冒泡到 .photo-group 时它已经改完 current），
  // 也不能捕获阶段——那样读到的还是拨之前的那一张。
  const saveState = () => {
    try { const s = stack.state(); state.open = s.open; state.current = s.current; } catch (e) {}
  };
  ['pointerup', 'touchend', 'touchcancel', 'click'].forEach(type =>
    group.addEventListener(type, saveState, { passive: true }));
  return group;
}
