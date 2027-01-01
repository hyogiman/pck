
"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const inbox=require("./blooming-inbox");
const depth=require("./blooming-depth");
const {QUESTION_SCORE_FIELDS}=require("./ai-v2-core");
const day=86400000;
const iso=n=>new Date(n).toISOString();
const now=Date.now();
const original={id:"note",createdAt:iso(now-10*day),sourceId:"book",thought:"계획한 분량을 채우려고 다시 읽고 싶던 문장을 지나쳤다. 정한 만큼 읽으면 뿌듯한데 왜 아쉬울까."};
const later={id:"later",createdAt:iso(now-10*day+300000),sourceId:"book",thought:"총 분량보다 오래 기억하고 싶은 장면이 있는 날에 더 좋았다."};
const question="다시 읽고 싶던 문장을 지나친 날, 무엇을 기준으로 잘 읽었다고 느끼셨어요?";
const candidate={question,mode:"inquiry",evidence:{primary:"다시 읽고 싶던 문장"},
  scores:Object.fromEntries(QUESTION_SCORE_FIELDS.map(k=>[k,5]))};
const generation={decision:"speak",reopenValue:"worth_reopening",candidates:[candidate]};
const acceptance={choice:0,anchor:candidate.evidence.primary,core:true,grounded:true,stillOpen:true,nonLeading:true,plainKorean:true,newInsight:true};

test("rolling seven days, including prior three-per-week accounts",()=>{
  const shown=[1,3,6].map(n=>({shownAt:iso(now-n*day)}));
  assert.equal(inbox.availableAt(shown,now),now+4*day);
  assert.equal(inbox.availableAt(shown,now+4*day),0);
  assert.equal(inbox.availableAt(shown.slice(0,1),now),0);
});
test("chronology, safe followups and independent rejection",()=>{
  const list=depth.followups(original,[later,{...later,id:"hidden",deletedAt:"yes"},{...later,id:"earlier",createdAt:iso(now-15*day)},
    {...later,id:"missing",createdAt:null},{...later,id:"elsewhere",sourceId:"other"}],now);
  assert.equal(list.length,1);
  assert.ok(list[0].createdKst.endsWith("+09:00"));
  const valid=depth.shortlist(generation,original.thought);
  assert.equal(depth.approved(acceptance,valid,original.thought).question,question);
  for(const field of ["stillOpen","grounded","core","nonLeading","plainKorean","newInsight"]){
    assert.equal(depth.approved({...acceptance,[field]:false},valid,original.thought),null);
  }
  assert.equal(depth.approved({...acceptance,anchor:"근거에 없는 구절"},valid,original.thought),null);
  const weak={...candidate,question:"나중에 그 순간이 기쁘게 남아 있다면 그때도 즐거웠다고 말할 수 있을까요?"};
  assert.deepEqual(depth.shortlist({...generation,candidates:[weak]},original.thought),[]);
});

