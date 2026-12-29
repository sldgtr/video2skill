// Shared with Studio. Plan from source IDs and timestamps only, never from
// model output (in particular, observations must not move segment boundaries).
const MAX_SEGMENTS = 256;
const MAX_ITEMS = 60;
// Keep each frame in its own request. Small vision models can attribute a
// label to the next screenshot when multiple pages share an image prompt.
export const FRAME_BATCH = 1;
export const frameReviewWarning = 'Frame review required. Without captions or speech evidence, check the original frames at the cited timestamps. Screen differences cannot establish quality, edit order, causes, actions, intent or success.';

export function checkInterval(seconds) {
  if (!Number.isInteger(seconds) || seconds < 15 || seconds > 3600)
    throw new Error('segmentSeconds must be an integer from 15 to 3600.');
}

const timestamp = item => item.time ?? item.timestampSec ?? 0;
const heading = b => b.kind === 'heading' || /^(?:chapter\s+\d+|第[一二三四五六七八九十百\d]+[章节])/i.test(b.text || '');
const context = b => b.reviewNote || ['requirement','note','warning'].includes(b.kind) ||
  // Risk detection may promote a warning to a command. Classify the
  // language and unfinished shell syntax independently of the assigned role.
  /\b(?:warning|danger|caution|important|never|do not|don't|must not|avoid|stop if|irreversible|back up|backup|rollback|risk)\b|⚠|警告|注意|危险|风险|切勿|不要|禁止|不得|请勿|务必|不可逆|备份|回滚/i.test(b.text) ||
  /(?:\s\\|&&|\|\|?|\s\x60)\s*$/.test(b.text) ||
  /\b(?:if|unless|when|only on|only for|before|provided that)\b|如果|若|仅当|只在|仅限|之前|前提/i.test(b.text);

// Keep quiet chapters eligible for selection even when another chapter
// contains more highly ranked actions. Never allocate windows for empty time.
export function windows(recipe, entries, seconds) {
  checkInterval(seconds);
  const chapters = (recipe.chapters || []).map(c => c.startSec).sort((a,b) => a-b);
  const groups = [];
  let cursor = 0, start, group;
  for (const item of entries) {
    const time = timestamp(item);
    if (!Number.isFinite(time) || time < 0) throw new Error('Invalid segment timestamp.');
    const chapter = chapters[cursor] <= time;
    while (chapters[cursor] <= time) cursor++;
    if (!group || chapter || heading(item) || time >= start + seconds) {
      groups.push(group = []);
      start = time;
    }
    group.push(item);
  }
  return groups;
}

export function planSegments(recipe) {
  const seconds = recipe.brief?.segmentSeconds;
  if (seconds === undefined) return undefined;
  const { evidence, budget } = recipe.brief;
  if ((recipe.visualEvidence?.length || 0) > 36) throw new Error('Select at most 36 frames.');
  const visuals = recipe.visualEvidence || [];
  const entries = [...evidence, ...visuals];
  if (visuals.some(f=>f.sourceRef)) {
    // An article has line numbers rather than a playback clock. Place a
    // picture next to its original URL, including repeated occurrences.
    entries.sort((a,b)=>(a.line || 0)-(b.line || 0));
  } else entries.sort((a,b) => timestamp(a)-timestamp(b));
  const result = [];
  let title, previous;
  for (const group of windows(recipe, entries, seconds)) {
    let part, used, frames;
    for (const item of group) {
      const size = item.text?.length || 0;
      if (!part || used + size > budget || part.refs.length >= MAX_ITEMS || (!item.text && frames >= 6)) {
        if (result.length >= MAX_SEGMENTS)
          throw new Error('More than 256 segments. Increase segmentSeconds or budget, or use a shorter source.');
        if (heading(item)) title = item.text.slice(0,120);
        const number = result.length + 1;
        part = { id: 'C' + number, title: title || 'Segment ' + number,
          startSec: timestamp(item), endSec: timestamp(item), refs: [] };
        result.push(part);
        // Context is copied by reference. It is debited against this request
        // too. Do not silently drop conditions to fit the next action.
        frames = 0;
        used = 0;
        if (previous && (context(previous) || item.sourceRef === previous.id)) {
          part.refs.push(previous.id);
          used = previous.text.length;
        }
        if (used + size > budget)
          throw new Error('A passage and its required context exceed the segment budget. Increase the budget or split the source.');
      }
      if (!item.text) frames++;
      used += size;
      part.endSec = timestamp(item);
      part.refs.push(item.id);
      if (item.text && !heading(item)) previous = item;
    }
  }
  return result;
}

export function requestCount(recipe) {
  const frames = recipe.visualEvidence?.length || 0;
  if (recipe.segments) return recipe.segments.length + Math.ceil((recipe.visualEvidence || []).filter(f=>!f.sameAs).length / FRAME_BATCH);
  return recipe.brief?.evidence?.length || frames ? (frames ? 2 : 1) : 0;
}

// Missing explicit actions must be visible even when another chapter
// produced a perfectly valid checklist. Ignore pure introductions.
export function coverageWarnings(recipe, workflow) {
  if (!recipe.segments) return [];
  const linked = new Set(workflow.steps.flatMap(row => row.refs));
  const actions = new Set(recipe.brief.evidence.filter(b => ['step','command'].includes(b.kind)).map(b => b.id));
  const reported = new Set();
  const warnings = [];
  for (const frame of recipe.visualEvidence || []) {
    if (frame.sourceRef || (frame.preview && frame.preview === frame.observation)) continue;
    const values = new Map();
    for (const line of (frame.observation || '').split('\n')) {
      const field = /^([^:：]{1,45})[:：]\s*([-+]?\d+(?:[.,]\d+)?%?)$/.exec(line);
      if (!field) continue;
      const labels = values.get(field[2]) || new Set();
      labels.add(field[1].trim().toLowerCase());
      values.set(field[2], labels);
    }
    if ([...values.values()].some(labels=>labels.size >= 3))
      warnings.push('Repeated numeric reading in ' + frame.id + '. Multiple fields share a value. Check the original before using it.');
  }
  for (const change of screenChanges(recipe.visualEvidence)) {
    if (/\d/.test(change.from + change.to))
      warnings.push('Compare numeric readings in ' + change.refs.join(' and ') + '. A setting may have changed or been misread.');
  }
  for (const segment of recipe.segments) {
    const missed = segment.refs.filter(id => actions.has(id) && !linked.has(id) && !reported.has(id));
    if (!missed.length) continue;
    missed.forEach(id => reported.add(id));
    warnings.push('Review ' + segment.id + '. Uncited source actions: ' + missed.join(', ') + '.');
  }
  return warnings;
}


// Two different readings can be a deliberate edit, a cursor over a digit,
// or an OCR error. Keep both observations. Never pick a winner here.
export function screenChanges(frames = []) {
  const last = new Map(), changes = [];
  for (const frame of frames) {
    if (frame.sourceRef || (frame.preview && frame.preview === frame.observation)) continue;
    const fields = new Map();
    for (const line of (frame.observation || '').split('\n')) {
      const match = /^([^:：\n]{1,45})[:：]\s*(.{1,65})$/.exec(line);
      if (!match || /\[REDACTED\]/.test(line)) continue;
      const label = match[1].trim(), value = match[2].trim();
      const key = label.toLowerCase();
      if (!key || !value || key === 'buttons') continue;
      // Ambiguous duplicate labels in one frame cannot be aligned.
      fields.set(key,fields.has(key) ? null : {label,value,id:frame.id});
    }
    for (const [key,row] of fields) {
      const prior = last.get(key);
      if (row && prior && prior.value !== row.value)
        changes.push({label:row.label,from:prior.value,to:row.value,refs:[prior.id,row.id]});
      last.set(key,row);
    }
  }
  return changes;
}
