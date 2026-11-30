// 开源朗读的合成进程（由 tts-local.mjs 启动）：Kokoro 模型加载后约占 800 MB 内存，
// 放在单独进程里，闲置一段时间就退出，把内存还给系统；万一原生模块崩溃也不会带倒阅读器服务。
const os = require('node:os');
const path = require('node:path');

const dir = process.argv[2];
// 两套引擎共用同一个模型文件，按需加载：
//   multi：英文 + 中文（词典 + 中文数字规则）
//   fr：法语（交给 espeak-ng 按法语注音；中文规则会把数字读成中文，所以这里不加）
const engines = {};

function load(kind) {
  if (!engines[kind]) {
    const sherpa = require('sherpa-onnx-node');
    const f = (name) => path.join(dir, name);
    const kokoro = {
      model: f('model.onnx'),
      voices: f('voices.bin'),
      tokens: f('tokens.txt'),
      // 词典里没有的词（复数、专有名词等）交给 espeak-ng 注音，不会被跳过
      dataDir: f('espeak-ng-data'),
    };
    const config = {
      model: { kokoro, numThreads: Math.max(1, Math.min(4, os.cpus().length - 1)), provider: 'cpu', debug: 0 },
      maxNumSentences: 1,
    };
    if (kind === 'fr') kokoro.lang = 'fr';
    else {
      kokoro.lexicon = `${f('lexicon-us-en.txt')},${f('lexicon-zh.txt')}`;
      // 中文里的日期、电话、数字按读法念（英文句子里的数字已在 tts-local.mjs 里先写成英文单词）
      config.ruleFsts = `${f('date-zh.fst')},${f('phone-zh.fst')},${f('number-zh.fst')}`;
    }
    engines[kind] = sherpa.OfflineTts.createAsync(config);
    engines[kind].catch(() => { delete engines[kind]; });
  }
  return engines[kind];
}

// Float32 → 16 位单声道 WAV
function toWav(samples, rate) {
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    pcm[i] = Math.round(s < 0 ? s * 0x8000 : s * 0x7fff);
  }
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + pcm.byteLength, 4);
  head.write('WAVE', 8);
  head.write('fmt ', 12);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(pcm.byteLength, 40);
  return Buffer.concat([head, Buffer.from(pcm.buffer)]);
}

process.on('message', async ({ id, text, sid, speed, engine = 'multi' }) => {
  try {
    const tts = await load(engine === 'fr' ? 'fr' : 'multi');
    const audio = await tts.generateAsync({ text, sid, speed });
    process.send({ id, wav: toWav(audio.samples, audio.sampleRate) });
  } catch (e) {
    process.send({ id, error: String(e?.message || e) });
  }
});

process.on('disconnect', () => process.exit(0));
