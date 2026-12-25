"use strict";
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");
const { MODEL_ROUTES, validateQuestionCandidate, QUESTION_SCORE_FIELDS } = require("./ai-v2-core");
const { buildStudioPlannerInput } = require("./studio-gardener-v2-planner");
const { buildStudioGeneratorInput } = require("./studio-gardener-v2-generator");
const { summarizeStudioV2Usage } = require("./studio-gardener-v2-usage");
const { rankLinks, sample } = require("./sol-links");
const sol = "gpt-6.2-sol";
const read = path => readFileSync(require.resolve(path), "utf8");
const html = read("../index.html");
const app = html.split("<script>")[1].split("</script>")[0];
new vm.Script(app);
new vm.Script(read("../storage-fix.js"));
const tags = vm.runInNewContext(app.slice(app.indexOf("function thoughtTopics("),app.indexOf("function updateThoughtTopics(")) + ";thoughtTopics");
assert.equal(tags({aiIndex:{literal:{topics:["계획","#계획","시간"]}}}).join(" "), "#계획 #시간");
assert.ok(app.includes("partnerId:b.id"));
assert.ok(app.includes("...thoughtTopics(f)"));
for (const route of ["index","discovery","speaking"]) assert.equal(MODEL_ROUTES[route], sol);

const context = { currentDraft: "처음에는 " + "가".repeat(9200) + "마지막에 생각을 바꿨다.",
  referenceMaterials: [{id:"m", thought:"자료 속 문장"}], threadTitle:"시작", threadQuestion:"언제?" };
const plan = buildStudioPlannerInput(context);
const generated = buildStudioGeneratorInput({context, plan:{mode:"deepen"}});
assert.match(plan.currentDraft, /마지막에 생각을 바꿨다/);
assert.equal(generated.currentDraft, plan.currentDraft);
assert.equal(generated.referenceMaterials[0].thought, "자료 속 문장");
assert.equal(generated.thread.question, "언제?");
const bad = validateQuestionCandidate({
  question:"“너무 늦었다”는 생각은 어디에서 왔나요?", evidence:{primary:"시간을 확인했다"},
  scores:Object.fromEntries(QUESTION_SCORE_FIELDS.map(k => [k,5]))
}, {mode:"blooming",sources:{primary:"시간을 확인했다."}});
assert.ok(bad.reasons.includes("unverified-quote"));
const mixed = summarizeStudioV2Usage({studioV2PlannerInputTokens:2000, studioV2PlannerSolInputTokens:1000,
  studioV2PlannerCachedInputTokens:100, studioV2PlannerSolCachedInputTokens:100,
  studioV2PlannerOutputTokens:200, studioV2PlannerSolOutputTokens:200});
assert.ok(Math.abs(mixed.generationEstimatedCostUsd - 0.00401) < 1e-10);

async function checkLinks() {
  const docs = new Map();
  let calls = 0;
  const user = {collection:c=>({doc:d=>({get:async()=>({data:()=>docs.get(c+d)}), set:async v=>docs.set(c+d,v)})})};
  const args = {user, date:"day", key:["a","b"], anchors:[sample({thought:"긴 산책을 했다"}),sample({thought:"마음을 정리했다"})],
    rows:["다른 사진을 봤다","다시 걷고 싶다"].map((thought,i)=>({item:{id:i},sample:sample({thought})})),
    fetchImpl:async (url, options)=>{
      calls++;
      const body=JSON.parse(options.body);
      assert.equal(body.model,sol);
      assert.equal(body.store,false);
      assert.equal(JSON.parse(body.input[1].content).anchors.length,2);
      const good={position:1,anchor:"긴 산책을",candidate:"다시 걷고"};
      const links=[good,good,{...good,position:0},{...good,position:100}];
      return {ok:true,json:async()=>({status:"completed",output:[{content:[{type:"output_text",text:JSON.stringify({links})}]}]})};
    }};
  assert.equal((await rankLinks({...args,anonymous:true})).ranked,false);
  assert.equal(calls,0);
  assert.deepEqual((await rankLinks(args)).items,[{id:1}]);
  assert.deepEqual((await rankLinks(args)).items,[{id:1}]);
  assert.equal(calls,1);
  assert.ok(!JSON.stringify([...docs]).includes("긴 산책"));
  args.anchors[0].thought="변경된 기록";
  assert.deepEqual((await rankLinks(args)).items,[]);
  assert.equal(calls,2);
  const fallback=await rankLinks({...args,key:"error",fetchImpl:async()=>{throw new Error("offline")}});
  assert.equal(fallback.ranked,false);
  assert.equal(fallback.items.length,2);
}

async function checkIndex() {
  // Test the production parser without exporting a new Firebase callable.
  const source=read("./index.js");
  assert.ok(!source.includes("chat/completions"));
  const fixture={id:"one",thought:"아침에 산책을 했다", images:[{url:"https://example.invalid/sample.jpg"}]};
  const output={indexes:[{id:"one",literal:{summary:"산책",topics:["산책","#산책"],keyPhrases:["아침에 산책","없는 말"]},
    authorPerspective:{},innerDynamics:{},uncertainty:{}}]};
  let request;
  const mock=async (url,opts)=>{
    request=JSON.parse(opts.body);
    return {ok:true,json:async()=>({status:"completed",usage:{input_tokens:111,output_tokens:22},
      output:[{type:"reasoning"},{type:"message",content:[{type:"output_text", text:JSON.stringify(output)}]}]})};
  };
  const index = new Function("require","exports","fetch",source+"\nreturn requestThoughtIndexes;")(require,{},mock);
  const res=await index([fixture]);
  assert.equal(request.model,sol);
  assert.equal(request.text.format.type,"json_schema");
  assert.equal(request.input[1].content.find(p=>p.type==="input_image").image_url,fixture.images[0].url);
  assert.equal(res.inputTokens,111);
  assert.deepEqual(res.indexes[0].index.literal.topics,["산책"]);
  assert.deepEqual(res.indexes[0].index.literal.keyPhrases,["아침에 산책"]);
}
process.env.OPENAI_API_KEY="synthetic-test-only";
Promise.all([checkLinks(),checkIndex()]).then(()=>console.log("SOL_MIGRATION_TEST_PASS")).catch(error=>{
  console.error(error);
  process.exitCode=1;
});
