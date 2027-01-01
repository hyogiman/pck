/* Thought Garden · Blooming Interview
 * An invitation never runs a model. Only a foreground, trusted activation of
 * "질문 받기" may spend tokens. A claim alone never constitutes a view.
 */
(() => {
  "use strict";
  if (window.__THOUGHT_GARDEN_AI_V2_TEST__ || new URLSearchParams(location.search).get("ai-v2-test") === "1") {
    window.__thoughtGardenBloomingV2 = { testMode:true, disabled:true };
    return;
  }
  const el=id=>document.getElementById(id);
  const invite=el("interviewInviteDialog"), dialog=el("bloomingInterviewDialog");
  if (!invite || !dialog || typeof openStoredInterview!=="function" || window.__thoughtGardenBloomingV2) return;

  const runtime={
    epoch:0,owner:null,stage:"idle",lastGesture:0,lastInput:0,lastActivity:0,
    reset(){
      this.epoch++;
      this.owner=interviewOwner();
      this.stage="idle";
      this.lastGesture=0;
      this.offer=null;
      this.claim=null;
      this.receipt=null;
      if(invite.open)invite.close();
    }
  };
  window.__thoughtGardenBloomingV2=runtime;
  const active=()=>document.visibilityState==="visible" && document.hasFocus();
  const current=epoch=>runtime.epoch===epoch && runtime.owner && runtime.owner===interviewOwner();
  const enabled=()=>!!(interviewOwner() && state.firebase.functions && bloomingInterviewEnabled());
  const expired=iso=>!(Date.parse(iso)>Date.now());
  function noteInteraction(e){
    if(!e.isTrusted||!active())return;
    if(runtime.owner!==interviewOwner())runtime.reset();
    runtime.lastGesture=runtime.lastActivity=Date.now();
    if(e.type==="keydown"||e.type==="input")runtime.lastInput=Date.now();
  }
  for(const name of ["pointerdown","touchstart","keydown","input","wheel"])
    document.addEventListener(name,noteInteraction,{capture:true,passive:true});
  window.addEventListener("scroll",()=>{runtime.lastActivity=Date.now()},{passive:true});
  function safe(){
    if(!active()||!enabled()||Date.now()-runtime.lastGesture>90000||
      Date.now()-runtime.lastActivity<2400||Date.now()-runtime.lastInput<5000)return false;
    if(document.querySelector("dialog[open]")||el("navSheet")?.classList.contains("open")||state.view==="studio")return false;
    const focus=document.activeElement;
    if(focus?.isContentEditable||focus?.matches("textarea, input:not([type=button]):not([type=submit])"))return false;
    if(state.view==="capture"&&[...document.querySelectorAll('.view.active[data-view="capture"] textarea, .view.active[data-view="capture"] [contenteditable="true"]')]
        .some(e=>e.getClientRects().length&&String(e.value??e.textContent??"").trim()))return false;
    return true;
  }
  function presentInvitation(){
    runtime.stage="invited";
    el("interviewInviteTitle").textContent="잠깐, 이야기 나눌까요?";
    el("interviewInviteText").textContent="예전에 쓴 글에서 이야기를 이어가요.";
    el("interviewInviteHint").textContent="‘질문 받기’를 누르면 AI가 글을 고르고 질문을 준비해요. 지금 닫으면 AI 토큰을 쓰지 않아요.";
    el("interviewAccept").hidden=false;
    el("interviewAccept").disabled=false;
    el("interviewSkip").textContent="이번엔 넘기기";
    invite.showModal();
  }
  function notice(title,text,hint=""){
    el("interviewInviteTitle").textContent=title;
    el("interviewInviteText").textContent=text;
    el("interviewInviteHint").textContent=hint;
    el("interviewAccept").hidden=true;
    el("interviewSkip").textContent="닫기";
  }
  function dropInvite(){
    runtime.stage="done";
    runtime.offer=null;
    invite.close();
  }
  el("interviewSkip").onclick=dropInvite;
  el("interviewInviteClose").onclick=dropInvite;
  invite.addEventListener("click",e=>{if(e.target===invite)dropInvite()});
  invite.addEventListener("close",()=>{
    if(!invite.open&&["invited","generating","accepted","opening","present"].includes(runtime.stage)){
      runtime.offer=null;
      runtime.stage="done";
    }
  });
  el("interviewAccept").onclick=async event=>{
    const epoch=runtime.epoch,offer=runtime.offer;
    if(!event.isTrusted||!current(epoch)||!active()||!enabled()||!invite.open||
       runtime.stage!=="invited"||!offer?.invitationId||event.currentTarget.hidden)return;
    if(expired(offer.expiresAt)){
      notice("초대 시간이 지났어요","다음 인터뷰에서 다시 만나요.");return;
    }
    runtime.stage="generating";
    event.currentTarget.disabled=true;
    notice("글을 다시 읽고 있어요","어떤 이야기를 더 나눌지 생각하고 있어요.",
      "지금 닫아도 이미 시작한 분석에는 AI 비용이 들 수 있어요. 완성된 질문은 다시 만들지 않아요.");
    try{
      const data=await callFn("bloomingInterviewPrepareV2",{action:"start",invitationId:offer.invitationId},{timeout:105000});
      if(!current(epoch)||!invite.open||runtime.stage!=="generating")return;
      if(!enabled()){dropInvite();return}
      if(data?.status==="ready"&&data.ready?.id){
        runtime.offer=data;
        runtime.stage="accepted";
        await tick();
        return;
      }
      runtime.stage="done";
      if(data?.status==="none"&&data.reason!=="interrupted")
        notice("오늘은 여기까지","지금 꼭 묻고 싶은 질문을 찾지 못했어요.","새 질문을 자동으로 다시 만들지 않아요.");
      else notice("인터뷰를 잠시 멈췄어요","지금은 질문을 열 수 없어요. 자동으로 다시 요청하지 않아요.");
    }catch(_){
      if(!current(epoch)||!invite.open||runtime.stage!=="generating")return;
      runtime.stage="done";
      notice("연결을 확인해 주세요","질문을 가져오지 못했어요. 자동으로 다시 요청하지 않아요.");
    }
  };

  async function tick(){
    if(runtime.owner!==interviewOwner())runtime.reset();
    const epoch=runtime.epoch;
    if(!current(epoch)||!enabled()||!active())return;
    if(runtime.stage==="idle"&&safe()&&state.fragments.some(f=>!f.bloomingInterviewSourceId&&interviewText(f).length>=18)){
      runtime.stage="checking";
      let result;
      try{result=await callFn("bloomingInterviewPrepareV2",{action:"offer"})}
      catch(_){if(current(epoch))runtime.stage="done";return}
      if(!current(epoch))return;
      runtime.offer=result;
      runtime.stage="pending";
    }
    if(runtime.stage==="pending"&&safe()){
      const data=runtime.offer;
      if(data?.status==="invited"&&data.invitationId&&!expired(data.expiresAt)){presentInvitation();return}
      // A finished, unseen question from a previous session is free to resume.
      if(data?.status!=="ready"||!data.ready?.id){runtime.stage="done";return}
      runtime.stage="resume";
    }
    const accepted=runtime.stage==="accepted";
    if(accepted||runtime.stage==="resume"){
      if(accepted ? !invite.open : !safe())return;
      const ready=runtime.offer.ready;
      if(expired(ready.expiresAt)||!interviewSource(ready)){
        if(accepted)notice("지금은 열 수 없어요","원래 글 또는 질문을 찾을 수 없어요.");
        runtime.stage="done";return;
      }
      runtime.stage="opening";
      let claim;
      try{claim=await callFn("bloomingInterviewClaimV2",{artifactId:ready.id,foreground:true})}catch(_){}
      if(!current(epoch)||runtime.stage!=="opening")return;
      if(claim?.status!=="claimed"||!claim.claimToken||!claim.ready?.question){
        if(accepted&&invite.open)notice("지금은 열 수 없어요","질문을 다시 만들지 않고 다음에 확인할게요.");
        runtime.stage="done";return;
      }
      runtime.claim=claim;
      runtime.stage=accepted?"present":"resumeClaim";
    }
    const fromInvite=runtime.stage==="present";
    if(!fromInvite&&runtime.stage!=="resumeClaim")return;
    if(!active()||!enabled()||(fromInvite?(!invite.open||document.querySelector("dialog[open]:not(#interviewInviteDialog)")):!safe()))return;
    const claim=runtime.claim;
    runtime.stage="done";
    if(fromInvite)invite.close();
    if(expired(claim.ready.claimExpiresAt)||expired(claim.ready.expiresAt))return;
    if(openStoredInterview(claim.ready,false))observeView(claim,epoch);
  }

  // Require a painted, unobscured question in the focused tab. A quick
  // deliberate answer/dismissal counts even before the one-second dwell.
  function observeView(claim,epoch){
    const bi=state.bloomingInterview;
    const question=dialog.querySelector(".interview-question");
    let visibleSince=null,pending=null,confirmed=false,attempted=false,seen=false;
    const same=()=>current(epoch)&&dialog.open&&state.bloomingInterview===bi&&
      bi.artifactId===claim.ready.id&&question?.isConnected;
    function visible(){
      if(!same()||!active()||!enabled())return false;
      const r=question.getBoundingClientRect();
      if(r.width<=0||r.height<=0||getComputedStyle(question).visibility!=="visible")return false;
      const viewport=window.visualViewport;
      const top=viewport?.offsetTop||0,bottom=top+(viewport?.height||innerHeight);
      const y1=Math.max(top,r.top),y2=Math.min(bottom,r.bottom);
      if(y2-y1<Math.min(r.height*.85,(bottom-top)*.6))return false;
      return question.contains(document.elementFromPoint(r.x+r.width/2,(y1+y2)/2));
    }
    function record(){
      if(confirmed)return Promise.resolve(true);
      if(pending)return pending;
      if(!same()||!active()||(!seen&&!attempted&&!visible()))return Promise.resolve(false);
      attempted=true;
      const send=async()=>{
        for(let i=0;i<2&&current(epoch);i++){
          try{
            const res=await callFn("bloomingInterviewMarkShownV2",{
              artifactId:bi.artifactId,claimToken:claim.claimToken,viewed:true
            });
            return ["shown","already-shown"].includes(res?.status);
          }catch(_){if(i===0)await new Promise(resolve=>setTimeout(resolve,700))}
        }
        return false;
      };
      pending=send().then(ok=>{
        confirmed=ok;
        pending=null;
        if(ok&&same())el("interviewReceiptHint").textContent="라운지의 인터뷰 보관함에서 30일간 다시 열 수 있어요.";
        else if(!ok&&current(epoch)){
          if(same())el("interviewReceiptHint").textContent="보관을 확인하지 못했어요. 연결을 확인한 뒤 다시 시도해 주세요.";
          else toast("인터뷰 보관을 확인하지 못했어요.");
        }
        return ok;
      });
      runtime.receipt=pending;
      return pending;
    }
    bi.confirmView=record;
    const controller=new AbortController();
    const options={capture:true,signal:controller.signal};
    function pause(){visibleSince=null;seen=false}
    window.addEventListener("blur",pause,{signal:controller.signal});
    document.addEventListener("visibilitychange",pause,options);
    dialog.addEventListener("click",e=>{
      if(e.isTrusted&&(e.target===dialog||e.target.closest("#bloomingInterviewClose,#bloomingInterviewNoAnswer,#saveBloomingInterviewAnswer,#bloomingInterviewAnswer")))record();
    },options);
    dialog.addEventListener("cancel",e=>{if(e.isTrusted)record()},options);
    dialog.addEventListener("input",e=>{if(e.isTrusted)record()},options);
    window.addEventListener("popstate",()=>{if(visible())record()},options);
    dialog.addEventListener("close",()=>controller.abort(),{once:true});
    function frame(now){
      if(!same()||confirmed||attempted)return;
      if(!visible()){visibleSince=null;}
      else if(visibleSince===null)visibleSince=now;
      else{
        seen=true;
        if(now-visibleSince>=1000){record();return}
      }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }
  runtime.tickId=window.setInterval(()=>tick().catch(()=>{}),1200);
  window.addEventListener("focus",()=>{runtime.lastActivity=Date.now()});
  document.addEventListener("visibilitychange",()=>{
    runtime.lastActivity=Date.now();
    if(document.visibilityState!=="visible")runtime.lastGesture=0;
  });
})();
