import test from 'node:test';
import assert from 'node:assert/strict';
import { screenRequest, readScreen } from '../src/screen.mjs';
import { screenChanges } from '../src/segments.mjs';
import { prepareReview, reason } from '../src/workflow.mjs';
import { compileTranscript, renderSkill } from '../src/compiler.mjs';
import { verifyRecipe } from '../src/verify.mjs';
import { createLearningTools } from '../src/learn-tools.mjs';

const shot = (fields,actions=['Apply'],context='Editor') =>
  JSON.stringify({fields:fields.map(([label,value])=>({label,value})),actions,context});
const frame = {id:'F1',timestampSec:1};

test('screen labels keep exact values while sensitive field values are masked in repeated text',()=>{
  const raw=shot([['Format','PNG'],['Limit','0450'],['API Key','private-value'],['Password','opaque']],['Apply','opaque'],'private-value');
  const result=readScreen(frame,raw);
  assert.match(result.observation,/Limit: 0450/);
  assert.match(result.observation,/Buttons: Apply/);
  assert.doesNotMatch(result.observation,/private-value|opaque/);
  assert.equal(result.id,'F1');
  for(const invalid of ['not JSON','{}',shot([],[],''),shot([['Title','x'.repeat(130)]]),shot([],Array(6).fill('x'))]){
    assert.throws(()=>readScreen(frame,invalid),/Invalid screen/);
  }
  assert.equal(screenRequest().schema.additionalProperties,false);
});

test('multiple readings remain visible, cite their actual frames and do not grant a verified outcome',async()=>{
  const images = [1,2,3].map(timestampSec=>({timestampSec,mime:'image/jpeg',data:'ZmFrZQ=='}));
  const original = prepareReview(compileTranscript('WEBVTT\n\n'),{segmentSeconds:60},images);
  const replies = [
    shot([['Limit','6000'],['Selection','Balanced']]),
    shot([['Limit','45'],['Selection','Focused']]),
    shot([['Limit','450'],['Selection','Focused']])
  ];
  const recipe = await reason(original,images,{provider:'llama',readControls:true},async req=>{
    if(req.images.length){
      assert.equal(req.images.length,1);
      assert.equal(req.schema.properties.fields.type,'array');
      return replies.shift();
    }
    assert.match(req.prompt,/Balanced → Focused/);
    assert.doesNotMatch(req.prompt,/Limit  6000 → 45/);
    return JSON.stringify({goal:'Read the settings',steps:[{text:'Check the field',refs:['F3']}]});
  });
  const delta=screenChanges(recipe.visualEvidence);
  assert.deepEqual(delta.map(row=>row.to),['45','Focused','450']);
  assert.deepEqual(delta.at(-1).refs,['F2','F3']);
  assert.ok(verifyRecipe(recipe).ok);
  assert.ok(recipe.warnings.some(w=>w.includes('F2 and F3')));
  assert.match(renderSkill(recipe),/45 .*→.*450 .*\[F2, F3\]/);
  const tools=createLearningTools(async()=>({recipe,verification:verifyRecipe(recipe),mode:'local',modelRequests:4}));
  const output=await tools.start({source:'clip.mp4'});
  assert.deepEqual(output.segments[0].possibleChanges,delta);
});

test('ambiguous labels, button lists, and masked values do not become settings',()=>{
  const frames = [readScreen(frame,shot([['Size','48'],['Size','60'],['Token','hidden']])),
    readScreen({id:'F2'},shot([['Size','30'],['Token','different']],['Save']))];
  assert.deepEqual(screenChanges(frames),[]);
});

test('a title concatenated with a button cannot be promoted to a verified action',async()=>{
  const images=[{timestampSec:30,mime:'image/jpeg',data:'ZmFrZQ=='}];
  const source=prepareReview(compileTranscript('WEBVTT\n\n'),{segmentSeconds:30},images);
  const build=steps=>reason(source,images,{provider:'llama',readControls:true},async req=>
    req.images.length ? shot([['Format','CSV']],['SAVE'],'EXPORT REPORT CSV SAVE') :
      JSON.stringify({goal:'Export',steps:steps.map(text=>({text,refs:['F1']}))}));
  const mixed=await build(['点击SAVE按钮','点击EXPORT REPORT CSV SAVE按钮']);
  assert.equal(verifyRecipe(mixed).ok,true);
  assert.deepEqual(mixed.workflow.steps.map(s=>s.text),['点击SAVE按钮']);
  assert.equal(mixed.workflow.gaps[0].requiresConfirmation,true);
  assert.match(mixed.warnings.join(' '),/Unconfirmed button in F1/);
  const copy=structuredClone(mixed);
  copy.workflow.steps.push(copy.workflow.gaps.pop());
  assert.equal(verifyRecipe(copy).ok,false);
  const uncertain=await build(['Click the non-existent button.']);
  assert.equal(uncertain.workflow.steps[0].requiresConfirmation,true);
  assert.match(uncertain.workflow.steps[0].text,/Review control labels/);
  assert.equal(verifyRecipe(uncertain).ok,true);
});

test('frame headings cannot become part of an input value, and location words do not rename a button',async()=>{
  const images=[{timestampSec:12,mime:'image/jpeg',data:'eA=='}];
  const source=prepareReview(compileTranscript('WEBVTT\n\n'),{segmentSeconds:60},images);
  const recipe=await reason(source,images,{provider:'llama',readControls:true},async req=>{
    if(req.images.length) return shot([['PROJECT','PROJECT'],['ORBIT 42','ORBIT 42'],['CREATE','CREATE']],['CREATE'],'PROJECT ORBIT 42 CREATE');
    return JSON.stringify({goal:'Create a project',steps:[
      {text:'Click the CREATE button on the screen.',refs:['F1']},
      {text:"Enter the project name 'PROJECT ORBIT 42' in the input field.",refs:['F1']},
      {text:'Enter "ORBIT 42".',refs:['F1']}
    ]});
  });
  assert.deepEqual(recipe.workflow.steps.map(s=>s.text),['Click the CREATE button on the screen.','Enter "ORBIT 42".']);
  assert.equal(recipe.workflow.gaps.length,1);
  assert.equal(recipe.workflow.gaps[0].requiresConfirmation,true);
  assert.ok(verifyRecipe(recipe).ok);
});

test('a vague caption gains a labelled value only when one screen field is unambiguous',async()=>{
  const images=[{timestampSec:2,mime:'image/jpeg',data:'eA=='}];
  const source=prepareReview(compileTranscript('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n选择屏幕上的语言。'),{segmentSeconds:60},images);
  const synth=fields=>reason(source,images,{provider:'llama',readControls:true},async req=>
    req.images.length?shot(fields,['保存'],'设置'):JSON.stringify({goal:'设置语言',steps:[{text:'选择屏幕上的语言选项',refs:['S1']}]}));
  const result=await synth([['界面语言','简体中文']]);
  const action=result.workflow.steps[0];
  assert.deepEqual(action.refs,['S1','F1']);
  assert.deepEqual(action.modelRefs,['S1']);
  assert.match(action.text,/请核对画面读数 界面语言: 简体中文/);
  assert.ok(verifyRecipe(result).ok);
  const bad=structuredClone(result);
  bad.workflow.steps[0].text+=' (made up)';
  assert.equal(verifyRecipe(bad).ok,false);
  for(const fields of [[['语言','中文'],['地区','其他']],[['Token','private']]]) {
    const step=(await synth(fields)).workflow.steps[0];
    assert.deepEqual(step.refs,['S1']);
    assert.equal(step.linkedReading,undefined);
  }
});
