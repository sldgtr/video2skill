import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { analyzeVisuals, measurePixels } from '../src/visual-analysis.mjs';
import { ocrDisagrees, validMetrics, visualSummary } from '../src/visual-evidence.mjs';
import { prepareSource } from '../src/run.mjs';
import { formatXStatus, parseXStatusUrl } from '../src/x-status.mjs';
import { prepareReview, reason } from '../src/workflow.mjs';
import { compileTranscript, renderSkill } from '../src/compiler.mjs';
import { requestCount } from '../src/segments.mjs';
import { verifyRecipe, verifyBundle } from '../src/verify.mjs';
import { writeBundle } from '../src/output.mjs';

const rgb = n=>Buffer.alloc(96*96*3,n);
const mock = (value, i)=>({mime:'image/jpeg',data:Buffer.from('synthetic-'+value).toString('base64'),timestampSec:i});
const example = 'https://x.com/example/status/7654';
const options = {
  decode:async ()=>rgb(10),
  ocr:async list=>({readings:list.map(()=>({engine:'fixture',text:'Width 1280 px'})),warnings:[]})
};

test('pixel statistics and comparison extrema are deterministic and tied to the measured image',()=>{
  const dark = measurePixels(rgb(0)), light = measurePixels(rgb(255));
  assert.deepEqual(dark.palette,[{hex:'#000000',percent:100}]);
  assert.equal(dark.detailAt,'even');
  assert.equal(light.lightness,100);
  assert.ok(validMetrics(light));
  assert.ok(!validMetrics({...light,palette:[{hex:'red',percent:100}]}));
  assert.throws(()=>measurePixels(Buffer.alloc(9)));
  const stripe=rgb(0);
  for(let i=0;i<96;i++) stripe.fill(255,i*288+144,i*288+288);
  assert.ok(measurePixels(stripe).edges>0);
  const report=visualSummary([{id:'F1',metrics:light},{id:'F2',metrics:dark}],2);
  assert.deepEqual(report.comparisons[0].refs,['F2','F1']);
});

test('approved structured images preserve article positions across segments, duplicates and partial downloads',async t=>{
  // On macOS /var is a symlink. Use the actual temporary directory so
  // the bundle writer can keep rejecting links in every path component.
  const dir = await mkdtemp(path.join(await realpath(tmpdir()),'v2s-reviewed-'));
  t.after(()=>rm(dir,{force:true,recursive:true}));
  const photos=Array.from({length:10},(_,i)=>({url:'https://pbs.twimg.com/media/image'+i+'.jpg'}));
  const post = formatXStatus({code:200,tweet:{id:'7654',text:'A plain link https://pbs.twimg.com/media/Unrelated.jpg',media:{photos}}},
    parseXStatusUrl(example));
  let downloads=0, decoded=0, scans=0;
  const settings={article:true,fetchArticle:async()=>post,
    readGallery:async attachments=>{
      downloads++;
      assert.equal(attachments.length,10);
      return {total:10,images:attachments.slice(0,9).map(({line},i)=>({
        line,mime:'image/jpeg',data:mock(i%2).data
      })),warnings:['Prepared 9 of 10 X images. Review the original for omissions.']};
    },
    thumbnail:async ()=>rgb(++decoded===1?0:255),
    readOcr:async images=>{
      scans++;
      assert.equal(images.length,2);
      return {warnings:[],readings:[{engine:'fixture',text:'Blue #8EØBFF'},{engine:'fixture',text:'Grid #8EØBFF'}]};
    }
  };
  assert.equal((await prepareSource(example,settings)).images.length,0);
  assert.equal(downloads,0);
  const {recipe,images}=await prepareSource(example,{...settings,gallery:true});
  assert.equal(downloads,1);
  assert.equal(scans,1);
  assert.equal(decoded,2);
  assert.equal(recipe.visualSummary.unique,2);
  assert.equal(recipe.visualSummary.total,10);
  assert.equal(recipe.visualSummary.analyzed,9);
  assert.equal(recipe.visualEvidence[2].sameAs,'F1');
  assert.equal(recipe.visualEvidence[1].ocr.text,'Grid #8EØBFF');
  assert.ok(recipe.visualSummary.comparisons.some(r=>r.text.includes('8E0BFF') && r.refs.length===2));
  assert.equal(requestCount(recipe),recipe.segments.length+2);
  assert.ok(recipe.segments.length>1);
  for (const frame of recipe.visualEvidence) {
    const segment=recipe.segments.find(s=>s.refs.includes(frame.id));
    assert.ok(segment.refs.includes(frame.sourceRef));
    assert.equal(frame.line,recipe.steps[Number(frame.sourceRef.slice(1))-1].line);
    assert.equal(frame.timestampSec,undefined);
  }
  assert.equal(verifyRecipe(recipe).ok,true);
  const altered=structuredClone(recipe);
  altered.visualEvidence[0].sourceRef='S2';
  assert.equal(verifyRecipe(altered).ok,false);
  const tamper=structuredClone(recipe);
  tamper.visualSummary.comparisons[0].refs=['F500'];
  assert.equal(verifyRecipe(tamper).ok,false);
  const markdown=await writeBundle(recipe,dir);
  assert.match(markdown,/Image F1 · S\d+ \(line \d+\)/);
  assert.doesNotMatch(markdown,/undefineds|images were not inspected/);
  assert.match(markdown,/Prepared 9 of 10/);
  assert.ok(!(await readFile(path.join(dir,'recipe.json'),'utf8')).includes(images[0].data));
  assert.ok((await verifyBundle(dir)).ok);
  let calls=0;
  const reviewed=await reason(recipe,images,{provider:'llama',readControls:true},async req=>{
    calls++;
    if(req.images.length) return JSON.stringify({[req.schema.required[0]]:'A horizontal band of blue.'});
    const ref=req.schema.properties.steps.items.properties.refs.items.enum.find(id=>id.startsWith('F'));
    return JSON.stringify({goal:'Compare the layout',steps:[{text:'Compare the blue areas.',refs:[ref]}]});
  });
  assert.equal(calls,requestCount(recipe));
  assert.equal(reviewed.visualEvidence[2].observation,reviewed.visualEvidence[0].observation);
  assert.ok(verifyRecipe(reviewed).ok);
  const swapped=structuredClone(images);
  swapped[2].data=mock(123).data;
  await assert.rejects(reason(recipe,swapped,{},async req=>JSON.stringify({[req.schema.required[0]]:'Blue'})),/duplicate/);
});

