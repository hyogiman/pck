
"use strict";
const {HttpsError}=require("firebase-functions/v2/https");
const {FieldValue}=require("firebase-admin/firestore");
const {randomUUID}=require("node:crypto");
const DAY=86400000, RETENTION=30*DAY, MAX_WEEK=2;
const time=row=>Date.parse(row?.shownAt);
const instant=n=>new Date(n).toISOString();
function retained(rows,now){
  return (rows||[]).filter(row=>row?.artifactId&&row?.sourceFragmentId&&time(row)+RETENTION>now);
}
function recent(rows,now){
  return rows.filter(row=>time(row)+7*DAY>now).sort((a,b)=>time(b)-time(a));
}
function availableAt(rows,now){
  const week=recent(rows,now);
  return week.length<MAX_WEEK?0:time(week[MAX_WEEK-1])+7*DAY;
}
function remember(ready,now){
  return {artifactId:ready.id,sourceFragmentId:ready.sourceFragmentId,
    sourceDate:ready.sourceDate||"",shownAt:instant(now),model:ready.model||"",question:ready.question};
}
function view(row){
  return {artifactId:row.artifactId,sourceFragmentId:row.sourceFragmentId,sourceDate:row.sourceDate||"",
    shownAt:row.shownAt,expiresAt:instant(time(row)+RETENTION),question:row.question||"",model:row.model||""};
}
function prune(tx,ref,state,now){
  const raw=Array.isArray(state.shownHistory)?state.shownHistory:[];
  const history=retained(raw,now);
  if(raw.length!==history.length)tx.set(ref,{shownHistory:history},{merge:true});
  return history;
}
async function manage(db,uid,ref,data){
  const fragments=db.collection("users").doc(uid).collection("fragments");
  const action=data.action;
  if(action==="inbox"){
    return db.runTransaction(async tx=>{
      const now=Date.now(),state=(await tx.get(ref)).data()||{};
      const history=prune(tx,ref,state,now);
      return {ok:true,now,items:history.filter(h=>!h.answeredAt).map(view)};
    });
  }
  if(!["restore","answer"].includes(action))throw new HttpsError("invalid-argument","요청을 확인해 주세요.");
  const text=typeof data.text==="string"?data.text.trim():"";
  if(!text||text.length>(action==="restore"?500:60000))throw new HttpsError("invalid-argument","문장 길이를 확인해 주세요.");
  const id=randomUUID();
  return db.runTransaction(async tx=>{
    const now=Date.now(),state=(await tx.get(ref)).data()||{};
    const history=retained(state.shownHistory,now);
    const row=history.find(h=>h.artifactId===data.artifactId);
    if(!row)return {status:"expired"};
    if(row.answeredAt)return {status:"answered"};
    const src=await tx.get(fragments.doc(row.sourceFragmentId));
    if(!src.exists||src.data()?.deletedAt||src.data()?.deleted_at)return {status:"removed"};
    if(action==="restore"){
      // Only legacy history lost the text. Restoration never resets the clock.
      if(!row.question){
        row.question=text;
        tx.set(ref,{shownHistory:history},{merge:true});
      }
      return {status:"restored",item:view(row)};
    }
    if(!row.question)throw new HttpsError("failed-precondition","먼저 원래 질문을 복원해 주세요.");
    const at=instant(now);
    const answer={id,type:"thought",thought:text,externalText:"",locator:"",
      context:"🎙️ Blooming Interview\nQ. "+row.question,continuedFrom:[row.sourceFragmentId],
      threadIds:[],attachments:[],date:instant(now+9*3600000).slice(0,10),createdAt:at,updatedAt:at,
      bloomingInterviewSourceId:row.sourceFragmentId,bloomingInterviewQuestion:row.question,
      bloomingInterviewAnsweredAt:at,bloomingInterviewModel:row.model||"",bloomingInterviewArtifactId:row.artifactId};
    tx.create(fragments.doc(id),{...answer,updatedAtServer:FieldValue.serverTimestamp()});
    row.answeredAt=at;
    delete row.question;
    tx.set(ref,{shownHistory:history},{merge:true});
    return {status:"saved",id};
  });
}
module.exports={retained,recent,availableAt,remember,prune,manage,MAX_WEEK};
