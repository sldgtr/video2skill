import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { compileTranscript, renderSkill } from '../src/compiler.mjs';
import { compile } from '../src/browser.mjs';
import { applyReview, prepareReview, reason } from '../src/workflow.mjs';
import { bindDestinations, isDelivery } from '../src/destination.mjs';
import { createLearningTools } from '../src/learn-tools.mjs';
import { practice } from '../src/practice.mjs';
import { verifyRecipe, verifyBundle } from '../src/verify.mjs';
import { writeBundle } from '../src/output.mjs';
import { analyzeVisuals } from '../src/visual-analysis.mjs';

const report = 'Send the report.';
const clip = text => 'WEBVTT\n\n00:00:08.000 --> 00:00:10.000\n' + text;
const image = timestampSec=>({timestampSec,mime:'image/jpeg',data:'YQ=='});
const step = (text,refs=['S1'])=>JSON.stringify({goal:'Review delivery',steps:[{text,refs}]});
const slots = r=>r.parameters.filter(p=>p.kind==='destination');
const valid = recipe=>{
  const check = verifyRecipe(recipe);
  assert.ok(check.ok,check.errors.join(' '));
};
function review(readings, text=report, response=step(text), segmented=true) {
  const input=prepareReview(compileTranscript(clip(text)),segmented?{segmentSeconds:30}:{},
    readings.map((_,i)=>image(8.333+i)));
  input.visualEvidence.forEach((f,i)=>{f.observation=readings[i];});
  return applyReview(input,response);
}

