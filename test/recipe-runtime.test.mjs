import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {compileTranscript,renderSkill,prepareReview,applyReview,verifyRecipe,createRecipeActionRuntime} from '../src/index.mjs';

function tutorial(...rooms) {
  const input=prepareReview(compileTranscript('Send the report.'),{segmentSeconds:60},
    rooms.map((room,i)=>({timestampSec:8.333+i})));
  input.visualEvidence.forEach((f,i)=>{f.observation='Room: '+rooms[i];});
  return applyReview(input,JSON.stringify({goal:'Review',steps:[{text:'Send the report.',refs:['S1']}]}));
}

function fixture() {
  const recipe=tutorial('Old selection');
  const entry={actionId:'host-job-01',slot:recipe.parameters[0].name,operation:'send'};
  const current={
    kind:'tutorial',operation:'send',slot:entry.slot,accountId:'account',destinationId:'room-2',
    destinationName:'Reviewed target',bindingId:'v4',conversationId:'thread',sessionId:'session',
    member:true,authorized:true,payload:'Current report'
  };
  const records=[];
  const adapter={
    resolve:()=>({...current}),
    commitIfCurrent:action=>{records.push(action);return true;}
  };
  const options={recipe,registrations:[entry],adapter};
  return {recipe,entry,current,records,options};
}

test('the tutorial describes requirements without carrying any live permission',()=>{
  const {recipe}=fixture();
  assert.ok(verifyRecipe(recipe).ok);
  assert.equal(recipe.runtimePolicy.singleUse,true);
  assert.equal(recipe.runtimePolicy.confirmation,'per-action');
  assert.equal(recipe.runtimePolicy.onUnavailable,'stop');
  assert.match(renderSkill(recipe),/Runtime check required/);
  assert.doesNotMatch(JSON.stringify(recipe.runtimePolicy),/Old selection|room-2/);
  assert.equal(compileTranscript('Choose English.').runtimePolicy,undefined);
  for(const change of [{singleUse:false},{confirmed:true},{confirmation:'auto'},{bind:['destinationName']}]) {
    const altered={...recipe,runtimePolicy:{...recipe.runtimePolicy,...change}};
    assert.equal(verifyRecipe(altered).ok,false);
    assert.throws(()=>createRecipeActionRuntime({recipe:altered,registrations:[]}),/Verify/);
  }
});

test('registered actions bind the live slot only and never copy the historical selection',async()=>{
  for(const legacy of [false,true]) {
    const {recipe,options,entry,records}=fixture();
    if(legacy) delete recipe.runtimePolicy;
    const runtime=createRecipeActionRuntime(options);
    const {tools}=runtime;
    const job=await tools.prepare_action({actionId:entry.actionId});
    assert.equal(job.status,'pending');
    assert.equal(job.preview.destinationName,'Reviewed target');
    assert.doesNotMatch(JSON.stringify(job),/Old selection|Current report/);
    const input={requestId:job.requestId};
    assert.equal((await tools.consume_authorization(input)).status,'blocked');
    assert.equal((await runtime.inspect(job.requestId)).payload,'Current report');
    assert.equal((await runtime.approve(job.requestId)).status,'ready');
    assert.equal((await tools.validate_action(input)).status,'ready');
    assert.equal((await tools.consume_authorization(input)).status,'consumed');
    assert.equal((await tools.consume_authorization(input)).status,'blocked');
    assert.equal(records.length,1);
    assert.equal(records[0].destinationId,'room-2');
    assert.equal(records[0].slot,entry.slot);
  }
});

test('unknown, disputed and unregistered actions fail closed, including a missing adapter',async()=>{
  const {options,entry}=fixture();
  for(const registrations of [[{...entry,slot:'OTHER'}],[entry,entry],[{...entry,confirmed:true}],
    [entry,{...entry,actionId:'alternate'}],[{...entry,operation:'run'}]]) {
    assert.throws(()=>createRecipeActionRuntime({...options,registrations}),/register/i);
  }
  for(const r of [tutorial('A','B'),tutorial('A or B')])
    assert.throws(()=>createRecipeActionRuntime({...options,recipe:r}),/ambiguous/);
  for(const replacement of [{registrations:[]},{adapter:undefined},{adapter:{resolve:options.adapter.resolve}}]){
    const {tools}=createRecipeActionRuntime({...options,...replacement});
    assert.equal((await tools.prepare_action({actionId:entry.actionId})).status,'blocked');
  }
});

test('a tutorial cannot be downgraded to a routine reply or rebound to another operation or slot',async()=>{
  const {options,entry,current,records}=fixture();
  const runtime=createRecipeActionRuntime(options);
  const request={actionId:entry.actionId};
  for(const change of [{kind:'reply',operation:'reply',replyTo:'msg',replyBound:true},{operation:'upload'},
    {slot:'DELIVERY_DESTINATION_S2'},{kind:'delivery'},{authorized:false}]) {
    const original={...current};
    Object.assign(current,change);
    assert.equal((await runtime.tools.prepare_action(request)).status,'blocked');
    for(const key of Object.keys(change)) delete current[key];
    Object.assign(current,original);
  }
  const job=await runtime.tools.prepare_action(request);
  await runtime.approve(job.requestId);
  entry.slot='DELIVERY_DESTINATION_S2';
  current.slot=entry.slot;
  assert.equal((await runtime.tools.consume_authorization({requestId:job.requestId})).status,'blocked');
  assert.equal(records.length,0);
  const other=fixture();
  other.entry.operation=other.current.operation='reply';
  Object.assign(other.current,{replyBound:true,replyTo:'message'});
  const {tools}=createRecipeActionRuntime(other.options);
  assert.equal((await tools.prepare_action({actionId:other.entry.actionId})).status,'pending');
});

test('the standalone review example rejects piped approval and the CLI demo is offline',()=>{
  const run=spawnSync(process.execPath,['examples/action-host.mjs'],{
    input:'room-37\n',encoding:'utf8',windowsHide:true,timeout:10000
  });
  assert.equal(run.status,0,run.stderr);
  assert.deepEqual(JSON.parse(run.stdout.trim().split('\n').at(-1)),{simulation:true,status:'blocked',commits:0});
  const demo=spawnSync(process.execPath,['bin/video2skill.mjs','authorization-demo'],{encoding:'utf8',windowsHide:true,timeout:10000});
  assert.equal(demo.status,0,demo.stderr);
  const report=JSON.parse(demo.stdout);
  assert.ok(report.ok && report.simulation && report.scenarios.length>=20);
});

test('a registration cannot supply getters in place of trusted data', async()=>{
  const {entry,options}=fixture();
  let reads=0;
  const bad={...entry,get actionId(){reads++;return entry.actionId;}};
  assert.throws(()=>createRecipeActionRuntime({...options,registrations:[bad]}),/register/i);
  options.adapter.resolve=()=>({get kind(){reads++;return 'tutorial';}});
  const runtime=createRecipeActionRuntime(options);
  assert.equal((await runtime.tools.prepare_action({actionId:entry.actionId})).status,'blocked');
  assert.equal(reads,0);
});
