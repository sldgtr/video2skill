import { prepareBrief } from './src/brief.mjs';
import { compile } from './src/browser.mjs';
self.onmessage = ({data}) => {
  try {
    const {markdown, recipe} = compile(data.text, data.format);
    self.postMessage({markdown, steps: recipe.steps, brief: recipe.brief || prepareBrief(recipe, {focus:'focused'})});
  } catch {
    self.postMessage({error: 'No usable content. Check the text or caption timestamps.'});
  }
};
