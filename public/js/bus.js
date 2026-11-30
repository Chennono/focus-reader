// 极简事件总线。emit 返回各监听器的返回值，自动播放用它收集“等待朗读完成”之类的 Promise。
const handlers = new Map();

export const bus = {
  on(evt, fn) {
    if (!handlers.has(evt)) handlers.set(evt, new Set());
    handlers.get(evt).add(fn);
    return () => bus.off(evt, fn);
  },
  off(evt, fn) {
    handlers.get(evt)?.delete(fn);
  },
  emit(evt, ...args) {
    const out = [];
    for (const fn of handlers.get(evt) || []) {
      try { out.push(fn(...args)); } catch (e) { console.error(`[bus] ${evt}`, e); }
    }
    return out;
  },
};
