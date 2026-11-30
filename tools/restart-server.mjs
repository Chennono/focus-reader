// 更新后重启服务（没有 LaunchAgent / systemd 管着的时候用）：等旧服务把端口空出来，再在后台启动新版本。
// 用法：node tools/restart-server.mjs [端口]（由 update-local.mjs 调用）
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.argv[2] || process.env.PORT || 8765);
const inUse = () => new Promise((resolve) => {
  const s = net.connect(port, '127.0.0.1');
  s.once('connect', () => { s.destroy(); resolve(true); });
  s.once('error', () => resolve(false));
});

for (let i = 0; i < 60 && await inUse(); i++) await new Promise((r) => setTimeout(r, 250));
const dataDir = process.env.FOCUS_READER_DATA ? path.resolve(process.env.FOCUS_READER_DATA) : path.join(root, 'data');
fs.mkdirSync(dataDir, { recursive: true });
const log = fs.openSync(path.join(dataDir, 'server.log'), 'a');
spawn(process.execPath, [path.join(root, 'server.mjs')], { cwd: root, detached: true, stdio: ['ignore', log, log], windowsHide: true, env: process.env }).unref();
