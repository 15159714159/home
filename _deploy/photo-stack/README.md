# 照片叠（chat-photo-stack）换装说明

2026-12-02 把首页自己写的那套「照片叠」整段换成上游
[TheSAAADSalmon/chat-photo-stack](https://github.com/TheSAAADSalmon/chat-photo-stack)（MIT）。

上线只需要两个东西，都在 `index.html` 里：

```html
<link rel="stylesheet" href="vendor/chat-photo-stack.css">
<script src="vendor/chat-photo-stack.js"></script>
```

**部署时 `vendor/` 必须跟 `index.html` 一起传上去**（Caddy / nginx 的 `root` 要给到
站点根目录）。只传 `index.html` 的话，样式和脚本会 404，多图消息会变回一串没有样式的
裸 `<img>`。

## 目录

| 文件 | 说明 |
| --- | --- |
| `vendor/chat-photo-stack.js` | 上游 `src/chat-photo-stack.js`，只把 `export` 换成挂 `window.createPhotoStack`，另加 4 处 `[home]` 补丁（文件头有列） |
| `vendor/chat-photo-stack.css` | 上游 `src/chat-photo-stack.css`，原样 |
| `vendor/chat-photo-stack.LICENSE` | 上游 MIT 许可，名字那行要求保留 |

## 站内怎么接的

`index.html` 里只剩一层薄适配 `buildPhotoGroup(msg, role, ctx)`：

- 取图走 `imgSrcOf` / `imgFallbackOf`：离线先给本地缩略图，远程也取不到才判裂图
  （靠 `vendor` 里的 `[home] fallback` 补丁 + `/img/.img-load-error`）
- `side`：自己发的是 `right`（展开按钮在照片左边），别人发的是 `left`
- `minCount: 3`：不到三张不叠，库自己排成一列；单图仍走老的 `.photo-single`
- 展开/翻页状态存 `photoStackStates`（`msg.id -> {open, current}`）。
  `renderAllMessages()` 整窗重建、`repaintTail()` 里 `refreshRow()` 整行
  `replaceWith` 都会把这一行重造，靠 `openAtStart` + `start` 按记录还原
- `ctx === null`（多选长截图导出）时强制摊开：不把一摞叠着的图拍进 PNG
- `--cps-*` 变量在 `index.html` 那段 `<style>` 里接回站内主题色，暗色跟 `html.dark`

## 改样式 / 换上游版本

1. 上游更新：把新版 `src/chat-photo-stack.js` 覆盖成 `chat-photo-stack.upstream.js`、
   `src/chat-photo-stack.css` 覆盖成 `chat-photo-stack.upstream.css`，然后

   ```bash
   node _deploy/photo-stack/build_vendor.mjs     # 重新生成 ../../vendor/chat-photo-stack.*
   ```

   `build_vendor.mjs` 会逐个核对补丁锚点，上游改版导致锚点对不上会直接报错，不会默默生成一份错的。

2. 只想改站内样子：改 `index.html` 里那段 `.photo-group .cps { --cps-radius: … }`，
   不要去动 `vendor/`（那是上游的）。

3. 重新打补丁（比如 `index.html` 又被别的东西改过）：先备份，然后

   ```bash
   node _deploy/photo-stack/apply_patch.mjs ../home/index.html ../home/index.html.new
   ```

   `apply_patch.mjs` 只认唯一的锚点，结构变了会报错停下，不会猜。

## 回归

两个脚本都只依赖 Playwright（这台机器装在 npx 缓存里，脚本里按绝对路径找）：

```bash
node _deploy/photo-stack/verify_browser.mjs   # 30 项：叠着/展开/收起/拨/重建/暗色/坏图/截图导出
node _deploy/photo-stack/verify_widths.mjs    # 320/360/375/390/430/768 六个宽度不许越界
```

跑之前把当时的 `index.html` 复制成 `_deploy/photo-stack/staging/index.new.html`，
并把 `theme-system.js` / `supabase.js` / `ombre-backend.js` 拷进同目录（脚本会自己拷），
外网请求全部拦掉，所以**离线也能跑**。
