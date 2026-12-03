import { puzzleNumber, dateString } from './rng.js';
import { POD_VOCAB } from './config.js';
const P = 'gemcraft_';
function isPlainObj(v){return v!==null&&typeof v==='object'&&!Array.isArray(v);}
function finiteNum(v,fb=0){if(v===null||v===undefined||v==='')return fb;const n=Number(v);return Number.isFinite(n)?n:fb;}
function nonNegNum(v,fb=0){return Math.max(0,finiteNum(v,fb));}
function sv(k,v){try{localStorage.setItem(P+k,JSON.stringify(v));}catch{}}
function ld(k,fb=null){
  try{
    const v=localStorage.getItem(P+k);
    if(!v)return fb;
    const parsed=JSON.parse(v);
    if(isPlainObj(fb)&&!isPlainObj(parsed))return fb;
    return parsed??fb;
  }catch{return fb;}
}

export function saveResult(result){
  const num=puzzleNumber(), results=ld('results',{});
  results[num]={...result, date:dateString(), puzzleNum:num, ts:Date.now()};
  sv('results',results); updateStreak(num); updateStats(result);
  return results[num];
}
export function getResult(num){
  const results=ld('results',{});
  return Object.prototype.hasOwnProperty.call(results,num)?results[num]:null;
}
export function getTodayResult(){return getResult(puzzleNumber());}
export function hasPlayedToday(){return!!getTodayResult();}

function updateStreak(num){
  const raw=ld('streak',{current:0,best:0,lastPuzzle:-1});
  const s={
    current:Math.max(0,Math.floor(finiteNum(raw.current,0))),
    best:Math.max(0,Math.floor(finiteNum(raw.best,0))),
    lastPuzzle:Math.floor(finiteNum(raw.lastPuzzle,-1))
  };
  if(s.lastPuzzle===num)return;
  s.current = s.lastPuzzle===num-1 ? s.current+1 : 1;
  s.best=Math.max(s.best,s.current); s.lastPuzzle=num;
  sv('streak',s);
}
export function getStreak(){
  const raw=ld('streak',{current:0,best:0,lastPuzzle:-1});
  const s={
    current:Math.max(0,Math.floor(finiteNum(raw.current,0))),
    best:Math.max(0,Math.floor(finiteNum(raw.best,0))),
    lastPuzzle:Math.floor(finiteNum(raw.lastPuzzle,-1))
  };
  if(s.lastPuzzle<puzzleNumber()-1)s.current=0;
  return s;
}

function updateStats(r){
  const raw=ld('stats',{played:0,wins:0,perfectWins:0,totalScore:0,bestScore:0,totalKills:0,totalLeaks:0});
  const s={
    played:nonNegNum(raw.played,0),
    wins:nonNegNum(raw.wins,0),
    perfectWins:nonNegNum(raw.perfectWins,0),
    totalScore:nonNegNum(raw.totalScore,0),
    bestScore:nonNegNum(raw.bestScore,0),
    totalKills:nonNegNum(raw.totalKills,0),
    totalLeaks:nonNegNum(raw.totalLeaks,0)
  };
  const score=nonNegNum(r?.score,0);
  const kills=nonNegNum(r?.kills,0);
  const leaks=nonNegNum(r?.leaks,0);
  s.played++; if(r?.victory)s.wins++; if(r?.victory&&leaks===0)s.perfectWins++;
  s.totalScore+=score; s.bestScore=Math.max(s.bestScore,score);
  s.totalKills+=kills; s.totalLeaks+=leaks;
  sv('stats',s);
}
export function getStats(){
  const raw=ld('stats',{played:0,wins:0,perfectWins:0,totalScore:0,bestScore:0,totalKills:0,totalLeaks:0});
  return {
    played:nonNegNum(raw.played,0),
    wins:nonNegNum(raw.wins,0),
    perfectWins:nonNegNum(raw.perfectWins,0),
    totalScore:nonNegNum(raw.totalScore,0),
    bestScore:nonNegNum(raw.bestScore,0),
    totalKills:nonNegNum(raw.totalKills,0),
    totalLeaks:nonNegNum(raw.totalLeaks,0)
  };
}
export function getHistory(n=10){
  const limit=Math.max(0,Math.floor(finiteNum(n,10)));
  return Object.values(ld('results',{}))
    .filter(isPlainObj)
    .sort((a,b)=>finiteNum(b.puzzleNum,0)-finiteNum(a.puzzleNum,0))
    .slice(0,limit);
}

export function shareText(r){
  const safe=r||{};
  const g=scoreToGems(safe.score,safe.victory), e=safe.victory?(safe.leaks===0?'✨':'⚡'):'💀';
  const b='💎'.repeat(g)+'⬛'.repeat(5-g);
  const lines=[`Gemcraft Daily #${safe.puzzleNum??0} ${e}`,b,`${safe.wavesCleared??0}/${safe.totalWaves??0} waves`];
  if(safe.victory){lines.push(`⚡ ${finiteNum(safe.manaLeft,0)} mana`); if(safe.leaks===0)lines.push('🛡 Perfect!');}
  return lines.join('\n');
}
function scoreToGems(s,v){
  const n=finiteNum(s,0);
  if(!v)return Math.max(0,Math.min(2,Math.floor(Math.max(0,n)/500)));
  if(n>=3000)return 5;if(n>=2000)return 4;if(n>=1200)return 3;if(n>=600)return 2;return 1;
}

function escapeTurtleString(s){
  return String(s??'').replace(/\\/g,'\\\\').replace(/"/g,'\\"').replace(/\r/g,'\\r').replace(/\n/g,'\\n');
}

export async function syncToPod(result){
  const pod=ld('pod',null); if(!isPlainObj(pod)||typeof pod.url!=='string'||typeof pod.token!=='string'||!pod.token)return null;
  let baseUrl;
  try{
    const parsed=new URL(pod.url);
    if(parsed.protocol!=='https:'&&parsed.protocol!=='http:')return null;
    baseUrl=pod.url.replace(/\/+$/,'');
  }catch{return null;}
  const pnum=encodeURIComponent(String(result?.puzzleNum??'unknown'));
  const score=finiteNum(result?.score,0);
  const content=escapeTurtleString(`Gemcraft Daily #${result?.puzzleNum??0}: ${result?.victory?'Victory':'Defeat'}, score ${score}`);
  const turtle=`@prefix agent: <${POD_VOCAB}> .\n@prefix dct: <http://purl.org/dc/terms/> .\n<>\n  a agent:MemoryEpisode ;\n  agent:content "${content}" ;\n  dct:created "${new Date().toISOString()}"^^<http://www.w3.org/2001/XMLSchema#dateTime> ;\n  agent:memoryType "episodic" ;\n  agent:importance "${result?.victory?0.6:0.4}"^^<http://www.w3.org/2001/XMLSchema#decimal> ;\n  agent:tag "game","gemcraft","daily-puzzle" .`;
  try{const r=await fetch(`${baseUrl}/private/agent/memory/episodes/gemcraft-${pnum}.ttl`,{method:'PUT',headers:{'Content-Type':'text/turtle','Authorization':`Bearer ${pod.token}`},body:turtle});return r.ok;}catch{return false;}
}

export function historyForLLM(){
  const s=getStats(),r=getHistory(5),k=getStreak();
  return{stats:s,streak:{current:k.current,best:k.best},recentGames:r.map(x=>({puzzle:x.puzzleNum,date:x.date,victory:x.victory,score:x.score,waves:x.wavesCleared,leaks:x.leaks,manaLeft:x.manaLeft}))};
}
