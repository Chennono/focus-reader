// 安装脚本调用：如果这台电脑上以前装过 Focus Reader（在别的文件夹），问一下要不要把旧的 data
// （设置、API 密钥、标注、笔记、阅读进度、AI 对话、手机配对）复制到这次安装的文件夹。旧文件夹不删。
// 用法：node tools/migrate-data.mjs <新的程序文件夹> [旧的程序文件夹…]
// 提示语言看环境变量 FR_UI_LANG（zh / 其他 = 英文），由安装脚本传进来。
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';

const zh = process.env.FR_UI_LANG === 'zh';
const t = (a, b) => (zh ? a : b);
const [newRootArg, ...candidates] = process.argv.slice(2);
if (!newRootArg) process.exit(0);
const newRoot = path.resolve(newRootArg);
const same = (a, b) => path.relative(a, b) === '' || (process.platform !== 'linux' && a.toLowerCase() === b.toLowerCase());

// 有真正的个人数据：阅读状态、配置、笔记、书库之一
const hasData = (dir) => ['state', 'config.json', 'notes', 'library.json', 'recent.json'].some((f) => fs.existsSync(path.join(dir, f)));

const oldRoot = candidates.map((c) => c && path.resolve(c.trim())).find((c) => c && !same(c, newRoot) && fs.existsSync(path.join(c, 'data')) && hasData(path.join(c, 'data')));
if (!oldRoot) process.exit(0);
const oldData = path.join(oldRoot, 'data'), newData = path.join(newRoot, 'data');
if (fs.existsSync(newData) && hasData(newData)) {
  console.log(t(`这个文件夹里已经有阅读数据，不从旧位置复制（旧数据还在：${oldData}）`, `This folder already has reading data, so nothing is copied from the old location (the old data is still in ${oldData})`));
  process.exit(0);
}

console.log('\n' + t(`找到以前安装的 Focus Reader：${oldRoot}`, `Found a previous Focus Reader installation: ${oldRoot}`));
console.log(t('里面有你的设置、API 密钥、标注、笔记、阅读进度和 AI 对话。', 'It holds your settings, API keys, annotations, notes, reading positions and AI chats.'));
let yes = true;
if (process.stdin.isTTY) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const a = (await rl.question(t('复制到这次安装的文件夹吗？[Y/n] ', 'Copy them into this installation? [Y/n] '))).trim().toLowerCase();
    yes = !a || a.startsWith('y') || a === '是' || a === '好';
  } catch { yes = false; } // Ctrl+D / Ctrl+C：当作不复制
  rl.close();
}
if (!yes) {
  console.log(t(`没有复制。旧数据还在 ${oldData}，以后可以手动把这个 data 文件夹复制过来。`, `Nothing copied. The old data is still in ${oldData}; you can copy that data folder over by hand later.`));
  process.exit(0);
}
fs.mkdirSync(newData, { recursive: true });
fs.cpSync(oldData, newData, {
  recursive: true, force: true, preserveTimestamps: true,
  // 日志和更新备份不需要带过来
  filter: (src) => !/[\\/](server\.log|update-backup-[^\\/]*)$/.test(src),
});
console.log(t(`已复制。旧文件夹没有删：确认新版本一切正常后，可以删掉 ${oldRoot}`, `Copied. The old folder was not deleted: once the new version works, you can delete ${oldRoot}`));