test('silent fast output can be verified without claiming any actions, missing both readers fails',async()=>{
  const images=[mock('a',0),mock('b',2)];
  const original=prepareReview(compileTranscript('WEBVTT\n\n'),{segmentSeconds:20},images);
  const fast=await analyzeVisuals(original,images,options);
  assert.ok(verifyRecipe(fast).ok);
  assert.equal(fast.workflow,undefined);
  assert.equal(fast.steps.length,0);
  assert.ok(fast.warnings.some(w=>w.startsWith('Frame review required')));
  assert.match(renderSkill(fast),/Frame F2 at 2s/);
  const empty={ocr:async()=>({warnings:[],readings:[]}),decode:async()=>{throw new Error('failure');}};
  await assert.rejects(analyzeVisuals(original,images,empty),/No usable/);
  const partial=await analyzeVisuals(original,images,{...empty,ocr:options.ocr});
  assert.equal(partial.visualSummary.measured,0);
  assert.match(partial.warnings.join(' '),/measurements unavailable/);
  assert.ok(verifyRecipe(partial).ok);
  const altered=structuredClone(fast);
  altered.visualEvidence[0].ocr.text='Different';
  assert.equal(verifyRecipe(altered).ok,false);
});

test('a repeated URL in prose and at two attachment positions keeps both real anchors', async()=>{
  const url='https://pbs.twimg.com/media/photo.jpg';
  const post=formatXStatus({code:200,tweet:{id:'7654',text:url,media:{photos:[{url},{url}]}}},parseXStatusUrl(example));
  const {recipe}=await prepareSource(example,{
    article:true,gallery:true,fetchArticle:async()=>post,thumbnail:options.decode,readOcr:options.ocr,
    readGallery:async items=>({total:2,warnings:[],images:items.map(({line})=>({
      line,data:mock(1).data,mime:'image/jpeg'
    }))})
  });
  assert.deepEqual(recipe.visualEvidence.map(f=>f.sourceRef),['S4','S5']);
  assert.deepEqual(recipe.visualEvidence.map(f=>f.line),[7,9]);
  assert.equal(recipe.visualEvidence[1].sameAs,'F1');
  assert.equal(recipe.visualSummary.unique,1);
  assert.equal(verifyRecipe(recipe).ok,true);
});

