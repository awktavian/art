import { pathToFileURL } from "node:url";
import { readFile,writeFile } from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import crypto from "node:crypto";
const root=process.argv[2], report=process.argv[3];
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE):"playwright");
const {createPagesServer}=await import(pathToFileURL(path.join(root,"scripts/pages-server.mjs")));
const server=createPagesServer();await new Promise(r=>server.listen(0,"127.0.0.1",r));const origin="http://127.0.0.1:"+server.address().port;
const base=await readFile(path.join(report,"base-index.html"),"utf8");
const terms=["catastrophe","KAGAMI","math","art","game","zeta","no-such-public-piece","", "  proof "];
const inputs=[];for(const term of terms){for(let i=1;i<=term.length;i++)inputs.push(term.slice(0,i));for(let i=term.length-1;i>=0;i--)inputs.push(term.slice(0,i));inputs.push("",term,term);}
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH});
try{
 const contexts={},pages={};
 for(const label of ["baseline","candidate"]){
  contexts[label]=await browser.newContext({viewport:{width:1280,height:900},reducedMotion:"reduce",deviceScaleFactor:1,extraHTTPHeaders:{"DNT":"1"}});
  await contexts[label].addCookies([{name:"awk_analytics_consent",value:"denied",url:origin}]);
  await contexts[label].route("**/*",route=>{const url=route.request().url();if(!url.startsWith(origin))return route.abort();if(label==="baseline"&&url===origin+"/art/")return route.fulfill({status:200,contentType:"text/html",body:base});return route.continue();});
  pages[label]=await contexts[label].newPage();
  await pages[label].goto(origin+"/art/",{waitUntil:"load"});
  await pages[label].waitForSelector(".card");
 }
 async function replay(page, queries, repeats, forceLayout, capture){
  return page.evaluate(({queries,repeats,forceLayout,capture})=>{
   const q=document.getElementById("q"),cards=[...document.querySelectorAll(".card")],sections=[...document.querySelectorAll("section[data-group]")],count=document.getElementById("count"),empty=document.getElementById("empty");
   const observer=new MutationObserver(()=>{});observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:["hidden"]});
   const snapshots=[];let layoutSum=0,mutations=0,hiddenMutations=0,childMutations=0;
   const start=performance.now();
   for(let r=0;r<repeats;r++)for(const query of queries){q.value=query;q.dispatchEvent(new Event("input",{bubbles:true}));if(forceLayout)layoutSum+=document.body.offsetHeight;if(capture)snapshots.push({query,visible:cards.map(c=>!c.hidden),section:sections.map(s=>!s.hidden),count:count.textContent,empty:empty.hidden});}
   const duration=performance.now()-start;
   for(const m of observer.takeRecords()){mutations++;if(m.type==="attributes")hiddenMutations++;else childMutations++}
   observer.disconnect();return {duration,layoutSum,mutations,hiddenMutations,childMutations,snapshots,cards:cards.length,sections:sections.length};
  },{queries,repeats,forceLayout,capture});
 }
 const exact={};for(const l of ["baseline","candidate"])exact[l]=await replay(pages[l],inputs,1,true,true);
 assert.deepEqual(exact.baseline.snapshots,exact.candidate.snapshots);assert.equal(exact.baseline.layoutSum,exact.candidate.layoutSum);
 const data={cards:exact.baseline.cards,sections:exact.baseline.sections,exactInputStates:inputs.length,queries:inputs,paired:{}};
 for(const force of [false,true]){
  const key=force?"layout":"dispatch";
  const pairs=[];
  for(let i=0;i<7;i++){
   let res={};
   for(const l of (i%2?["candidate","baseline"]:["baseline","candidate"])){
    await replay(pages[l],inputs,1,force,false); // identical reset and warm
    res[l]=await replay(pages[l],inputs,force?5:30,force,false);
    delete res[l].snapshots;
   }
   assert.equal(res.baseline.layoutSum,res.candidate.layoutSum);
   pairs.push(res);
  }
  data.paired[key]=pairs;
 }
 // Real keyboard path and actual viewport pixels at meaningful search states.
 const keyboard={};for(const l of ["baseline","candidate"]){
  const page=pages[l];await page.keyboard.press("/");const filter=page.getByRole("searchbox",{name:"Filter apps by name or description"});await filter.fill("catastrophe");await page.keyboard.press("ArrowDown");
  let focus=await page.evaluate(()=>document.activeElement?.getAttribute("href"));await page.keyboard.press("End");let last=await page.evaluate(()=>document.activeElement?.getAttribute("href"));await page.keyboard.press("Home");let first=await page.evaluate(()=>document.activeElement?.getAttribute("href"));keyboard[l]={focus,last,first};
 }
 assert.deepEqual(keyboard.baseline,keyboard.candidate);assert.equal(keyboard.baseline.focus,keyboard.baseline.first);data.keyboard=keyboard;
 const screenshots=[];
 for(const term of ["", "catastrophe","kagami","no-such-public-piece"]){
  const imgs={};for(const l of ["baseline","candidate"]){const page=pages[l];await page.locator("#q").fill(term);await page.locator("#q").blur();await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({animations:"disabled",caret:"hide",path:path.join(report,l+"-"+(term||"all")+".png")}).then(b=>imgs[l]=b);}
  assert(imgs.baseline.equals(imgs.candidate),"pixel PNG mismatch "+term);
  screenshots.push({term,sha256:crypto.createHash("sha256").update(imgs.baseline).digest("hex")});
 }
 data.screenshots=screenshots;
 data.browser=browser.version();
 const median=xs=>xs.sort((a,b)=>a-b)[Math.floor(xs.length/2)];
 data.summary=Object.fromEntries(Object.entries(data.paired).map(([key,pairs])=>[key,Object.fromEntries(["baseline","candidate"].map(l=>[l,{median_ms:median(pairs.map(p=>p[l].duration)),mutations:pairs[0][l].mutations,hiddenMutations:pairs[0][l].hiddenMutations,childMutations:pairs[0][l].childMutations}]))]));
 console.log(JSON.stringify({cards:data.cards,sections:data.sections,exact:data.exactInputStates,summary:data.summary,keyboard:data.keyboard,screenshots:data.screenshots},null,2));
 await writeFile(path.join(report,"paired.json"),JSON.stringify(data,null,2)+"\n");
 for(const ctx of Object.values(contexts))await ctx.close();
}finally{await browser.close();await new Promise(r=>server.close(r))}
