// Shared by the URL classifier and fetcher. Never copy query strings to a
// provider, to the video downloader or to a source reference.
export function isXHost(hostname) {
  return typeof hostname === 'string' && /^(?:(?:www|mobile)\.)?(?:x|twitter)\.com\.?$/i.test(hostname);
}

export function parseXStatusUrl(value) {
  if (typeof value !== 'string' || value.length > 8192 || /[\x00-\x20\x7f\\]/.test(value)) return null;
  // Match the original path too. URL otherwise silently normalizes dot
  // segments, encoded hostnames and empty credentials.
  const raw = /^https?:\/\/([a-z.]+)(?::\d+)?(\/[^?#]*)/i.exec(value);
  if (!raw || raw[1].endsWith('.') || !isXHost(raw[1])) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.port || url.pathname !== raw[2]) return null;
  for (const key of url.searchParams.keys()) {
    if (/token|password|passwd|api[_-]?key|auth|cookie|session|secret|signature|^(?:key|sig|jwt|bearer|pwd)$/i.test(key)) return null;
  }
  const match = /^\/(i\/web|[a-z0-9_]{1,15})\/status\/([1-9]\d{0,19})(?:\/(video|photo)\/([1-9]\d*))?\/?$/i.exec(url.pathname);
  if (!match) return null;
  const user = match[1].includes('/') ? 'i' : match[1];
  const id = match[2];
  const hasVideoPath = match[3]?.toLowerCase() === 'video';
  const canonicalUrl = 'https://x.com/' + user + '/status/' + id + (hasVideoPath ? '/video/' + match[4] : '');
  return { user, id, hasVideoPath, canonicalUrl };
}

const prefixes = new Map([
  ['header-one', '# '], ['header-two', '## '], ['header-three', '### '],
  ['unordered-list-item', '- '], ['blockquote', '> ']
]);

function clean(value) {
  return typeof value === 'string' && !value.includes('\0') ? value.trim() : '';
}

function articleBody(article, warnings) {
  const { blocks, entityMap } = article?.content || {};
  if (!Array.isArray(blocks)) return [];
  // Media are not in reading order. Join block -> entity -> media by ID.
  // Keep links distinct from ordinary text, even if the text is a CDN URL.
  const media = new Map(), byKey = new Map();
  for (const item of Array.isArray(article.media_entities) ? article.media_entities : []) {
    const info = item?.media_info;
    if (typeof item?.media_id === 'string' && item.media_id) {
      const video = info?.__typename === 'ApiVideo' || Array.isArray(info?.variants);
      media.set(item.media_id, video ? 'video' : photoLink(info?.original_img_url));
    }
  }
  for (const row of Array.isArray(entityMap) ? entityMap : []) {
    const items = row?.value?.data?.mediaItems;
    if (row?.value?.type === 'MEDIA' && Array.isArray(items)) byKey.set(String(row.key), items);
  }
  const lines = [];
  let embeds = 0, videos = 0, ordered = 0, invalid = 0, remaining = 4096;
  for (const block of blocks) {
    if (block?.type !== 'ordered-list-item') ordered = 0;
    if (block?.type === 'atomic') {
      const refs = Array.isArray(block.entityRanges) ? block.entityRanges : [];
      // Repeated references are meaningful. Bound the join independently
      // of the input byte limit to prevent quadratic expansion.
      for (const ref of refs) {
        const key = String(ref?.key);
        const items = byKey.get(key);
        if (!items?.length) invalid++;
        for (const item of items || []) {
          if (!remaining) break;
          remaining--;
          const entry = media.get(item?.mediaId);
          if (entry === 'video') lines.push('[Embedded video ' + ++videos + ']');
          else if (entry) lines.push(entry);
          else invalid++;
        }
      }
      if (!refs.length) invalid++;
      embeds++;
      continue;
    }
    const text = clean(block?.text);
    if (!text) continue;
    if (block.type === 'code-block') lines.push('~~~\n' + block.text + '\n~~~');
    else if (block.type === 'ordered-list-item') lines.push(++ordered + '. ' + text);
    else lines.push((prefixes.get(block.type) || '') + text);
  }
  if (embeds) warnings.push('X article embeds were not inspected (' + embeds + ' blocks). Check the original for media and missing context.');
  if (videos) warnings.push('X article embedded videos were not inspected (' + videos + ').');
  if (invalid) warnings.push('Skipped unsupported X article embeds (' + invalid + ').');
  if (!remaining) warnings.push('X article reached the 4096 media reference limit. Review the original for omissions.');
  return lines;
}

export function photoLink(url) {
  if (typeof url !== 'string' || url.length > 8192 || /[\x00-\x20\x7f\\]/.test(url)) return null;
  const match = /^https:\/\/pbs\.twimg\.com\/media\/([a-z0-9_-]{1,256})(?:\.(jpg|jpeg|png|webp|gif))?(?=[?#]|$)/i.exec(url);
  if (!match) return null;
  const format = (match[2] || new URL(url).searchParams.get('format') || 'jpg').toLowerCase();
  if (!/^(jpg|jpeg|png|webp|gif)$/.test(format)) return null;
  const text = match[0];
  return { text, url: match[2] ? text : text + '?format=' + format,
    id: match[1], format: format === 'jpeg' ? 'jpg' : format };
}

export function formatXStatus(data, { id, canonicalUrl, user }) {
  const tweet = data?.tweet;
  if (data?.code !== 200 || data.error || data.errors || tweet?.id !== id) return null;
  const warnings = [];
  const blocks = articleBody(tweet.article, warnings);
  const longText = blocks.length > 0;
  if (!longText && clean(tweet.text)) blocks.push(clean(tweet.text));
  const media = tweet.media;
  const attachedVideo = Array.isArray(media?.videos) && media.videos.some(video =>
    video && typeof video === 'object' && (video.type === 'video' || clean(video.url) || video.duration > 0));
  const photos = Array.isArray(media?.photos) ? media.photos : [];
  const links = photos.map(p=>photoLink(p?.url)).filter(Boolean);
  if (!blocks.length && !links.length && !attachedVideo) return null;
  if (photos.length) warnings.push('X post images were not inspected. Review the original post for visual details.');
  if (photos.length > links.length) warnings.push('Skipped unsupported X post images (' + (photos.length - links.length) + ').');
  if (attachedVideo) warnings.push('X post video was not inspected in article mode.');
  const author = clean(tweet.author?.screen_name) || user;
  const fallback = /^[a-z0-9_]{1,15}$/i.test(author) && author !== 'i' ? '@' + author + ' on X' : 'X post';
  const title = (longText && clean(tweet.article.title)) || fallback;
  const parts = [], attachments = [];
  let line = 1;
  for (const part of ['# ' + title, 'Source: ' + canonicalUrl, ...blocks, ...links]) {
    if (typeof part !== 'string') attachments.push({ url: part.url, line });
    const value = (typeof part === 'string' ? part : part.text).replace(/\r\n?/g, '\n');
    parts.push(value);
    line += 2 + (value.match(/\n/g)?.length || 0);
  }
  const text = blocks.length || links.length ? parts.join('\n\n') : '';
  // The router keeps a complete long-form article even when it embeds video.
  return { hasVideo: attachedVideo && !longText, text, format: 'markdown', url: canonicalUrl, warnings, attachments };
}
