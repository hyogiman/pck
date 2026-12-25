"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {beginWork,saveWork}=require("./between-work");

const docs = new Map();
const ref = path => ({
  collection:name=>({doc:id=>ref(path+"/"+name+"/"+id)}),
  get:async()=>({exists:docs.has(path),data:()=>docs.get(path)}),
  set:async patch=>{
    const data={...docs.get(path)};
    for(const [key,value] of Object.entries(patch)){
      data[key]=value?.operand!==undefined ? (data[key]||0)+value.operand : value;
    }
    docs.set(path,data);
  }
});
let tail=Promise.resolve();
const db={...ref(""),runTransaction(fn){
  const result=tail.then(()=>fn({get:r=>r.get(),set:(r,data)=>r.set(data)}));
  tail=result.catch(()=>{});
  return result;
}};
const base="/users/demo/";
const queue=ref(base+"aiBetweenThoughtsCurations/currentV2");

test("expired work does not retry on load or status, late writers cannot replace a newer queue",async()=>{
  const q=ref("expired");
  const a=await beginWork(db,q,"load",undefined,100);
  for(const action of ["status","load"]){
    const read=await beginWork(db,q,action,undefined,700000);
    assert.equal(read.failed,true);
    assert.ok(!read.work);
  }
  const b=await beginWork(db,q,"new-batch",a.version,700010);
  assert.ok(b.work);
  assert.equal(await saveWork(db,q,a.work,{text:"stale"},"done"),false);
  assert.equal(await saveWork(db,q,b.work,{text:"current"},"done"),true);
});

test("real handler serializes devices, replays after timeout and keeps verified pairs on failure",async t=>{
  t.mock.method(require("firebase-admin/firestore"),"getFirestore",()=>db);
  docs.set(base+"settings/private",{betweenThoughtsEnabled:true});
  const ids=["a","b","c","d"];
  for(const id of ids)docs.set(base+"fragments/"+id,{thought:"test"});
  const usage={inputTokens:9,outputTokens:1,totalTokens:10};
  let scouts=0,questions=0,fail=false;
  const pairs=[{fragmentIds:["a","b"]},{fragmentIds:["c","d"]}];
  t.mock.method(require("./between-v2-scout-pipeline"),"runScoutPipeline",async()=>{
    scouts++;
    return {ok:true,aiCalls:1,usage:{total:usage},acceptedPairs:pairs};
  });
  t.mock.method(require("./between-v2-original-pair-verifier"),"verifyOriginalPairs",async(_user,rows)=>
    ({ok:true,aiCalls:1,usage,acceptedPairs:rows}));
  t.mock.method(require("./between-v2-preview").betweenThoughtsPreviewV2,"run",async()=>{
    questions++;
    if(fail)throw Error("interrupted");
    return {ok:true,decision:"speak",question:"test?",usage:{generation:usage,total:usage}};
  });
  const fn=require("./between-v2-curation").betweenThoughtsCurateV2;
  const run=(action,queueVersion)=>fn.run({auth:{uid:"demo"},data:{action,candidateIds:ids,queueVersion}});
  const initial=await run("status");
  assert.equal(scouts,0);
  const batch=()=>run("new-batch",initial.queueVersion);
  const [first,second,refresh]=await Promise.all([batch(),batch(),run("load")]);
  assert.equal(second.pending,true);
  assert.equal(refresh.pending,true);
  assert.equal(first.pendingCount,1);
  assert.equal((await batch()).item.question,"test?");
  assert.equal((await run("new-batch")).cached,true);
  assert.equal((await run("status")).queueVersion,first.queueVersion);
  assert.equal(scouts,1);
  assert.equal(questions,1);
  const next=await run("next",first.queueVersion);
  assert.equal(next.pendingCount,0);
  assert.equal((await run("next",first.queueVersion)).item.question,"test?");
  assert.equal(questions,2);
  const usageDoc=docs.get(base+"aiUsage/"+require("./between-v2-curation").koreaDateKey());
  assert.equal(usageDoc.betweenThoughtsV2TotalTokens,40);
  assert.equal(usageDoc.betweenThoughtsV2CurationAttempts,1);
  docs.delete(base+"aiBetweenThoughtsCurations/currentV2");
  const upgraded=await run("load");
  assert.equal(upgraded.previousFailed,true);
  assert.equal(scouts,1);
  docs.delete(base+"aiBetweenThoughtsCurations/currentV2");
  docs.delete(base+"aiUsage/"+require("./between-v2-curation").koreaDateKey());
  fail=true;
  await assert.rejects(run("load"),/interrupted/);
  const recovered=await run("load");
  assert.equal(recovered.pendingCount,2);
  assert.equal(recovered.previousFailed,true);
  assert.equal((await queue.get()).data().work.status,"failed");
  assert.equal(scouts,2);
  assert.equal(questions,3);
});
