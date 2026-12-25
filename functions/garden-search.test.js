"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {handle,note,monday,verify}=require("./garden-search");
const now=Date.parse("2026-12-24T16:00:00Z");
const docs=["먼저 책을 많이 읽기로 했다.","쪽수를 세다 보니 즐겁지 않았다.","천천히 한 문장에 집중하기로 했다."].map((thought,i)=>({
  id:String(i),data:()=>({createdAt:new Date(now-(2-i)*10*86400000).toISOString(),thought,
    embeddingModel:"text-embedding-3-small",embedding:{toArray:()=>[0.5,0.2]},vectorDistance:0.18})
}));
const answer={title:"독서의 기준",change:"쪽수에서 한 문장으로 관심이 옮겨갔습니다.",
  evidence:docs.map((doc,position)=>({position,quote:doc.data().thought}))};
function fixture(active=true){
  const state={active,calls:0,embeds:0,usage:[],docs:docs.slice()};
  const settings={get:async()=>({data:()=>({gardenSearchEnabled:state.active})})};
  const cache={get:async()=>({data:()=>state.saved}),set:value=>{state.saved=value}};
  const fragments={
    orderBy:()=>({limit:()=>({get:async()=>({docs:state.docs.slice().reverse()})})}),
    findNearest:()=>({get:async()=>({docs:state.docs})})
  };
  const user={collection:name=>name==="fragments"?fragments:{doc:()=>({
    settings,gardenDiscovery:cache,aiUsage:{set:v=>state.usage.push(v)}
  })[name]}};
  let queue=Promise.resolve();
  const db={collection:()=>({doc:id=>{assert.equal(id,"a");return user}}),
    runTransaction:fn=>queue=queue.then(()=>fn({get:r=>r.get(),set:(r,d)=>r.set(d)}))};
  state.run=(action="gardenSeason",query="책",when=now)=>handle({
    request:{auth:{uid:"a"},data:{action,query}},db,now:when,
    embed:async q=>{assert.deepEqual(q,[query]);state.embeds++;return {vectors:[[0.5,0.2]],totalTokens:3}},
    send:async(url,opts)=>{
      state.calls++;
      if(state.fail)throw Error("timeout");
      const body=JSON.parse(opts.body);
      assert.equal(body.model,"gpt-6.2-sol");assert.equal(body.store,false);
      return {ok:true,json:async()=>({status:"completed",output:[{content:[{type:"output_text",text:JSON.stringify(answer)}]}]})};
    }
  });
  return state;
}
test("single off setting disables both routes and suppresses cached reports",async()=>{
  const f=fixture(false);
  for(const action of ["gardenSeason","gardenSearch"])assert.equal((await f.run(action)).disabled,true);
  assert.equal(f.embeds+f.calls,0);
  f.active=true;await f.run();f.active=false;
  assert.deepEqual(await f.run(),{disabled:true});f.active=true;
  assert.equal((await f.run()).status,"ready");assert.equal(f.calls,1);
});
test("search embeds just one query and excludes deleted and distant hits",async()=>{
  const f=fixture();
  f.docs.push({id:"trash",data:()=>({deletedAt:"today",vectorDistance:0.1})},
    {id:"far",data:()=>({vectorDistance:0.88})});
  const res=await f.run("gardenSearch","내가 읽는 방식을 바꿨던 때");
  assert.deepEqual(res.items,docs.map(d=>({id:d.id})));
  assert.equal(f.calls,0);assert.equal(f.embeds,1);assert.equal(f.usage.length,1);
  await assert.rejects(f.run("gardenSearch"," "));
  await assert.rejects(f.run("gardenSearch","가".repeat(501)));
  assert.equal(f.embeds,1);
});
test("one paid run across simultaneous devices, with chronological quotes",async()=>{
  const f=fixture();
  await Promise.all([f.run(),f.run(),f.run()]);
  assert.equal(f.calls,1);
  const report=(await f.run()).report;
  assert.deepEqual(report.evidence.map(e=>e.day),["2026-12-05","2026-12-15","2026-12-25"]);
  assert.equal((await f.run("gardenSeason","",now+7*86400000)).status,"empty");
  assert.equal(f.calls,1);
});
test("insufficient history and existing thread do not trigger inference",async()=>{
  const f=fixture();f.docs=f.docs.slice(1);assert.equal((await f.run()).status,"empty");assert.equal(f.calls,0);
  const g=fixture();g.docs=g.docs.map(d=>({...d,data:()=>({...d.data(),threadIds:["books"]})}));
  assert.equal((await g.run()).status,"empty");assert.equal(g.calls,0);
});
test("KST Monday boundary, invalid quotes, unknown dates and repeat reports",()=>{
  assert.equal(monday(Date.parse("2026-12-27T14:59:59Z")),"2026-12-21");
  assert.equal(monday(Date.parse("2026-12-27T15:00:00Z")),"2026-12-28");
  assert.equal(note("missing",{thought:"작성 시각을 알 수 없습니다."}),null);
  const rows=docs.map(d=>note(d.id,d.data()));
  assert.equal(verify(answer,rows,["0","2"],now),null);
  const wrong=structuredClone(answer);wrong.evidence[1].quote="원문에 없는 인용문";
  assert.equal(verify(wrong,rows,[],now),null);
});
test("no silent retry of a failed generation and no anonymous access",async()=>{
  const f=fixture();f.fail=true;await f.run();await f.run();assert.equal(f.calls,1);
  await assert.rejects(handle({request:{auth:{uid:"a",token:{firebase:{sign_in_provider:"anonymous"}}}}}));
});
