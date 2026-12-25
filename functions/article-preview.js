"use strict";
const { lookup } = require("node:dns").promises;
const https = require("node:https");
const http = require("node:http");
const ipaddr = require("ipaddr.js");
const { Parser } = require("htmlparser2");
const { HttpsError } = require("firebase-functions/v2/https");

const video = /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com|youtube\.co\.kr)$/i;
const clean = (text, n) => String(text || "").replace(/[\s\u200b]+/g," ").trim().slice(0,n);
function target(raw, base) {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 2048) throw Error("invalid");
  const url = new URL(raw, base);
  const host = url.hostname.replace(/\.$/,"");
  if (video.test(host)) throw Error("youtube");
  if (!/^https?:$/.test(url.protocol) || url.port || url.username || url.password ||
      !/^[a-z0-9.-]+\.[a-z]{2,63}$/.test(host) || /\.(localhost|local|internal|lan|home|test|invalid|onion)$/.test(host)) throw Error("invalid");
  url.hash = "";
  return url;
}
function publicIP(ip) {
  const address = ipaddr.parse(ip);
  return address.kind() === "ipv4" && address.range() === "unicast" &&
    !address.match(ipaddr.parse("168.63.129.16"),32);
}

// Resolve and pin each hop separately. No cookies, user headers or credentials.
async function read(url, deadline, image=false, hops=0) {
  const ips = await lookup(url.hostname, {family:4, all:true});
  if (!ips.length || !ips.every(x=>publicIP(x.address))) throw Error("invalid");
  const ms = deadline - Date.now();
  if (ms < 1) throw Error("timeout");
  const limit = image ? 460800 : 768000;
  const result = await new Promise((resolve,reject)=>{
    const req = (url.protocol === "https:" ? https : http).get(url, {
      agent:false, family:4, autoSelectFamily:false, signal:AbortSignal.timeout(ms),
      lookup:(_host,_opts,cb)=>cb(null,ips[0].address,4),
      headers:{"User-Agent":"ThoughtGarden-LinkPreview/1.0","Accept-Language":"ko,en;q=0.6",
        Accept:image?"image/jpeg,image/png,image/webp":"text/html,application/xhtml+xml", "Accept-Encoding":"identity"}
    }, res=>{
      const type = String(res.headers["content-type"]||"").toLowerCase();
      const code = res.statusCode;
      if ([301,302,303,307,308].includes(code) && res.headers.location && hops < 3) {
        resolve({redirect:res.headers.location});res.destroy();return;
      }
      if (code!==200 || (image ? !/^image\/(jpeg|png|webp)\b/.test(type) || Number(res.headers["content-length"])>limit :
          !/^(text\/html|application\/xhtml\+xml)\b/.test(type))) {
        reject(Error("unavailable"));res.destroy();return;
      }
      const parts=[];
      let size=0;
      const finish=()=>resolve({url,type,bytes:Buffer.concat(parts)});
      res.on("error",reject);
      res.on("aborted",()=>reject(Error("aborted")));
      res.on("data",chunk=>{
        parts.push(chunk.subarray(0,limit-size));size+=chunk.length;
        if (size>limit) {
          if (image) reject(Error("large"));else finish();
          res.destroy();
        }
      });
      res.on("end",finish);
    });
    req.on("error",reject);
  });
  if (result.redirect) return read(target(result.redirect,url),deadline,image,hops+1);
  return result;
}
function extract({bytes,type,url}) {
  const charset = (type+" "+bytes.subarray(0,4000).toString("latin1")).match(/charset\s*=\s*["']?([a-z0-9_-]+)/i)?.[1]||"";
  const html = new TextDecoder(/^(euc-kr|ks_c_5601-1987|cp949|windows-949)$/i.test(charset)?"euc-kr":"utf-8").decode(bytes);
  const meta=new Map(), paras=[];
  let title="",date="",ld="",paragraph="",skip=0,article=0,inTitle=false,inP=false,json=false;
  const blocked=new Set(["style","nav","aside","footer","noscript","form","script","template","iframe"]);
  const put=(k,v)=>{ if(typeof v==="string" && v.trim() && !meta.has(k))meta.set(k,clean(v,2048)); };
  function collect(obj,depth=0) {
    if(!obj || depth>4)return;
    if(Array.isArray(obj)){obj.slice(0,24).forEach(x=>collect(x,depth+1));return}
    if(obj["@graph"])collect(obj["@graph"],depth+1);
    if(!/Article|BlogPosting|WebPage|Report/i.test(String(obj["@type"])))return;
    put("headline",obj.headline);
    put("description",obj.description);
    put("publisher",obj.publisher?.name);
    put("published",obj.datePublished);
    const image=Array.isArray(obj.image)?obj.image[0]:obj.image;
    put("image",image?.url||image);
  }
  new Parser({
    onopentag(tag,a){
      if(tag==="script" && a.type==="application/ld+json"){json=true;ld=""}
      if(blocked.has(tag))skip++;
      if(skip)return;
      if(tag==="meta")put((a.property||a.name||a.itemprop||"").toLowerCase(),a.content);
      if(tag==="title")inTitle=true;
      if(tag==="time" && !date && a.datetime)date=a.datetime;
      if(tag==="article")article++;
      if(tag==="p" && article){paragraph="";inP=true}
    },
    ontext(v){
      if(json && ld.length<150000)ld+=v;
      if(skip)return;
      if(inTitle && title.length<500)title+=v;
      if(inP && paragraph.length<1200)paragraph+=v;
    },
    onclosetag(tag){
      if(tag==="script" && json){json=false;try{collect(JSON.parse(ld))}catch{}}
      if(tag==="article" && !skip)article--;
      if(tag==="title")inTitle=false;
      if(tag==="p" && inP){
        inP=false;
        const p=clean(paragraph,360);
        if(paras.length<12 && p.length>=38 && !/무단 전재|구독하기|로그인|copyright/i.test(p))paras.push(p);
      }
      if(blocked.has(tag))skip--;
    }
  }).end(html);
  const get=(...keys)=>keys.map(k=>meta.get(k)).find(Boolean)||"";
  const published=get("article:published_time","published","datepublished","pubdate","date","dc.date")||date;
  const day=published.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
  const desc=clean(get("og:description","description","twitter:description"),320);
  const summary=desc || paras.slice(0,2).join(" ");
  return {title:clean(get("og:title","twitter:title","headline")||title,180),
    site:clean(get("og:site_name","publisher","application-name"),60),
    date:day?[day[1],day[2].padStart(2,"0"),day[3].padStart(2,"0")].join("-"):"",
    summary:summary.length>240?summary.slice(0,239)+"…":summary,
    origin:desc?"description":summary?"excerpt":"",
    image:get("og:image:secure_url","og:image","twitter:image","image")};
}

async function preview(url){
  if(url.hostname==="blog.naver.com")url.hostname="m.blog.naver.com";
  const page=await read(url,Date.now()+4400);
  const {image,...data}=extract(page);
  if(image){
    try{
      const pic=await read(target(image,page.url),Date.now()+2100,true);
      const type=pic.type.split(";")[0].trim();
      if(["image/jpeg","image/png","image/webp"].includes(type))
        data.picture="data:"+type+";base64,"+pic.bytes.toString("base64");
    }catch{/* Optional cover. */}
  }
  return data;
}
const visits = new Map();
async function handle(request){
  if (!request.auth?.uid || request.auth.token?.email_verified!==true)
    throw new HttpsError("permission-denied","로그인 후 링크 미리보기를 사용할 수 있습니다.");
  const now=Date.now(),uid=request.auth.uid;
  for(const [id,v] of visits)if(v.until<now)visits.delete(id);
  const meter=visits.get(uid)||{until:now+60000,count:0};
  visits.set(uid,meter);
  if(++meter.count>12 || visits.size>500)throw new HttpsError("resource-exhausted","잠시 후 다시 시도해 주세요.");
  let timer;
  try {
    const url=target(request.data?.url);
    return await Promise.race([preview(url),new Promise(resolve=>{timer=setTimeout(()=>resolve({unavailable:true}),6800)})]);
  }catch(e){
    return e.message==="youtube"?{youtube:true}:{unavailable:true};
  }finally{clearTimeout(timer)}
}
module.exports={handle,extract,target,publicIP};