test('a recorded room is historical evidence, never a supplied parameter or a live destination',async t=>{
  const images=[image(8.333)];
  const input=prepareReview(compileTranscript(clip(report)),{segmentSeconds:30},images);
  const result=await reason(input,images,{provider:'llama',readControls:true},async request=>
    request.images.length ? JSON.stringify({fields:[{label:'Room',value:'Team Ops'}],actions:['Send'],context:'Chat'}) :
      JSON.stringify({goal:'Report',steps:[{text:report,refs:['S1'],requiresConfirmation:false,
        confirmationGate:{kind:'destination',policy:'approved',observedValue:'Not the selection'}}]}));
  valid(result);
  assert.equal(result.risk,'high');
  const row=result.workflow.steps[0];
  assert.equal(result.steps[0].command,null);
  assert.equal(row.text,report);
  assert.equal(row.linkedReading,'F1');
  assert.deepEqual(row.modelRefs,['S1']);
  assert.deepEqual(row.refs,['S1','F1']);
  for (const action of [row,result.steps[0],result.brief.evidence[0]]) {
    assert.equal(action.requiresConfirmation,true);
    const gate=action.confirmationGate;
    assert.equal(gate.kind,'destination');
    assert.equal(gate.policy,'confirm-or-stop');
    assert.equal(gate.status,'observed');
    assert.equal(gate.observedValue,'Team Ops');
    assert.equal(gate.evidenceRef,'F1');
    assert.equal(gate.timestampSec,8.333);
    assert.equal(gate.parameter,slots(result)[0].name);
  }
  assert.deepEqual(slots(result),[{name:'DELIVERY_DESTINATION_S1',kind:'destination',required:true,sensitive:true}]);
  assert.doesNotMatch(JSON.stringify(result.parameters),/Team Ops|default|value/i);
  for(const compact of [false,true]) {
    const md=renderSkill(result,compact);
    assert.match(md,/\*\*STOP\*\* .*Send the report\..*\[S1, F1\]\n  - .*DELIVERY_DESTINATION_S1.*\n  - .*F1.*8\.333s.*Historical.*Room: Team Ops/);
    const parameters=md.split('## Extracted Parameters / Slots')[1].split('Source ID')[0];
    assert.match(parameters,/supply locally.*Required live destination/);
    assert.doesNotMatch(parameters,/Team Ops/);
    assert.match(md,/Safety & Privilege Review[\s\S]+operator must explicitly confirm[\s\S]+destination changes[\s\S]+ambiguous, stop/);
  }
  const rehearsal=await practice(result);
  assert.equal(rehearsal.status,'blocked');
  assert.equal(rehearsal.passed,0);
  const dir=await mkdtemp(path.join(await realpath(tmpdir()),'destination-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeBundle(result,dir);
  assert.ok((await verifyBundle(dir)).ok);
  const file=path.join(dir,'SKILL.md');
  await writeFile(file,(await readFile(file,'utf8')).replaceAll('**STOP**',''));
  assert.equal((await verifyBundle(dir)).ok,false);
});

test('directly cited email, Chinese chat fields and endpoint selections keep their provenance without duplicates',()=>{
  for(const [instruction,field,value] of [
    ['Email this report.','To','ops@example.org'],['上传报告到选中的频道。','频道','运营群'],
    ['把结果发给群聊。','群聊','项目组'],['转发这封邮件。','收件人','示例联系人'],
    ['Post this alert.','Webhook URL','https://hooks.example.org'],['Publish this post.','Channel','#team'],
    ['Send the report as shown.','Recipient','Ada']
  ]) {
    const r=review([field+'：'+value],instruction,step(instruction,['S1','F1']),false);
    valid(r);
    const row=r.workflow.steps[0];
    assert.equal(row.confirmationGate.observedValue,value);
    assert.ok(!row.text.includes(value));
    assert.deepEqual(row.refs,['S1','F1']);
    assert.equal(row.requiresConfirmation,true);
  }
});

test('no frame, masked fields, unreadable targets and different rooms never choose a value',()=>{
  for(const [readings,status] of [
    [[], 'missing'], [['Language: English'], 'missing'],
    [['Room: [REDACTED]'], 'ambiguous'],[['Recipient: Ada or Ben'], 'ambiguous'],
    [['Room: Alpha/Beta'], 'ambiguous'],[['To: Example\nCc: Example'],'ambiguous'],
    [['收件人：甲、乙'],'ambiguous'],[['To: a@example.org\nCc: b@example.org'],'ambiguous'],
    [['Room: Team Ops','Room: Team Ops'],'ambiguous'],[['Room: Team Ops','Room: Management'],'changed'],
    [['Webhook: https://hooks.example.org/private/path'],'ambiguous']
  ]) {
    const result=review(readings);
    valid(result);
    const row=result.workflow.steps[0];
    assert.equal(row.confirmationGate.status,status,JSON.stringify(readings));
    assert.equal(row.confirmationGate.observedValue,null);
    assert.equal(row.confirmationGate.evidenceRef,null);
    assert.equal(row.confirmationGate.timestampSec,null);
    assert.equal(row.linkedReading,undefined);
    assert.ok(row.requiresConfirmation);
    if (readings.length===2) assert.deepEqual(row.refs,['S1','F1','F2']);
    assert.equal(slots(result).length,1);
  }
});

test('model selection of just one conflicting frame cannot hide another destination',()=>{
  const r=review(['Room: Alpha','Room: Beta'],report,step('Click Send',['F2']));
  valid(r);
  const row=r.workflow.steps[0];
  assert.deepEqual(row.modelRefs,['F2']);
  assert.deepEqual(row.refs,['F2','F1']);
  assert.deepEqual(row.confirmationGate.evidenceRefs,['F1','F2']);
  assert.equal(row.confirmationGate.status,'changed');
  assert.equal(row.confirmationGate.observedValue,null);
});

test('preserve the gate through paraphrasing and independent model-only delivery actions',()=>{
  const paraphrase=review(['Room: Team Ops'],report,step('Finish this action.'));
  assert.equal(paraphrase.workflow.steps[0].confirmationGate.status,'observed');
  valid(paraphrase);
  const added=review(['To: ops@example.org'],'Open a draft.',step('Send this message.'));
  valid(added);
  assert.equal(added.steps[0].confirmationGate,undefined);
  assert.equal(added.workflow.steps[0].confirmationGate.parameter,'DELIVERY_DESTINATION_W1');
  assert.equal(added.risk,'high');
});

test('a generic confirmation only inherits delivery context from a recipient and an outgoing button',()=>{
  for(const text of ['Press Enter','点击确认']) {
    const outgoing=review(['Room: Test\nButtons: Send'],text);
    valid(outgoing);
    assert.equal(outgoing.workflow.steps[0].confirmationGate.controlRef,'F1');
    const normal=review(['Language: Chinese\nButtons: Save'],text);
    valid(normal);
    assert.equal(normal.workflow.steps[0].requiresConfirmation,false);
  }
});

test('Chinese share controls retain the channel while ordinary forward navigation stays local',async()=>{
  for (const instruction of ['点击分享','点击“分享”按钮','按下「分享」','点击确认']) {
    const images=[image(8.333)];
    const input=prepareReview(compileTranscript(clip(instruction)),{segmentSeconds:30},images);
    const result=await reason(input,images,{provider:'llama',readControls:true},async req=>req.images.length ?
      JSON.stringify({fields:[{label:'频道',value:'运营群'}],actions:['分享'],context:'聊天'}) :
      step(instruction));
    valid(result);
    assert.equal(result.steps[0].confirmationGate.observedValue,'运营群');
    assert.equal(result.workflow.steps[0].requiresConfirmation,true);
    assert.equal(result.workflow.steps[0].linkedReading,'F1');
    assert.doesNotMatch(JSON.stringify(result.parameters),/运营群/);
  }
  for (const text of ['Press the forward arrow','Go forward to the next page','Move forward','点击分享设置','不要点击分享']) {
    const result=review(['Language: English'],text);
    valid(result);
    assert.equal(slots(result).length,0,text);
  }
});

test('each external action requires its own slot and cannot pick a recipient from another segment',async()=>{
  const input=compileTranscript(clip(report)+'\n\n00:00:40.000 --> 00:00:41.000\nPublish the update.');
  const images=[image(8.333),image(40.5)];
  const source=prepareReview(input,{segmentSeconds:15},images);
  const result=await reason(source,images,{},async req=>{
    if(req.images.length) return JSON.stringify({[req.schema.required[0]]:req.schema.required[0]==='F1'?'Room: Alpha':'Channel: Beta'});
    return req.schema.properties.steps.items.properties.refs.items.enum.includes('S1') ? step(report) : step('Publish the update.',['S2']);
  });
  valid(result);
  assert.deepEqual(slots(result).map(p=>p.name),['DELIVERY_DESTINATION_S1','DELIVERY_DESTINATION_S2']);
  assert.deepEqual(result.workflow.steps.map(s=>s.confirmationGate.observedValue),['Alpha','Beta']);
  assert.deepEqual(result.workflow.steps.map(s=>s.refs),[['S1','F1'],['S2','F2']]);
});

test('the verifier rejects default values, forged authorization and inconsistent historical readings',()=>{
  const source=review(['Room: Team Ops']);
  const roundtrip=JSON.parse(JSON.stringify(source));
  valid(roundtrip);
  for(const edit of [
    r=>delete r.workflow.steps[0].confirmationGate, r=>delete r.steps[0].confirmationGate,
    r=>r.workflow.steps[0].requiresConfirmation=false, r=>r.steps[0].requiresConfirmation=false,
    r=>r.parameters=[], r=>r.parameters[0].required=false, r=>r.parameters[0].default='Team Ops',
    r=>r.parameters[0].value='Team Ops', r=>r.workflow.steps[0].confirmationGate.policy='approved',
    r=>r.workflow.steps[0].confirmationGate.timestampSec=0, r=>r.workflow.steps[0].confirmationGate.observedValue='Beta',
    r=>r.workflow.steps[0].confirmationGate.approved=true, r=>r.workflow.steps[0].linkedReading='F9',
    r=>r.visualEvidence[0].observation='Room: Beta', r=>r.workflow.steps[0].refs=['S1'],
    r=>r.workflow.steps[0].modelRefs=['S9'], r=>r.workflow.hazards=[],r=>r.risk='review'
  ]) {
    const changed=structuredClone(roundtrip);
    edit(changed);
    assert.equal(verifyRecipe(changed).ok,false,String(edit));
  }
});

test('fast OCR preview and MCP handoff preserve the stop without a vision model',async()=>{
  const images=[image(8.333)];
  const initial=prepareReview(compileTranscript(clip(report)),{segmentSeconds:15},images);
  const recipe=await analyzeVisuals(initial,images,{
    decode:async()=>Buffer.alloc(96*96*3,120),
    ocr:async()=>({warnings:[],readings:[{engine:'fixture',text:'Room: Team Ops\nSend'}]})
  });
  valid(recipe);
  const tools=createLearningTools(async()=>({recipe,mode:'fast',verification:verifyRecipe(recipe),modelRequests:0}));
  const r=await tools.start({source:'fixture.mp4'});
  assert.match(r.destinationPolicy,/STOP/);
  assert.equal(r.parameters[0].required,true);
  assert.equal(r.segments[0].evidence[0].confirmationGate.observedValue,'Team Ops');
  assert.equal(r.segments[0].evidence[0].requiresConfirmation,true);
  assert.doesNotMatch(JSON.stringify(r),/YQ==/);
  const reviewed=await reason(recipe,images,{},async req=>req.images.length ?
    JSON.stringify({F1:'Room: Team Ops\nButtons: Send'}) : step(report));
  valid(reviewed);
  assert.equal(reviewed.workflow.steps[0].confirmationGate.timestampSec,8.333);
  const modified=structuredClone(recipe);
  modified.brief.evidence[0].confirmationGate={...modified.brief.evidence[0].confirmationGate,policy:'skip'};
  await assert.rejects(reason(modified,images,{},async()=>assert.fail()),/Source evidence changed/);
});

test('browser and plain transcript exports keep English and Chinese external actions without treating them as shell commands',()=>{
  for(const text of [
    'Send the report','Email the manager','Post to the project channel','Upload the attachment',
    'Share the document with the team','Publish the story','Trigger the webhook','Forward this report',
    'DM Alice the report','Send an e-mail','Notify the group','传到频道','发送报告','给小王发邮件',
    '往群里发消息','把文件转发给运营群','上传这份报告','点击发布','推送到远端地址','调用 webhook',
    '分享这份文件到群聊','发一份报告到销售群','给团队发日报','Send the attachment as shown',
    '发送状态报告','Post status update','Send status report','Upload folder to the cloud'
  ]){
    assert.ok(isDelivery(text),text);
    const r=compileTranscript(text);
    valid(r);
    assert.equal(r.steps[0].requiresConfirmation,true,text);
    assert.equal(r.steps[0].command,null,text);
    assert.match(renderSkill(r,true),/\*\*STOP\*\*/);
  }
  for (const text of ['curl -X POST https://example.org','npm publish','git push origin main']) {
    const r=compileTranscript(text);
    assert.equal(r.steps[0].command,text);
    assert.equal(r.steps[0].confirmationGate.policy,'confirm-or-stop');
    valid(r);
  }
  const web=compile('# Export\nSelect CSV.\nSend the report.','article');
  assert.match(web.markdown,/Required live destination/);
  assert.ok(web.recipe.brief.evidence.some(e=>e.requiresConfirmation));
  valid(web.recipe);
});

test('local configuration, non-delivery controls and negated actions never get a destination slot',()=>{
  for(const text of [
    'Select the language shown on screen.','Click Save','Open the post editor','Set upload speed to 5',
    'Upload completed','Change the email address','Send to back','Post-processing settings',
    'Disable automatic upload','Do not send the report','Set the output folder','Select the room',
    'Change the audio channel','Email: ops@example.org','Set the webhook URL','Room: Team Ops',
    '设置界面语言','点击保存','切换声道','输入收件人地址','不要发送报告','修改发布时间','查看发布历史','设置上传速度',
    '启用消息推送','设置推送开关','滚动到上传区域','修改发送地址','查看上传进度','No need to send the report','Send to desktop'
  ]){
    assert.equal(isDelivery(text),false,text);
    const r=review(['Room: Team Ops\nButtons: Send'],text);
    assert.equal(r.workflow.steps[0].confirmationGate,undefined,text);
    assert.equal(slots(r).length,0,text);
    valid(r);
  }
});

test('a cited assistant exercise cannot turn a recorded room into an approved action',()=>{
  const result=bindDestinations({...review(['Room: Team Ops'],'Open the draft.'),
    hostReview:[{kind:'exercise',text:'Send the report.',refs:['F1']}]});
  valid(result);
  assert.equal(result.hostReview[0].requiresConfirmation,true);
  assert.match(renderSkill(result),/\*\*Exercise\*\* \*\*STOP\*\*/);
  assert.equal(result.parameters[0].required,true);
});

test('stdio MCP carries required parameters through both the learning shortcut and text compilation',()=>{
  const requests=[
    ['learn_tutorial',{source:clip(report),kind:'text',mode:'host',practice:true}],
    ['compile_transcript_to_skill',{text:report,briefOnly:true}],
    ['compile_transcript_to_skill',{text:report}],
    ['compile_transcript_to_skill',{text:report,confirmed:true}]
  ];
  const input=requests.map(([name,args],i)=>JSON.stringify({jsonrpc:'2.0',id:i+1,
    method:'tools/call',params:{name,arguments:args}})).join('\n')+'\n';
  const run=spawnSync(process.execPath,['bin/video2skill-mcp.mjs'],{
    input,encoding:'utf8',windowsHide:true,timeout:15000
  });
  assert.equal(run.status,0,run.stderr);
  const replies=run.stdout.trim().split('\n').map(line=>JSON.parse(line).result);
  const [learned,brief,full]=replies.slice(0,3).map(r=>JSON.parse(r.content[0].text));
  for(const response of [learned,brief,full]){
    assert.equal(response.risk,'high');
    assert.equal(response.parameters[0].required,true);
    assert.equal(response.parameters[0].kind,'destination');
  }
  assert.equal(learned.practice.status,'blocked');
  assert.equal(brief.brief.evidence[0].confirmationGate.status,'missing');
  assert.equal(full.steps[0].confirmationGate.policy,'confirm-or-stop');
  assert.match(full.skill,/\*\*STOP\*\*/);
  assert.deepEqual(full.highRiskCommands,[]);
  assert.ok(replies[3].isError);
});

test('a second delivery keeps a separate slot when both model actions cite the same source',()=>{
  const output=JSON.stringify({goal:'Delivery',steps:[
    {text:'Send the report',refs:['S1']},{text:'Upload a copy',refs:['S1']}
  ]});
  const result=review(['Room: Team Ops'],report,output);
  valid(result);
  const names=result.workflow.steps.map(s=>s.confirmationGate.parameter);
  assert.equal(new Set(names).size,2);
  assert.deepEqual(slots(result).map(p=>p.name),names);
});

test('disagreement between OCR and model remains visible without selecting either target',async()=>{
  const images=[image(8.333)];
  const source=prepareReview(compileTranscript(clip(report)),{segmentSeconds:30},images);
  const prepared=await analyzeVisuals(source,images,{decode:async()=>Buffer.alloc(96*96*3,44),
    ocr:async()=>({warnings:[],readings:[{engine:'test',text:'Room: A'}]})});
  const r=await reason(prepared,images,{},async q=>q.images.length ? JSON.stringify({F1:'Room: B'}) : step(report));
  valid(r);
  const gate=r.workflow.steps[0].confirmationGate;
  assert.equal(gate.status,'ambiguous');
  assert.equal(gate.observedValue,null);
  assert.deepEqual(gate.evidenceRefs,['F1']);
  assert.equal(r.workflow.steps[0].requiresConfirmation,true);
  assert.equal(r.visualEvidence[0].ocr.text,'Room: A');
  assert.equal(r.visualEvidence[0].observation,'Room: B');
});
