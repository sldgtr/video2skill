import test from 'node:test';
import assert from 'node:assert/strict';
import { compileRecipe, compileTranscript, renderSkill } from '../src/compiler.mjs';
import { createLearningTools } from '../src/learn-tools.mjs';
import { applyReview, prepareReview, reason } from '../src/workflow.mjs';
import { coverageWarnings, frameReviewWarning } from '../src/segments.mjs';
import { verifyRecipe } from '../src/verify.mjs';

const frames = [2.5, 21].map(timestampSec=>({timestampSec,mime:'image/jpeg',data:'ZmFrZQ=='}));
test('repeated numeric readings across unrelated labels call for a frame check',()=>{
  const source = prepareReview(compileTranscript('WEBVTT\n\n'),{segmentSeconds:15},frames);
  source.visualEvidence[0].observation = 'Size: 45\nWidth: 45\nLimit: 45';
  source.visualEvidence[1].observation = 'Width: 45\nWidth: 45\nWidth: 45';
  const warnings = coverageWarnings(source,{steps:[]});
  assert.match(warnings.join(' '),/Repeated numeric reading in F1/);
  assert.doesNotMatch(warnings.join(' '),/Repeated numeric reading in F2/);
});
const guess = ref => JSON.stringify({
  goal:'Make the second layout better',
  requirements:[{text:'Start with the bad design',refs:[ref]}],
  steps:[{text:'先删除标题，第二版更好看',refs:[ref]}],
  checks:[{text:'The redesign succeeded',refs:[ref]}],
  gaps:[{text:'Repeat the successful edit',refs:[ref]}]
});

test('silent screenshots keep both timestamped readings without promoting an interpretation', async()=>{
  const prepared = prepareReview(compileTranscript('WEBVTT\n\n'),{segmentSeconds:15},frames);
  assert.ok(prepared.warnings.includes(frameReviewWarning));
  const recipe = await reason(prepared,frames,{provider:'llama',readControls:true,goal:'Make the second layout better'},async request=>{
    assert.match(request.system,/edit order/);
    if (request.images.length) return JSON.stringify({
      fields:[{label:'Spacing',value:'24'},{label:'Password',value:'private-value'}],
      actions:[],context:'Title aligned left'
    });
    assert.doesNotMatch(request.prompt,/private-value/);
    return guess(request.schema.properties.steps.items.properties.refs.items.enum[0]);
  });
  const verification = verifyRecipe(recipe);
  assert.ok(verification.ok,verification.errors.join(' '));
  assert.deepEqual(recipe.workflow.steps.map(row=>row.refs),[['F1'],['F2']]);
  for (const key of ['requirements','checks','gaps']) assert.deepEqual(recipe.workflow[key],[]);
  assert.doesNotMatch(JSON.stringify(recipe),/private-value|ZmFrZQ|second layout|删除|bad design|succeed|successful/);
  for (const compact of [false,true]) {
    const md = renderSkill(recipe,compact);
    assert.equal(md.split(frameReviewWarning).length,2);
    assert.ok(md.indexOf(frameReviewWarning) < md.indexOf('## Suggested workflow'));
    assert.match(md,/Screen F1 at 2.5s.*Spacing: 24/);
    assert.match(md,/Screen F2 at 21s.*Title aligned left/);
  }
  const tools = createLearningTools(async()=>({recipe,verification,mode:'local',modelRequests:4}));
  const result = await tools.start({source:'layout.mp4'});
  assert.ok(result.warnings.includes(frameReviewWarning));
  assert.equal(result.segments[0].evidence[0].timestampSec,2.5);
});

test('metadata is preserved but cannot supply missing narration, even without segmentation',()=>{
  const source = compileRecipe({source:{platform:'local'},info:{
    title:'Typography',chapters:[{startSec:0,title:'Layout'}],description:'Open editor'
  }});
  source.warnings = ['Check the source.'];
  const prepared = prepareReview(source,{},frames);
  prepared.visualEvidence[0].observation = 'Left column';
  prepared.visualEvidence[1].observation = 'Right column';
  const result = applyReview(prepared,guess('S1'));
  assert.deepEqual(result.steps,source.steps);
  assert.deepEqual(result.workflow.steps[0].refs,['F1','F2']);
  assert.doesNotMatch(JSON.stringify(result.workflow),/better|删除|succeed/);
  assert.ok(verifyRecipe(result).ok);
  assert.match(renderSkill(result),/Check the source\./);
  assert.ok(result.warnings.includes(frameReviewWarning));
  assert.ok(!prepareReview(source).warnings.includes(frameReviewWarning));
});

for (const caption of ['Open settings.', 'Before continuing, open settings.'])
test('a narrated excerpt cannot validate the next silent excerpt: ' + caption, async()=>{
  const raw = compileTranscript('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n' + caption);
  const source = prepareReview(raw,{segmentSeconds:15},frames);
  if (caption.startsWith('Before')) assert.deepEqual(source.segments[1].refs,['S1','F2']);
  const result = await reason(source,frames,{},async request=>{
    if (request.images.length) return JSON.stringify({[request.schema.required[0]]:'Menu'});
    if (request.schema.properties.steps.items.properties.refs.items.enum.includes('F1'))
      return JSON.stringify({goal:'Settings',steps:[{text:'Open settings.',refs:['S1','F1']}]});
    return guess('F2');
  });
  assert.equal(result.workflow.steps[0].text,'Open settings.');
  assert.deepEqual(result.workflow.steps[1].refs,['F2']);
  assert.ok(result.warnings.includes(frameReviewWarning));
  assert.doesNotMatch(JSON.stringify(result.workflow),/better|删除|succeed/);
  assert.ok(verifyRecipe(result).ok);
  assert.ok(!prepareReview(raw,{},frames).warnings.includes(frameReviewWarning));
});

test('even an exact visible button is an unverified proposal',()=>{
  const recipe = prepareReview(compileTranscript('WEBVTT\n\n'),{},frames.slice(0,1));
  recipe.visualEvidence[0].observation = 'Buttons: Apply';
  const result = applyReview(recipe, JSON.stringify({goal:'Save',steps:[{text:'Click Apply',refs:['F1']}]}));
  assert.equal(result.workflow.steps[0].requiresConfirmation,true);
  assert.match(renderSkill(result),/\*\*STOP\*\* .*Click Apply/);
  assert.ok(verifyRecipe(result).ok);
});
