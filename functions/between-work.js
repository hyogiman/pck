"use strict";
const { randomUUID } = require("node:crypto");

// Longer than the function's 540s lifetime. Expiry never launches a new run.
const LEASE_MS = 600000;
function revision(cache) {
  return cache.work?.id || "queue:" + (cache.curationId || "empty");
}
function running(cache,now) {
  return cache.work?.status === "running" && now < cache.work.started + LEASE_MS;
}
async function beginWork(db,ref,action,expected,now=Date.now()) {
  const id=randomUUID();
  return db.runTransaction(async tx=>{
    const snap=await tx.get(ref);
    const cache=snap.data() || {};
    const version=revision(cache);
    if(running(cache,now))return {cache,version,pending:true};
    // A status read never starts inference, even for an empty account.
    // Older clients without a revision may finish one legacy operation only.
    const stale=expected===undefined ? !!cache.work : expected!==version;
    if(action==="status" || (action==="load" && snap.exists) ||
        (action!=="load" && stale)) {
      return {cache,version,failed:["running","failed"].includes(cache.work?.status)};
    }
    const work={id,status:"running",started:now};
    tx.set(ref,{work},{merge:true});
    return {cache,version:id,work};
  });
}

async function saveWork(db,ref,work,patch,status) {
  return db.runTransaction(async tx=>{
    const current=(await tx.get(ref)).data()?.work;
    if(current?.id!==work.id || current.status!=="running")return false;
    tx.set(ref,{...patch,work:{...work,status}},{merge:true});
    return true;
  });
}
module.exports={beginWork,saveWork};
