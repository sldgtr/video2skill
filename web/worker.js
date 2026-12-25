import { compile } from './src/browser.mjs';
self.onmessage = ({data}) => {
  try {
    const {markdown, recipe} = compile(data.text, data.format);
    self.postMessage({markdown, steps: recipe.steps});
  } catch {
    self.postMessage({error: 'No usable cues. Check VTT or SRT timestamps.'});
  }
};
