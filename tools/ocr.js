// 文字识别（OCR）：调用 macOS 自带的 Vision 框架，离线、免费，支持英文、法语、中文等。
// 用法：osascript -l JavaScript tools/ocr.js <图片路径> [语言,语言…]
// 输出 JSON：{ width, height, lines: [{ text, conf, box: [x, y, w, h], words: [{ text, box }] }] }
// box 是相对图片的比例坐标（0–1），原点在左上角。
ObjC.import('Foundation');
ObjC.import('Vision');

function rectOf(bb) {
  // Vision 的坐标原点在左下角，这里换成左上角
  return [bb.origin.x, 1 - bb.origin.y - bb.size.height, bb.size.width, bb.size.height];
}

function run(argv) {
  const path = argv[0];
  const langs = (argv[1] || 'en-US,fr-FR,zh-Hans').split(',').filter(Boolean);
  const url = $.NSURL.fileURLWithPath(path);
  const handler = $.VNImageRequestHandler.alloc.initWithURLOptions(url, $.NSDictionary.dictionary);
  const req = $.VNRecognizeTextRequest.alloc.init;
  req.recognitionLevel = 0; // VNRequestTextRecognitionLevelAccurate
  req.usesLanguageCorrection = true;
  req.recognitionLanguages = $(langs);
  if (req.respondsToSelector('setAutomaticallyDetectsLanguage:')) req.automaticallyDetectsLanguage = true;
  const err = $();
  if (!handler.performRequestsError($([req]), err)) {
    throw new Error(`Vision 识别失败：${err.localizedDescription ? err.localizedDescription.js : '未知错误'}`);
  }
  const results = req.results;
  const lines = [];
  const n = results.count;
  for (let i = 0; i < n; i++) {
    const obs = results.objectAtIndex(i);
    const cand = obs.topCandidates(1).objectAtIndex(0);
    const text = cand.string.js;
    if (!text.trim()) continue;
    const line = { text, conf: Math.round(cand.confidence * 1000) / 1000, box: rectOf(obs.boundingBox), words: [] };
    // 每个词的位置：用来把一行里隔得很远的几段（比如误连到一起的两栏）拆开，并让选区更准
    const re = /\S+/g;
    let m;
    while ((m = re.exec(text))) {
      const r = cand.boundingBoxForRangeError($.NSMakeRange(m.index, m[0].length), $());
      if (!r || r.isNil()) continue;
      line.words.push({ text: m[0], box: rectOf(r.boundingBox) });
    }
    lines.push(line);
  }
  return JSON.stringify({ lines });
}