test("end-to-end metered preparation, claim, archive, legacy recovery, expiry and atomic answer",async t=>{
  const docs=new Map();
  const root="users/demo/",art=root+"aiArtifacts/blooming-v2",f=root+"fragments/";
  const legacy={artifactId:"old",sourceFragmentId:"later",shownAt:iso(now-15*day)};
  docs.set(art,{shownHistory:[legacy,{...legacy,artifactId:"expired",question:"gone",shownAt:iso(now-30*day)}]});
  docs.set(f+"note",original);docs.set(f+"later",later);
  const snap=path=>({id:path.split("/").pop(),exists:docs.has(path),data:()=>structuredClone(docs.get(path))});
  const ref=path=>({path,get:async()=>snap(path),set:async d=>docs.set(path,{...docs.get(path),...d}),
    collection:name=>({doc:id=>ref((path?path+"/":"")+name+"/"+id),orderBy:()=>({limit:()=>({get:async()=>({docs:[snap(f+"note"),snap(f+"later")]})})})})});
  let last=Promise.resolve();
  const db={...ref(""),runTransaction(fn){
    const result=last.then(()=>fn({
      get:r=>r.get(),set:(r,d)=>r.set(d),create:(r,d)=>{assert.ok(!docs.has(r.path));docs.set(r.path,d);}
    }));
    last=result.catch(()=>{});
    return result;
  }};
  t.mock.method(require("firebase-admin/firestore"),"getFirestore",()=>db);
  const calls=[],requests=[];
  process.env.OPENAI_API_KEY="mock";
  t.mock.method(global,"fetch",async(_,opts)=>{
    const body=JSON.parse(opts.body),payload=JSON.parse(body.input[1].content);
    requests.push([body.text.format.name,body.reasoning.effort]);
    calls.push(payload);
    const answer=[{decision:"candidate",chosenFragmentId:"note",confidence:98},generation,acceptance][calls.length-1];
    return {ok:true,text:async()=>JSON.stringify({output_text:JSON.stringify(answer),usage:{input_tokens:25,output_tokens:10,total_tokens:35}})};
  });
  const api=require("./blooming-v2-metered");
  const exec=(method,data={})=>api["bloomingInterview"+method+"V2"].run({auth:{uid:"demo"},data});
  const mark=data=>exec("MarkShown",data);
  const list=async()=> (await mark({action:"inbox"})).items;
  const offer=()=>exec("Prepare",{action:"offer"});
  assert.equal((await exec("Prepare")).status,"waiting");
  assert.equal((await exec("Prepare",{action:"start"})).status,"waiting");
  const invitation=await offer();
  assert.equal(invitation.status,"invited");
  assert.equal((await offer()).status,"waiting");
  const accept={action:"start",invitationId:invitation.invitationId};
  assert.equal((await exec("Prepare",{...accept,invitationId:"wrong"})).status,"waiting");
  const state=docs.get(art);
  state.invitationExpiresAt=iso(now-1);
  assert.equal((await exec("Prepare",accept)).status,"waiting");
  state.invitationExpiresAt=invitation.expiresAt;
  state.generationStarts=[iso(now-day),iso(now-5*day)];
  assert.equal((await exec("Prepare",accept)).status,"waiting");
  state.generationStarts=[];
  docs.set(root+"settings/private",{bloomingInterviewEnabled:false});
  assert.equal((await exec("Prepare",accept)).status,"waiting");
  docs.delete(root+"settings/private");
  assert.equal(calls.length,0);
  assert.deepEqual((await list()).map(x=>x.artifactId),["old"]);
  const [ready,duplicate]=await Promise.all([exec("Prepare",accept),exec("Prepare",accept)]);
  assert.ok(["preparing","ready"].includes(duplicate.status));
  assert.equal(docs.get(art).generationStarts.length,1);
  assert.equal(ready.status,"ready");
  assert.equal(calls.length,3);
  assert.deepEqual(requests,[
    ["thought_garden_blooming_v2_scout","medium"],
    ["thought_garden_blooming_v2_final","high"],
    ["blooming_independent_review","medium"]
  ]);
  assert.equal(ready.ready.reasoningEffort,"high");
  assert.equal(docs.get(art).ready.reasoningEffort,"high");
  assert.equal(calls[1].later[0].thought,later.thought);
  assert.deepEqual(calls[2].questions,[question]);
  assert.ok(!JSON.stringify(calls[2]).includes("scores"));
  const meter=[...docs.entries()].find(([key])=>key.startsWith(root+"aiUsage/"))[1];
  assert.equal(meter.bloomingV2TerraCalls.operand,2);
  assert.equal(meter.bloomingV2TerraInputTokens.operand,50);
  const artifactId=ready.ready.id;
  // Do not spend more tokens replacing an interview prepared before the upgrade.
  docs.get(art).ready.reasoningEffort="medium";
  const cached=await offer();
  assert.equal(cached.ready.id,artifactId);
  assert.equal(cached.ready.reasoningEffort,"medium");
  assert.equal(calls.length,3);
  assert.equal((await exec("Claim",{artifactId})).status,"waiting");
  const {claimToken}=await exec("Claim",{artifactId,foreground:true});
  assert.equal((await exec("Claim",{artifactId,foreground:true})).status,"busy");
  assert.equal((await mark({artifactId,claimToken})).status,"unconfirmed");
  assert.deepEqual((await list()).map(x=>x.artifactId),["old"]);
  assert.equal((await mark({artifactId,claimToken,viewed:true})).status,"shown");
  assert.equal((await mark({artifactId,claimToken,viewed:true})).status,"already-shown");
  assert.equal((await list()).length,2);
  assert.equal((await list())[0].question,question);
  assert.equal((await mark({action:"restore",artifactId:"expired",text:"x"})).status,"expired");
  const saved=await mark({action:"restore",artifactId:"old",text:"an older question?"});
  assert.equal(saved.item.expiresAt,iso(now+15*day));
  assert.equal((await mark({action:"restore",artifactId:"old",text:"replacement?"})).item.question,"an older question?");
  const send=()=>mark({action:"answer",artifactId,text:"남겨 둔 문장"});
  assert.deepEqual((await Promise.all([send(),send()])).map(x=>x.status),["saved","answered"]);
  assert.equal((await list()).length,1);
  assert.equal(docs.get(art).shownHistory.length,2);
  const answers=[...docs.values()].filter(x=>x.bloomingInterviewArtifactId);
  assert.equal(answers.length,1);
  assert.deepEqual(answers[0].continuedFrom,["note"]);
  assert.equal(answers[0].bloomingInterviewQuestion,question);
  docs.get(art).nextPrepareAfter="";
  docs.get(art).shownHistory[1].shownAt=iso(now-day);
  docs.get(art).nextInvitationAt="";
  assert.equal((await offer()).status,"waiting");
  docs.get(art).shownHistory[1].shownAt=iso(now-8*day);
  docs.get(art).invitationTimes=[iso(now-day),iso(now-6*day)];
  assert.equal((await offer()).status,"waiting");
  assert.equal((await exec("Prepare",accept)).status,"waiting");
  assert.equal(calls.length,3);
  await assert.rejects(api.bloomingInterviewMarkShownV2.run({data:{action:"inbox"}}));
});
