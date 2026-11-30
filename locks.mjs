// 同一个文件的“读→改→写”一个接一个做，避免同时打开 / 改状态时互相覆盖（最近阅读、阅读状态、阅读进度、分类）
const chains = new Map();
export function serial(key, fn) {
  const prev = chains.get(key) || Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.catch(() => {});
  chains.set(key, tail);
  tail.then(() => { if (chains.get(key) === tail) chains.delete(key); });
  return run;
}
// 每次写入用不同的临时文件名（同名临时文件在并发时会互相覆盖、改名失败）
let n = 0;
export const tmpName = (file) => `${file}.${process.pid}.${Date.now().toString(36)}${(n++).toString(36)}.tmp`;
