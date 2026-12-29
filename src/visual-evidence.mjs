// Pure, reproducible comparisons. The values describe a small RGB preview,
// not the material, the artist's intent or the quality of a design.
export function metricsText(m) {
  const palette = m.palette.map(p=>p.hex + ' ' + p.percent + '%').join(', ');
  return 'Palette ' + palette + '. Mean lightness ' + m.lightness + '/100, tonal span ' + m.span +
    '/100, strongest detail ' + m.detailAt + ', brightest area ' + m.lightAt +
    ', fine texture ' + m.texture + ', edge coverage ' + m.edges + '%.';
}

export function validMetrics(m) {
  const percent = n=>Number.isFinite(n) && n >= 0 && n <= 100;
  const region = s=>typeof s === 'string' && /^(?:even|(?:top|middle|bottom) (?:left|center|right))$/.test(s);
  return !!m && Array.isArray(m.palette) && m.palette.length > 0 && m.palette.length <= 4 &&
    m.palette.every(p=>p && typeof p.hex === 'string' && /^#[0-9A-F]{6}$/.test(p.hex) && percent(p.percent)) &&
    [m.lightness,m.span,m.texture,m.edges].every(percent) && region(m.detailAt) && region(m.lightAt);
}

// An incomplete line can turn an amount or an identifier into a different
// one. Keep complete lines even when preparing a short inference prompt.
export function wholeLines(value, limit) {
  if (value.length <= limit) return value;
  const end = value.lastIndexOf('\n',limit);
  return end < 0 ? '' : value.slice(0,end).trimEnd();
}

export function visualSummary(frames, total) {
  const distinct = frames.filter(f=>!f.sameAs);
  const measured = distinct.filter(f=>f.metrics);
  const comparisons = [];
  if (measured.length > 1) {
    for (const [key, label, unit] of [['lightness','Mean lightness','/100'],['span','Tonal span','/100'],
      ['texture','Fine texture index',''],['edges','Edge coverage','%']]) {
      const sorted = [...measured].sort((a,b)=>a.metrics[key] - b.metrics[key]);
      const low = sorted[0], high = sorted.at(-1);
      if (low.metrics[key] === high.metrics[key]) continue;
      comparisons.push({
        text:label + ' ranges from ' + low.metrics[key] + unit + ' (' + low.id + ') to ' +
          high.metrics[key] + unit + ' (' + high.id + ').', refs:[low.id,high.id]
      });
    }
    for (const [key,label] of [['detailAt','Strongest detail'],['lightAt','Brightest region']]) {
      const groups = new Map();
      for (const frame of measured) {
        const area = frame.metrics[key];
        if (area === 'even') continue;
        if (!groups.has(area)) groups.set(area,[]);
        groups.get(area).push(frame.id);
      }
      const common = [...groups].sort((a,b)=>b[1].length-a[1].length)[0];
      if (common && common[1].length >= Math.max(2,measured.length / 2)) {
        comparisons.push({text:label + ' is at ' + common[0] + ' in ' + common[1].length +
          ' of ' + measured.length + ' distinct previews.',refs:common[1]});
      }
    }
  }
  // Compare readings across *different* pictures. Repetition in a loop
  // or a duplicated gallery entry must not count as independent evidence.
  const refs = new Map();
  for (const f of distinct) {
    const text = f.ocr?.text?.normalize('NFKC') || '';
    const tokens = [...(text.match(/#[\dA-FØO]{6}(?![a-z\d])/giu) || []), ...numberTokens(text)];
    for (const token of new Set(tokens)) {
      if (!/^#|[$€£¥%]|px$/i.test(token)) continue;
      const key = token.startsWith('#') ? token.toUpperCase() : token;
      if (!refs.has(key)) refs.set(key,new Set());
      refs.get(key).add(f.id);
    }
  }
  const repeated = [...refs].filter(([,ids])=>ids.size >= 2).sort((a,b)=>b[1].size-a[1].size);
  for (const [token,ids] of repeated.slice(0,6)) {
    const candidate = token.startsWith('#') && /[ØO]/.test(token) ?
      ' Check possible zero characters against ' + token.replace(/[ØO]/g,'0') + '.' : '';
    comparisons.push({text:'Repeated OCR reading ' + token + '.' + candidate,refs:[...ids]});
  }
  return {kind:frames.some(f=>f.sourceRef) ? 'gallery' : 'video', total, analyzed:frames.filter(f=>f.preview).length,
    unique:distinct.length, measured:measured.length, ocrRead:frames.filter(f=>f.ocr?.text).length,comparisons};
}

// Never combine amounts from separate lines. Retain the scale suffix and
// signs in front of either the currency or the numerical part.
function numberTokens(text) {
  const normalized = text.normalize('NFKC').replace(/−/g,'-')
    .replace(/(?<=\d)[ \t]*[x×][ \t]*(?=\d)/gi,' ')
    .replace(/([$€£¥])[ \t]+(?=[+-]?[ \t]*[\d.])/g,'$1')
    .replace(/([+-])[ \t]+(?=(?:[a-z]{0,3}[$€£¥])?[\d.])/gi,'$1')
    .replace(/(?<=\d)[ \t]+(?=%|px\b|[kmgtb]n?\b)/gi,'');
  return normalized.match(/(?<![a-z\d_.])(?:[+-]?[a-z]{0,3}[$€£¥])?[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(?:[kmgtb]n?\b|%|px\b)?(?![\d_]|[.,]\d)/giu) || [];
}

// OCR can corroborate digits, but it cannot bind them to a specific control.
export function numbers(text) {
  return numberTokens(text).map(n=>n.replace(/[a-z]{0,3}[$€£¥]|,|px$/gi,'')
    .replace(/^([+-]?)\./,(_,sign)=>sign+'0.').toUpperCase());
}

export function ocrDisagrees(frame) {
  if (!frame.ocr?.text || !frame.observation || frame.observation === frame.preview) return false;
  const tokens = new Set(numbers(frame.ocr.text));
  return numbers(frame.observation).some(n=>!tokens.has(n));
}