test('single-digit disagreements survive model review and cannot silently authorize a value',async()=>{
  const images=[mock('controls',1)];
  const original=prepareReview(compileTranscript('WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nChoose the width.'),{segmentSeconds:20},images);
  const fast=await analyzeVisuals(original,images,options);
  const result=await reason(fast,images,{provider:'llama',readControls:true},async req=>JSON.stringify(
    req.images.length ? {fields:[{label:'Width',value:'1288 px'}],actions:[],context:'Settings'} :
      {goal:'Set width',steps:[{text:'Choose 1288 px.',refs:['F1','S1']}]}
  ));
  assert.ok(result.workflow.steps[0].requiresConfirmation);
  assert.match(result.warnings.join(' '),/OCR and model numbers differ in F1/);
  assert.match(renderSkill(result),/1280 px/);
  assert.match(renderSkill(result),/1288 px/);
  assert.ok(verifyRecipe(result).ok);
  const changed=structuredClone(result);
  changed.workflow.steps[0].requiresConfirmation=false;
  assert.equal(verifyRecipe(changed).ok,false);
  const reading = {ocr:{text:'Cost −$1,280.50\nMargin 2.4%'}};
  assert.ok(!ocrDisagrees({...reading,observation:'Cost -1280.50'}));
  assert.ok(ocrDisagrees({...reading,observation:'Cost 1280.50'}));
  assert.ok(ocrDisagrees({...reading,observation:'设置宽度1288px'}));
  assert.ok(ocrDisagrees({...reading,observation:'Margin 2.4'}));
});

test('compare complete dimensions, signed decimals and full-width digits without repeating partial amounts',async()=>{
  const frame={ocr:{text:'1920x1080\n-.25'}};
  assert.ok(ocrDisagrees({...frame,observation:'1920X1088'}));
  assert.ok(!ocrDisagrees({...frame,observation:'１９２０×１０８０ -0.25'}));
  assert.ok(ocrDisagrees({...frame,observation:'.25'}));
  const images=[mock('one',1),mock('two',2)];
  const original=prepareReview(compileTranscript('WEBVTT\n\n'),{segmentSeconds:20},images);
  const fast=await analyzeVisuals(original,images,{...options,ocr:async()=>({
    readings:['$1.234 1,200px','$1.235 2,200px'].map((line,i)=>({engine:'test',
      text:line.padEnd(696,'a')+'\n'+(i?'$1234':'$1200')})),warnings:[]
  })});
  assert.equal(fast.visualSummary.comparisons.length,0);
  assert.match(fast.warnings.join(' '),/shortened/);
  assert.ok(fast.visualEvidence.every(f=>!f.ocr.text.includes('$12')));
  const readings=['$1.234 1,200px', '$1.235 2,200px'].map((text,i)=>({id:'F'+(i+1),ocr:{text}}));
  assert.deepEqual(visualSummary(readings,2).comparisons,[]);
  for (const [first,second] of [['US$10','US$15'],['− 25%','25%'],['$1.25K','$1.25M'],['− $120','+ $120'],['- $ 120','$120']]) {
    assert.equal(ocrDisagrees({ocr:{text:first},observation:second}),true,first);
    const amounts = [first,second].map((text,i)=>({id:'F'+(i+1),ocr:{text}}));
    assert.deepEqual(visualSummary(amounts,2).comparisons,[]);
  }
});

test('incorrect sizes and amounts cannot pass as confirmed actions in an OCR-backed workflow',async()=>{
  const images=[mock('form',1)];
  const original=prepareReview(compileTranscript('WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nChoose the value.'),{segmentSeconds:20},images);
  for (const [input,output] of [['1920×1080','1920x1088'],['US$10','US$15'],['− 25%','25%'],['$1.25K','$1.25M']]) {
    const source=await analyzeVisuals(original,images,{...options,ocr:async()=>({
      readings:[{engine:'test',text:input}],warnings:[]
    })});
    const reviewed=await reason(source,images,{provider:'llama',readControls:true},async req=>JSON.stringify(
      req.images.length ? {fields:[{label:'Value',value:output}],actions:[],context:'Form'} :
      {goal:'Check the value',steps:[{text:'Choose '+output,refs:['F1','S1']}]}
    ));
    assert.ok(reviewed.workflow.steps[0].requiresConfirmation);
    assert.match(reviewed.warnings.join(' '),/numbers differ/);
    assert.ok(verifyRecipe(reviewed).ok);
    reviewed.workflow.steps[0].requiresConfirmation=false;
    assert.equal(verifyRecipe(reviewed).ok,false);
  }
});

test('OCR-only risk stays visible in the exported safety review without becoming an action',async()=>{
  const images=[mock('one',1)];
  const original=prepareReview(compileTranscript('WEBVTT\n\n'),{segmentSeconds:20},images);
  const result=await analyzeVisuals(original,images,{...options,ocr:async()=>({
    readings:[{engine:'test',text:'sudo npm install -g example'}],warnings:[]
  })});
  assert.equal(result.risk,'high');
  assert.equal(result.steps.length,0);
  assert.ok(verifyRecipe(result).ok);
  assert.match(renderSkill(result),/OCR F1/);
  assert.doesNotMatch(renderSkill(result),/No known patterns/);
});
