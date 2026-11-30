// 语音备忘：录一段话存进笔记（音频文件 + 能转写时顺便转成文字）。电脑和手机都用这一个。
// 录音需要安全连接（电脑上的 localhost、手机上的 HTTPS）；没有时退回“选择一个录音文件”。
import { h, api, toast } from './util.js';

import { t as __ } from '/js/i18n.js';
const LANGS = [['zh-CN', __('中文')], ['en-US', 'English'], ['fr-FR', 'Français']];
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const pickType = () => ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'].find((t) => window.MediaRecorder?.isTypeSupported?.(t)) || '';

// 返回 Markdown（取消返回 null）
export function recordVoiceMemo() {
  return new Promise((resolve) => {
    const canRecord = Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    let lang = 'zh-CN';
    try { lang = localStorage.getItem('fr.voiceLang') || lang; } catch {}
    const time = h('div.vm-time', {}, '0:00');
    const live = h('div.vm-live', {}, SR ? __('（录音时会尽量同步转成文字）') : '');
    const langSel = h('select.vm-lang', { title: __('转写的语言'), onchange: () => { lang = langSel.value; try { localStorage.setItem('fr.voiceLang', lang); } catch {} } }, ...LANGS.map(([v, l]) => h('option', { value: v, selected: v === lang }, l)));
    const btn = h('button.vm-btn', {}, '●');
    const hint = h('div.vm-hint', {}, canRecord ? __('点红色按钮开始录音，再点一下结束') : __('这个连接下不能直接录音（需要 HTTPS），可以选一个手机里已有的录音文件'));
    const file = h('input', { type: 'file', accept: 'audio/*', style: { display: 'none' } });
    const cancel = h('button.vm-cancel', {}, __('取消'));
    const box = h('div.vm-box', {}, h('div.vm-title', {}, __('🎙 语音备忘')), time, canRecord ? btn : h('button.vm-pick', { onclick: () => file.click() }, __('选择录音文件')), hint, SR && canRecord ? h('div.vm-row', {}, __('转写语言 '), langSel) : null, live, cancel, file);
    const wrap = h('div.vm-wrap', {}, box);
    document.body.append(wrap);
    let rec = null, stream = null, sr = null, chunks = [], t0 = 0, timer = 0, finalText = '', interim = '', done = false;
    const close = (v) => { if (done) return; done = true; clearInterval(timer); try { sr?.stop(); } catch {} stream?.getTracks().forEach((t) => t.stop()); wrap.remove(); resolve(v); };
    cancel.onclick = () => { if (rec?.state === 'recording') { rec.onstop = null; rec.stop(); } close(null); };
    const upload = async (blob, seconds) => {
      hint.textContent = __('正在保存…');
      const type = (blob.type || 'audio/mp4').split(';')[0];
      const r = await api('/api/notes-assets', { method: 'POST', body: blob, headers: { 'content-type': type } });
      const when = new Date().toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      const text = (finalText || interim).trim();
      close(__`\n🎙 **语音备忘**（${seconds ? `${fmt(seconds)} · ` : ''}${when}）\n\n<audio controls preload="metadata" src="${r.url}"></audio>\n${text ? __`\n> 转写：${text}\n` : ''}\n`);
    };
    file.onchange = () => { const f = file.files[0]; if (f) upload(f, 0).catch((e) => { toast(e.message, { error: true }); hint.textContent = e.message; }); };
    btn.onclick = async () => {
      if (rec?.state === 'recording') { rec.stop(); return; }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (e) { hint.textContent = __`没能使用麦克风：${e.message}（请在浏览器设置里允许麦克风）`; return; }
      const type = pickType();
      rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
      chunks = [];
      rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      rec.onstop = () => {
        const secs = (Date.now() - t0) / 1000;
        btn.classList.remove('on');
        stream.getTracks().forEach((t) => t.stop());
        try { sr?.stop(); } catch {}
        setTimeout(() => upload(new Blob(chunks, { type: rec.mimeType || type || 'audio/mp4' }), secs).catch((e) => { toast(e.message, { error: true }); hint.textContent = e.message; }), 400);
      };
      rec.start(1000);
      t0 = Date.now();
      btn.classList.add('on');
      btn.textContent = '■';
      hint.textContent = __('正在录音… 再点一下结束');
      timer = setInterval(() => { time.textContent = fmt((Date.now() - t0) / 1000); }, 250);
      if (SR) {
        try {
          sr = new SR();
          sr.lang = lang; sr.continuous = true; sr.interimResults = true;
          sr.onresult = (e) => {
            interim = '';
            for (let i = e.resultIndex; i < e.results.length; i++) {
              if (e.results[i].isFinal) finalText += e.results[i][0].transcript + (lang.startsWith('zh') ? '' : ' ');
              else interim += e.results[i][0].transcript;
            }
            live.textContent = (finalText + interim) || '…';
          };
          sr.onerror = () => {};
          sr.onend = () => { if (rec?.state === 'recording') { try { sr.start(); } catch {} } }; // 有的浏览器说一段就停，接着听
          sr.start();
        } catch { sr = null; }
      }
    };
  });
}
