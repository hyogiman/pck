"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(__dirname + "/index.js", "utf8");
const html = fs.readFileSync(__dirname + "/../index.html", "utf8");
const script = html.split("<script>")[1].split("</script>")[0];
new vm.Script(script);

const names = ["usage_date","currency","service_name","sku_name","gross_cost","credits","net_cost"];
const page = (value, extra={}) => ({
  jobComplete:true, jobReference:{jobId:"job",location:"asia-northeast3"},
  schema:{fields:names.map(name=>({name}))},totalRows:"1",
  rows:[{f:["2026-12-10","USD","Service","SKU",value,"-1",String(Number(value)-1)].map(v=>({v}))}],
  ...extra,
});
function server(fetch) {
  const mocked = name => name==="firebase-functions" ? {logger:{warn(){},info(){},error(){}}} :
    name==="firebase-functions/params" ? {defineString:k=>({value:()=>({
      COST_DASHBOARD_ALLOWED_EMAIL:"owner@example.org", GCP_BILLING_EXPORT_TABLE:"demo.dataset.table",
      GCP_BILLING_EXPORT_LOCATION:"US"
    })[k]})} : require(name);
  return new Function("require","exports","fetch",source+
    '\n googleCloudAccessToken=async()=>"mock"; return {fn:exports.firebaseOfficialCost,runBigQuery};')(mocked,{},fetch);
}
const owner={auth:{uid:"sample",token:{email:"owner@example.org",email_verified:true}}};
const diagnostic=key=>error=>error.details?.diagnosticCode===key;

test("clears legacy secrets and checks owner before queries or cache",async()=>{
  let calls=0;
  const {fn}=server(async()=>{calls++;return Response.json(page("4"))});
  assert.deepEqual(fn.__endpoint.secretEnvironmentVariables,[]);
  await assert.rejects(fn.run({}),diagnostic("AUTH_REQUIRED"));
  assert.equal(calls,0);
  assert.equal((await fn.run(owner)).month.netCost,3);
  assert.equal((await fn.run(owner)).cached,true);
  await assert.rejects(fn.run({auth:{uid:"other",token:{email:"other@example.org"}}}),diagnostic("OWNER_NOT_ALLOWED"));
  assert.equal(calls,1);
});
test("polls job and reads all pages using resolved location",async()=>{
  const requests=[];
  const results=[{jobComplete:false,jobReference:{jobId:"job",location:"asia-northeast3"}},
    page("4",{totalRows:"2",pageToken:"a+b"}),page("7",{totalRows:"2",schema:undefined})];
  const {fn}=server(async url=>{requests.push(new URL(url));return Response.json(results.shift())});
  const data=await fn.run(owner);
  assert.equal(data.month.rowCount,2);
  assert.equal(data.month.netCost,9);
  assert.equal(requests.length,3);
  assert.equal(requests[2].searchParams.get("location"),"asia-northeast3");
  assert.equal(requests[2].searchParams.get("pageToken"),"a+b");
});
test("rejects partial or malformed results, distinguishes quota from permissions",async()=>{
  for(const [body,key,status=200] of [[page("1",{totalRows:"2"}),"BQ_RESULTS_INCOMPLETE"],
    [page("bad"),"BQ_INVALID_RESPONSE"],[{},"BQ_INVALID_RESPONSE"],
    [{error:{message:"quotaExceeded"}},"BQ_RATE_LIMITED",403],
    [{error:{message:"bigquery.jobs.create"}},"BQ_JOB_CREATE_DENIED",403]]){
    const {fn}=server(async()=>Response.json(body,{status}));
    await assert.rejects(fn.run(owner),e=>diagnostic(key)(e)&&e.details.stage==="query-start"&&!!e.details.runId);
  }
});
test("deadline aborts delayed network request",async()=>{
  let signal;
  const {runBigQuery}=server(async(url,opts)=>{signal=opts.signal;return new Promise(()=>{})});
  await assert.rejects(runBigQuery({projectId:"demo"},10),diagnostic("BQ_TIMEOUT"));
  assert.equal(signal.aborted,true);
});
function client(callFn) {
  const nodes={};
  const state={officialCost:{},firebase:{connected:true,user:{uid:"a"}}};
  const $=id=>nodes[id]??={disabled:false,textContent:"",innerHTML:""};
  const ctx=vm.createContext({$,state,console:{warn(){}},esc:String,humanSize:String,callFn,
    navigator:{onLine:true},setTimeout:fn=>fn()});
  vm.runInContext(script.slice(script.indexOf("function formatOfficialUsd"),script.indexOf("function renderApiSettings")),ctx);
  return ctx;
}
const success=()=>({ok:true,fetchedAt:new Date().toISOString(),currency:"USD",
  today:{grossCost:5,credits:-1,netCost:4},month:{grossCost:7,credits:-2,netCost:5}});
test("simultaneous auto/manual requests share one failure and reset controls",async()=>{
  let calls=0;
  const c=client(async name=>{if(name==="firebaseOfficialCost")calls++;throw {code:"functions/internal",message:"internal"}});
  await Promise.all([c.refreshFirebaseOfficialCost({force:false}),c.refreshAllOfficialCosts(),c.refreshFirebaseOfficialCost()]);
  assert.equal(calls,1);
  assert.equal(c.$("firebaseOfficialRefresh").textContent,"새로고침");
  assert.equal(c.$("firebaseOfficialRefresh").disabled,false);
  assert.equal(c.$("officialCostRefresh").textContent,"전체 새로고침");
  const body=c.$("firebaseOfficialCostBody").innerHTML;
  assert.match(body,/functions\/internal/);
  assert.doesNotMatch(body,/COST_UNKNOWN|unknown|\$0/);
});
test("transient errors retry once and separate old data, denied users see no cached data",async()=>{
  let calls=0;
  const c=client(async()=>{calls++;if(calls===1)return success();throw {code:calls<=3?"functions/unavailable":"functions/permission-denied"}});
  await c.refreshFirebaseOfficialCost();
  await c.refreshFirebaseOfficialCost();
  assert.equal(calls,3);
  assert.match(c.$("firebaseOfficialCostBody").innerHTML,/마지막 조회 결과/);
  assert.equal(c.state.officialCost.firebase,null);
  await c.refreshFirebaseOfficialCost();
  assert.equal(calls,4);
  assert.doesNotMatch(c.$("firebaseOfficialCostBody").innerHTML,/마지막 조회 결과|\$5/);
});
test("drops late responses on account change and treats empty exports separately from zero",async()=>{
  let resolve;
  const c=client(()=>new Promise(r=>{resolve=r}));
  const pending=c.refreshFirebaseOfficialCost();
  await Promise.resolve();
  c.resetOfficialCosts();
  resolve(success());
  await pending;
  assert.equal(c.state.officialCost.firebase,null);
  const data=success();
  data.today.rowCount=0;
  c.renderFirebaseOfficialCost(data);
  assert.match(c.$("firebaseOfficialCostBody").innerHTML,/집계된 자료가 없습니다/);
  assert.doesNotMatch(c.$("firebaseOfficialCostBody").innerHTML,/\$4\.00/);
  assert.equal(c.formatOfficialUsd(-2),"−$2.00");
});
