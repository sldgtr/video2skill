import test from 'node:test';
import assert from 'node:assert/strict';
import { compileRecipe, compileTranscript } from '../src/compiler.mjs';
import { prepareBrief, redact } from '../src/brief.mjs';
import { prepareReview, reason } from '../src/workflow.mjs';
import { planSegments, requestCount } from '../src/segments.mjs';
import { verifyRecipe } from '../src/verify.mjs';

const source = (rows, chapters = []) => compileRecipe({
  source: { platform: 'transcript' }, info: { title: 'Example', chapters }, preserveCues: true,
  subtitles: rows.map(([startSec,text]) => ({startSec,text}))
});
const reply = steps => JSON.stringify({ goal: 'Demo', steps });
const ids = req => req.schema.properties.steps.items.properties.refs.items.enum;

test('chapter and time breaks use global IDs, carry the prior condition and mask across boundaries', async () => {
  const raw = source([[1,'Open settings'],[14,'Only if you made a copy'],[15,'sudo rm old'],
    [16,'-----BEGIN PRIVATE KEY-----'],[34,'fake-body'],[35,'-----END PRIVATE KEY-----'],
    [36,'Open settings']], [{title:'Setup',startSec:0},{title:'Cleanup',startSec:15}]);
  const recipe = prepareReview(raw, { segmentSeconds: 15, focus: 'full' });
  assert.deepEqual(recipe.brief, prepareBrief(recipe, recipe.brief));
  assert.deepEqual(recipe.segments, planSegments(structuredClone(recipe)));
  assert.equal(recipe.segments[1].title, 'Cleanup');
  assert.deepEqual(recipe.segments[1].refs.slice(0,3), ['S3','S4','S5']);
  assert.doesNotMatch(JSON.stringify(recipe.brief), /fake-body/);
  const calls = [];
  const result = await reason(recipe, [], {provider:'custom', goal:'password=private-value'}, async req => {
    assert.doesNotMatch(req.prompt, /private-value|fake-body/);
    calls.push(ids(req));
    const refs = ids(req).filter(id => ['S2','S5','S9'].includes(id));
    return reply(refs.map(id => ({text:id === 'S5' ? 'Clean up' : 'Open settings',refs:[id]})));
  });
  assert.deepEqual(calls, recipe.segments.map(s => s.refs));
  assert.equal(calls.length, requestCount(recipe));
  assert.deepEqual(result.workflow.steps.map(r => r.refs), [['S2'],['S5'],['S9']]);
  assert.equal(result.workflow.goal, 'password=[REDACTED]');
  assert.deepEqual(result.workflow.segmentGoals.map(g => g.id), recipe.segments.map(c => c.id));
  assert.deepEqual(result.workflow.steps.map(r => r.segmentId), ['C1','C2','C3']);
  assert.deepEqual(result.workflow.hazards, ['Clean up']);
  assert.equal(result.risk,'high');
  assert.equal(verifyRecipe(result).ok,true);
});

test('reject out-of-scope references immediately and altered plans before any call', async () => {
  const recipe = prepareReview(source([[0,'Open'],[30,'Save'],[60,'Close']]), { segmentSeconds: 30 });
  let calls = 0;
  const infer = async () => { calls++; return reply([{text:'Open',refs:['S1']}]); };
  await assert.rejects(reason(recipe,[],{},infer), /reference/);
  assert.equal(calls,2);
  recipe.brief.evidence[0].text = 'unexpected unmasked value';
  await assert.rejects(reason(recipe,[],{},infer), /evidence changed/);
  recipe.brief.evidence[0].text = 'Open';
  recipe.segments[1].refs.push('S1');
  await assert.rejects(reason(recipe,[],{},infer), /plan changed/);
  assert.equal(calls,2);
});

test('silent video batches images, maps observations once, and validates each visual-only excerpt', async () => {
  const frames = Array.from({length:7}, (_,i) => ({timestampSec:i*5,reason:'coverage',mime:'image/jpeg',data:'ZmFrZQ=='}));
  const recipe = prepareReview(compileTranscript('WEBVTT\n\n'), {segmentSeconds:15}, frames);
  assert.equal(requestCount(recipe),10);
  const sizes = [];
  const result = await reason(recipe,frames,{},async req => {
    sizes.push(req.images.length);
    if (req.images.length) return JSON.stringify(Object.fromEntries(req.schema.required.map(id=>[id,'Visible '+id])));
    assert.ok(req.system.includes('"' + ids(req)[0] + '"'));
    for (const id of ids(req)) assert.ok(req.prompt.includes('Visible '+id));
    return reply([{text:'Read label',refs:ids(req)}]);
  });
  assert.deepEqual(sizes,[1,1,1,1,1,1,1,0,0,0]);
  assert.equal(result.visualEvidence[6].reason,'coverage');
  assert.equal(result.visualEvidence[6].observation,'Visible F7');
  assert.deepEqual(result.workflow.steps.map(r=>r.refs),recipe.segments.map(c=>c.refs));
  assert.deepEqual(planSegments(result),recipe.segments);
  assert.equal(verifyRecipe(result).ok,true);
  assert.doesNotMatch(JSON.stringify(result), /ZmFrZQ/);
});

