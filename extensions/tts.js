// 朗读：自动播放时朗读当前句 / 当前行，读完再前进（接管停留时间）。按 R 朗读当前句。
// 语言自动识别、声音和语速在 设置 → 朗读 里调。
import { t as __ } from '/js/i18n.js';
export default {
  id: 'tts',
  name: __('朗读'),
  description: __('工具栏的喇叭开关打开后，自动播放会按原文语言朗读每一句并在读完后前进；按 R 朗读当前句。声音与语速在 设置 → 朗读 里选。'),
  activate(api) {
    if (!('speechSynthesis' in window)) return;
    const { speak, stop, prefetch } = api.speech;
    let on = api.storage.get('on', false);
    const btn = api.addToolbarButton({
      title: __('朗读模式（自动播放时朗读）'),
      icon: 'speaker',
      onClick: () => {
        on = !on;
        api.storage.set('on', on);
        btn.setActive(on);
        if (!on) stop();
        api.ui.toast(on ? __('朗读模式已开启，按空格开始自动播放') : __('朗读模式已关闭'));
      },
    });
    btn.setActive(on);

    api.on('autoplay:line', ({ line }) => {
      if (!on || !line.text) return undefined;
      const done = speak(line.text);
      // 开源声音要先合成：读这一句的同时把下一句准备好，句子之间不卡顿
      if (prefetch && api.peekNextLine) api.peekNextLine().then((next) => next?.text && prefetch(next.text)).catch(() => {});
      return done;
    });
    api.on('autoplay', (playing) => { if (!playing) stop(); });
    api.addCommand({
      key: 'r',
      description: __('朗读当前句'),
      run: () => {
        const cur = api.getCurrentLine();
        if (cur?.line?.text) speak(cur.line.text);
      },
    });
  },
};
