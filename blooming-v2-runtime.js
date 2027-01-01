/* Thought Garden · Blooming Interview v2 runtime
 *
 * A prepared question may arrive at any time, but it is only shown when the
 * user is visibly in the app and not actively writing or using another dialog.
 * The server owns rarity, candidate selection, question quality and claiming;
 * this file owns only the humane timing of the popup.
 */
(() => {
  "use strict";

  // Quality-lab sessions are dry-runs. Never prepare, claim or count a real
  // spontaneous Blooming while the user is inspecting model output.
  if (window.__THOUGHT_GARDEN_AI_V2_TEST__ || new URLSearchParams(location.search).get("ai-v2-test") === "1") {
    window.__thoughtGardenBloomingV2 = { testMode: true, disabled: true };
    return;
  }

  if (typeof openStoredInterview !== "function" || window.__thoughtGardenBloomingV2) return;
  const runtime = {
    owner: null,
    epoch: 0,
    reset() {
      this.epoch++;
      Object.assign(this,{owner:null,prepared:null,claimed:null,claimBusy:false,prepareStarted:false,
        prepareRetryUsed:false,shownThisSession:false,lastInteractionAt:Date.now()});
    },
    dismiss(id) {
      if (this.claimed?.ready?.id===id || this.prepared?.id===id) {
        this.claimed=null;
        this.prepared=null;
        this.shownThisSession=true;
      }
    },
    prepared: null,
    claimed: null,
    prepareStarted: false,
    prepareRetryUsed: false,
    claimBusy: false,
    shownThisSession: false,
    lastInteractionAt: Date.now(),
    lastTextInputAt: 0,
    tickId: null
  };

  const PREPARE_IDLE_MS = 1600;
  const SHOW_IDLE_MS = 2400;
  const CLAIM_SAFETY_MS = 1200;

  function noteInteraction(event) {
    runtime.lastInteractionAt = Date.now();
    if (event?.type === "input" || event?.type === "keydown") runtime.lastTextInputAt = Date.now();
  }

  ["pointerdown", "touchstart", "keydown", "input"].forEach((name) => {
    document.addEventListener(name, noteInteraction, { capture: true, passive: name === "touchstart" || name === "pointerdown" });
  });
  window.addEventListener("scroll", noteInteraction, { passive: true });

  function connected() {
    try {
      return !!(state?.firebase?.connected && state.firebase.user && !state.firebase.user.isAnonymous && state.firebase.functions);
    } catch (_) { return false; }
  }

  function enabled() {
    try { return typeof bloomingInterviewEnabled === "function" ? bloomingInterviewEnabled() : true; }
    catch (_) { return true; }
  }

  function visibleOpenDialog() {
    return !!document.querySelector("dialog[open]");
  }

  function isTextEditingElement(el) {
    if (!el) return false;
    const tag = String(el.tagName || "").toLowerCase();
    if (tag === "textarea") return true;
    if (tag === "input") {
      const type = String(el.type || "text").toLowerCase();
      return !["button", "submit", "reset", "checkbox", "radio", "date", "time", "file", "color", "range"].includes(type);
    }
    return !!el.isContentEditable;
  }

  function visibleElement(el) {
    if (!el) return false;
    const rect = el.getBoundingClientRect?.();
    if (!rect || rect.width <= 0 || rect.height <= 0) return false;
    const style = getComputedStyle(el);
    return style.display !== "none" && style.visibility !== "hidden";
  }

  function hasUnsavedLookingDraft() {
    // This is deliberately conservative only for the capture view. Existing
    // Studio writing may already contain text, so Studio is blocked separately.
    try {
      if (state?.view !== "capture") return false;
      return [...document.querySelectorAll('.view.active[data-view="capture"] textarea, .view.active[data-view="capture"] [contenteditable="true"]')]
        .filter(visibleElement)
        .some((el) => String(el.value ?? el.textContent ?? "").trim().length > 0);
    } catch (_) { return false; }
  }

  function baseSafe() {
    if (document.visibilityState !== "visible") return false;
    if (!connected() || !enabled()) return false;
    if (visibleOpenDialog() || document.getElementById("navSheet")?.classList.contains("open")) return false;
    if (isTextEditingElement(document.activeElement)) return false;
    if (Date.now() - runtime.lastTextInputAt < 5000) return false;
    return true;
  }

  function safeToPrepare() {
    if (!baseSafe()) return false;
    return Date.now() - runtime.lastInteractionAt >= PREPARE_IDLE_MS;
  }

  function safeToShow() {
    if (!baseSafe()) return false;
    try {
      // Studio is a sustained writing workspace. Never interrupt it, even when
      // the caret is temporarily not focused.
      if (state?.view === "studio") return false;
      if (hasUnsavedLookingDraft()) return false;
    } catch (_) {}
    return Date.now() - runtime.lastInteractionAt >= SHOW_IDLE_MS;
  }

  function readyExpired(ready) {
    const t = Date.parse(String(ready?.expiresAt || ""));
    return !ready?.id || !Number.isFinite(t) || t <= Date.now();
  }

  function claimExpired(claimed) {
    const t = Date.parse(String(claimed?.ready?.claimExpiresAt || ""));
    return !Number.isFinite(t) || t <= Date.now() + CLAIM_SAFETY_MS;
  }

  async function prepareInBackground() {
    if (runtime.prepareStarted || runtime.shownThisSession || !safeToPrepare()) return;
    const epoch=runtime.epoch;
    runtime.prepareStarted = true;
    try {
      const data = await callFn("bloomingInterviewPrepareV2", {}, {timeout:105000});
      if(!current(epoch))return;
      if (data?.status === "ready" && data.ready && !readyExpired(data.ready)) {
        runtime.prepared = data.ready;
        return;
      }
      // A stale stored question was safely discarded server-side. Give this
      // session one chance to prepare a fresh one without waiting for a restart.
      if (data?.status === "stale-cleared" && !runtime.prepareRetryUsed) {
        runtime.prepareRetryUsed = true;
        runtime.prepareStarted = false;
        setTimeout(() => { if(current(epoch))prepareInBackground().catch(() => {}); }, 5000);
      }
    } catch (error) {
      console.warn("Blooming v2 prepare failed", error);
    }
  }

  async function claimPrepared() {
    if (!runtime.prepared || runtime.claimed || runtime.claimBusy || !safeToShow()) return;
    if (readyExpired(runtime.prepared)) { runtime.prepared = null; return; }
    const epoch=runtime.epoch;
    runtime.claimBusy = true;
    try {
      const data = await callFn("bloomingInterviewClaimV2", { artifactId: runtime.prepared.id });
      if(!current(epoch))return;
      if (data?.status === "claimed" && data.claimToken && data.ready) {
        runtime.claimed = { claimToken: data.claimToken, ready: data.ready };
      } else {
        runtime.prepared = null;
      }
    } catch (error) {
      if(current(epoch))runtime.prepared=null;
      console.warn("Blooming v2 claim failed", error);
    } finally {
      if(epoch===runtime.epoch)runtime.claimBusy = false;
    }
  }

  function current(epoch) {
    return runtime.epoch===epoch && runtime.owner && runtime.owner===interviewOwner();
  }

  async function showClaimed() {
    const claim=runtime.claimed,epoch=runtime.epoch;
    if(!claim || claim.busy || runtime.shownThisSession || !safeToShow() || !current(epoch))return;
    const ready=claim.ready;
    if(claimExpired(claim) || readyExpired(ready)){
      runtime.claimed=runtime.prepared=null;
      return;
    }
    if(!interviewSource(ready))return;
    // Persist before enabling any dismissal or answer action. Retrying this
    // marker reuses the claim and never generates another question.
    if(!claim.recorded){
      claim.busy=true;
      try{
        const data=await callFn("bloomingInterviewMarkShownV2",{artifactId:ready.id,claimToken:claim.claimToken});
        if(!current(epoch)||runtime.claimed!==claim)return;
        if(!["shown","already-shown"].includes(data?.status)){
          runtime.claimed=runtime.prepared=null;
          return;
        }
        claim.recorded=true;
      }catch(error){
        if(current(epoch)&&runtime.claimed===claim){
          if(claim.retried)runtime.claimed=runtime.prepared=null;
          claim.retried=true;
        }
        return;
      }finally{claim.busy=false}
    }
    if(safeToShow()&&openStoredInterview(ready,false))runtime.dismiss(ready.id);
  }

  async function tick() {
    const owner=interviewOwner();
    if(owner!==runtime.owner){
      runtime.reset();
      runtime.owner=owner;
    }
    if(!owner||!enabled()||!connected())return;
    const epoch=runtime.epoch;
    if(!runtime.prepareStarted&&!runtime.prepared&&!runtime.claimed&&!runtime.shownThisSession)await prepareInBackground();
    if(current(epoch)&&runtime.prepared&&!runtime.claimed&&!runtime.shownThisSession)await claimPrepared();
    if(current(epoch)&&runtime.claimed&&!runtime.shownThisSession)await showClaimed();
  }

  runtime.tickId = window.setInterval(() => { tick().catch(() => {}); }, 1400);
  window.setTimeout(() => { tick().catch(() => {}); }, 2600);
  window.addEventListener("pageshow", () => { runtime.lastInteractionAt = Date.now(); window.setTimeout(() => tick().catch(() => {}), 1800); });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      runtime.lastInteractionAt = Date.now();
      window.setTimeout(() => tick().catch(() => {}), 1800);
    }
  });

  window.__thoughtGardenBloomingV2 = runtime;
})();