test('budget splits untimed sources without truncating later steps or merging repeated actions', async () => {
  const raw = compileTranscript(Array.from({length:105},(_,i) => 'Click ' + 'x'.repeat(46) + i).join('\n'));
  const recipe = prepareReview(raw,{segmentSeconds:30,budget:100});
  assert.equal(recipe.segments.length,105);
  assert.equal(requestCount(prepareReview(raw)),1);
  const result = await reason(recipe,[],{},async req => {
    const row = {text:'Click',refs:ids(req)};
    return reply([row,row]);
  });
  assert.equal(result.workflow.steps.length,105);
  assert.deepEqual(result.workflow.steps.at(-1).refs,['S105']);
  assert.equal(verifyRecipe(result).ok,true);
});

test('limits fail explicitly during planning', () => {
  const raw = compileTranscript('sudo rm ' + 'x'.repeat(120));
  for (const segmentSeconds of [null,'15',14,15.1,3601]) assert.throws(()=>prepareReview(raw,{segmentSeconds}),/15 to 3600/);
  assert.throws(()=>prepareReview(raw,{segmentSeconds:30,budget:100}),/budget/);
  const long = source(Array.from({length:257}, (_,i)=>[i*20,'Click '+i]));
  assert.throws(()=>prepareReview(long,{segmentSeconds:15}), /256/);
});

test('an introductory chapter may have no actions and never supplies the entire workflow', async () => {
  const recipe = prepareReview(source([[0,'Welcome'],[30,'Click Export']]), {segmentSeconds:30});
  const reviewed = await reason(recipe, [], {}, async req =>
    reply(ids(req).includes('S2') ? [{text:'Export',refs:['S2']}] : []));
  assert.equal(reviewed.workflow.goal,'Example');
  assert.deepEqual(reviewed.workflow.steps.map(r=>r.segmentId),['C2']);
  await assert.rejects(reason(recipe,[],{},async()=>reply([])), /No grounded/);
});

test('one planned segment costs one text request and a changed goal fails before inference', async () => {
  const recipe = prepareReview(source([[0,'Open']]), {segmentSeconds:30});
  let count = 0;
  const infer = async () => { count++; return reply([{text:'Open',refs:['S1']}]); };
  await assert.rejects(reason(recipe,[],{goal:'x'.repeat(1001)},infer), /1000/);
  const result = await reason(recipe,[],{},infer);
  assert.equal(requestCount(recipe),1);
  assert.equal(count,1);
  assert.equal(result.workflow.steps[0].segmentId,'C1');
});

test('mask session data and complete cookie lists before selecting chapters, without changing the source', async () => {
  const raw = source([
    [0, "Never run sudo with Cookie: pref=VALUEA; opaque=VALUEB;"],
    [15,'another=VALUEC'],
    [30,'Set-Cookie: sid=VALUED; Path=/; HttpOnly'],
    [45,'Open https://example.org/?sessionid=VALUEE&csrf=VALUEF&tab=settings'],
    [60,'{"session":"VALUEG","cookie":"a=VALUEH; b=VALUEI","X-CSRF-Token":"VALUEJ"}'],
    [75,'session_id='],[90,'VALUEK'],[105,'Click Apply']
  ]);
  const recipe = prepareReview(raw, {segmentSeconds:15,focus:'full'});
  assert.doesNotMatch(JSON.stringify([recipe.brief,recipe.segments]),/VALUE[A-K]/);
  assert.match(raw.steps[0].text,/VALUEA/);
  assert.deepEqual(recipe.brief.evidence[0].risks,raw.steps[0].risks);
  assert.ok(recipe.brief.evidence[0].risks.length);
  assert.match(recipe.brief.evidence.find(e=>e.id==='S4').text,/tab=settings/);
  await reason(recipe,[],{},async req=>{
    assert.doesNotMatch(req.prompt,/VALUE[A-K]/);
    return reply([{text:'Review',refs:[ids(req).at(-1)]}]);
  });
  for(const plain of ['Open cookie settings for this session.', 'possession=normal', 'Click the CSRF tab.'])
    assert.equal(redact(plain),plain);
  assert.doesNotMatch(redact('cookie=name=VALUEA; second = VALUEB'), /VALUE/);
  const split = prepareReview(source([[0,'Cookie:'], [15,'pair=VALUEA;'],[30,'more=VALUEB']]), {segmentSeconds:15});
  assert.doesNotMatch(JSON.stringify(split.brief), /VALUE/);
});

test('warning, condition and line continuation context survive command classification', () => {
  for(const line of ['Never run sudo','Do not run sudo','禁止管理员操作','Only if sudo is available','npm run start &&','git clone \\']) {
    const recipe = prepareReview(source([[0,line],[15,'Click Apply']]), {segmentSeconds:15});
    assert.equal(recipe.brief.evidence[0].kind,'command',line);
    assert.deepEqual(recipe.segments[1].refs,['S1','S2'],line);
  }
});
