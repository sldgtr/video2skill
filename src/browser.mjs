import { compileArticle, prepareBrief } from './brief.mjs';
import { parseVtt, parseSrt } from './captions.mjs';
import { buildRecipe, renderSkill } from './recipe.mjs';

export function compile(text, format) {
  if (format === 'article') {
    const recipe = compileArticle(text);
    recipe.brief = prepareBrief(recipe, {focus:'focused'});
    recipe.warnings.push(...recipe.brief.warnings);
    return {markdown:renderSkill(recipe), recipe};
  }
  if (format !== 'vtt' && format !== 'srt') throw new Error('Expected vtt or srt format.');
  if (typeof text !== 'string' || !text.trim()) throw new Error('Expected non-empty captions.');
  const subtitles = format === 'vtt' ? parseVtt(text) : parseSrt(text);
  if (!subtitles.length) throw new Error('No timed captions found.');
  const recipe = buildRecipe({
    source: { platform: 'transcript' },
    key: format,
    info: { title: 'Tutorial notes' },
    subtitles
  });
  return { markdown: renderSkill(recipe), recipe };
}
