const test=require("node:test"),assert=require("node:assert/strict");
const {handle,extract,target,publicIP}=require("./article-preview");
const parse=s=>extract({bytes:Buffer.from(s),type:"text/html"});
test("HTML metadata and fallback Korean date",()=>{
 const a=parse('<meta content="오늘 &amp; 내일" property="og:title"><meta property="og:site_name" content="소식"><meta property="article:published_time" content="2026-12-11T12:00:00+09:00"><meta name="description" content="설명"><meta property="og:image" content="/img.jpg">');
 assert.equal(a.title,"오늘 & 내일");assert.equal(a.site,"소식");assert.equal(a.date,"2026-12-11");assert.equal(a.summary,"설명");assert.equal(a.image,"/img.jpg");
});
test("structured metadata and article excerpt stay separate from scripts and ads",()=>{
 const a=parse('<script type="application/ld+json">{"@type":"NewsArticle","publisher":{"name":"일간"},"headline":"단신","datePublished":"2026-1-1"}</script><article><aside><p>광고</p></aside><p>'+"본문 내용 ".repeat(12)+'</p></article>');
 assert.equal(a.site,"일간");assert.equal(a.date,"2026-01-01");assert.equal(a.title,"단신");assert.equal(a.origin,"excerpt");assert.ok(a.summary.startsWith("본문"));
});
test("restrict preview destinations and exclude Library videos",()=>{
 for(const s of ["javascript:alert(1)","http://localhost","file:///var/data","https://a.test:4444/","https://a@news.com","https://youtu.be/test","https://m.youtube.com/watch?v=demo","http://[::1]/","http://127.0.0.1"])assert.throws(()=>target(s));
 for(const ip of ["127.0.0.1","169.254.169.254","10.0.0.1","192.168.0.1","172.18.1.1","::1","100.64.0.1","168.63.129.16"])assert.equal(publicIP(ip),false);
 assert.equal(target("/news","https://www.example.org/a").href,"https://www.example.org/news");
 assert.ok(publicIP("8.8.8.8"));
});
test("no public proxy, no API key or indexing needed for videos",async()=>{
 for(const auth of [undefined,{uid:"a",token:{}}])await assert.rejects(handle({auth}),e=>e.code==="permission-denied");
 const auth={uid:"b",token:{email_verified:true}};
 assert.deepEqual(await handle({auth,data:{url:"https://www.youtube.com/shorts/abc"}}),{youtube:true});
 assert.deepEqual(await require("./index").thoughtIndexFragment.run({auth,data:{action:"webPreview",url:"https://youtu.be/example"}}),{youtube:true});
});
