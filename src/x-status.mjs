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
  if (!Array.isArray(blocks)) return '';
  // Media are not in reading order. Join block -> entity -> media by ID.
  // Do not expose signed video variants or fetch any of these attachments.
  const media = new Map(), byKey = new Map();
  for (const item of Array.isArray(article.media_entities) ? article.media_entities : []) {
    if (typeof item?.media_id === 'string') media.set(item.media_id, item.media_info);
  }
  for (const row of Array.isArray(entityMap) ? entityMap : []) {
    const items = row?.value?.data?.mediaItems;
    if (row?.value?.type === 'MEDIA' && Array.isArray(items)) byKey.set(String(row.key), items);
  }
  const lines = [];
  let embeds = 0, videos = 0, ordered = 0;
  for (const block of blocks) {
    if (block?.type !== 'ordered-list-item') ordered = 0;
    if (block?.type === 'atomic') {
      const refs = Array.isArray(block.entityRanges) ? block.entityRanges : [];
      // Bound expansion even if a malformed response repeats the same key.
      for (const ref of refs) {
        const key = String(ref?.key);
        const items = byKey.get(key);
        byKey.delete(key);
        for (const item of items || []) {
          const info = media.get(item?.mediaId);
          media.delete(item?.mediaId);
          const image = photoLink(info?.original_img_url);
          if (image) lines.push(image);
          else if (info?.__typename === 'ApiVideo') lines.push('[Embedded video ' + ++videos + ']');
        }
      }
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
  return lines.join('\n\n');
}

function photoLink(url) {
  // Retain only a plain media path. No embedded images or signed queries.
  if (typeof url !== 'string') return '';
  return /^https:\/\/pbs\.twimg\.com\/media\/[a-z0-9_-]+(?:\.(?:jpg|jpeg|png|webp|gif))?(?=[?#]|$)/i.exec(url)?.[0] || '';
}

export function formatXStatus(data, { id, canonicalUrl, user }) {
  const tweet = data?.tweet;
  if (data?.code !== 200 || data.error || data.errors || tweet?.id !== id) return null;
  const warnings = [];
  const longText = articleBody(tweet.article, warnings);
  const body = longText || clean(tweet.text);
  const media = tweet.media;
  const attachedVideo = Array.isArray(media?.videos) && media.videos.some(video =>
    video && typeof video === 'object' && (video.type === 'video' || clean(video.url) || video.duration > 0));
  const photos = Array.isArray(media?.photos) ? media.photos : [];
  const links = photos.map(p=>photoLink(p?.url)).filter(Boolean);
  if (!body && !links.length && !attachedVideo) return null;
  if (photos.length) warnings.push('X post images were not inspected. Review the original post for visual details.');
  if (attachedVideo) warnings.push('X post video was not inspected in article mode.');
  const author = clean(tweet.author?.screen_name) || user;
  const fallback = /^[a-z0-9_]{1,15}$/i.test(author) && author !== 'i' ? '@' + author + ' on X' : 'X post';
  const title = (longText && clean(tweet.article.title)) || fallback;
  const parts = ['# ' + title, 'Source: ' + canonicalUrl, body, ...links];
  const text = body || links.length ? parts.filter(Boolean).join('\n\n') : '';
  // The router keeps a complete long-form article even when it embeds video.
  return { hasVideo: attachedVideo && !longText, text, format: 'markdown', url: canonicalUrl, warnings };
}
