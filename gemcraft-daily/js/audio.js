import { GEM_TYPES } from './config.js';
let ctx=null, muted=false;
function ac(){
  if(!ctx){
    const AudioCtx=(typeof window!=='undefined'&&(window.AudioContext||window.webkitAudioContext))||globalThis.AudioContext||globalThis.webkitAudioContext;
    if(!AudioCtx)return null;
    try{ctx=new AudioCtx();}catch{return null;}
  }
  if(ctx.state==='suspended')Promise.resolve(ctx.resume()).catch(()=>{});
  return ctx;
}
function t(){const c=ac();return c&&Number.isFinite(c.currentTime)?c.currentTime:0;}
function clampPos(v,min,fb){return typeof v==='number'&&Number.isFinite(v)?Math.max(min,v):fb;}
function gemFreq(typeId){
  const entry=GEM_TYPES&&Object.prototype.hasOwnProperty.call(GEM_TYPES,typeId)?GEM_TYPES[typeId]:null;
  return entry&&Number.isFinite(entry.freq)&&entry.freq>0?entry.freq:440;
}
function osc(freq,type,gain,start,dur){
  const c=ac();if(!c)return;
  const f=clampPos(freq,20,440),g0=clampPos(gain,0.002,0.05),d=clampPos(dur,0.005,0.1),st=Number.isFinite(start)?Math.max(0,start):t();
  const o=c.createOscillator(),g=c.createGain();
  o.type=type;o.frequency.value=f;
  g.gain.setValueAtTime(g0,st);g.gain.exponentialRampToValueAtTime(0.001,st+d);
  o.connect(g).connect(c.destination);o.start(st);o.stop(st+d+0.05);
}
function oscSweep(f1,f2,type,gain,start,dur){
  const c=ac();if(!c)return;
  const s1=clampPos(f1,20,440),s2=clampPos(f2,20,220),g0=clampPos(gain,0.002,0.05),d=clampPos(dur,0.005,0.1),st=Number.isFinite(start)?Math.max(0,start):t();
  const o=c.createOscillator(),g=c.createGain();
  o.type=type;o.frequency.setValueAtTime(s1,st);o.frequency.exponentialRampToValueAtTime(s2,st+d);
  g.gain.setValueAtTime(g0,st);g.gain.exponentialRampToValueAtTime(0.001,st+d);
  o.connect(g).connect(c.destination);o.start(st);o.stop(st+d+0.05);
}
function noise(dur,gain,start){
  const c=ac();if(!c)return;
  const d=clampPos(dur,0.005,0.05),g0=clampPos(gain,0.002,0.05),st=Number.isFinite(start)?Math.max(0,start):t();
  const sr=clampPos(c.sampleRate,8000,44100),frames=Math.max(1,Math.floor(sr*d));
  const buf=c.createBuffer(1,frames,sr),ch=buf.getChannelData(0);
  const decay=Math.max(1,ch.length*0.1);
  for(let i=0;i<ch.length;i++)ch[i]=(Math.random()*2-1)*Math.exp(-i/decay);
  const s=c.createBufferSource(),g=c.createGain();
  s.buffer=buf;g.gain.setValueAtTime(g0,st);g.gain.exponentialRampToValueAtTime(0.001,st+d);
  s.connect(g).connect(c.destination);s.start(st);
}
export function setMuted(m){muted=Boolean(m);}
export function isMuted(){return muted;}
export function resume(){if(ctx)Promise.resolve(ctx.resume()).catch(()=>{});}
export function playForge(typeId){if(muted)return;const s=t(),f=gemFreq(typeId);osc(f,'sine',0.12,s,0.3);osc(f*2,'sine',0.04,s,0.2);osc(f*3,'triangle',0.02,s+0.05,0.15);}
export function playCombine(grade){if(muted)return;const s=t(),gr=Number.isFinite(grade)?Math.max(1,grade):1,b=440+gr*60;osc(b,'sine',0.1,s,0.4);osc(b*1.5,'sine',0.06,s+0.05,0.35);noise(0.08,0.04,s);}
export function playFire(typeId,grade){if(muted)return;const s=t(),gr=Number.isFinite(grade)?Math.max(1,grade):1,f=gemFreq(typeId)*(0.5+gr*0.1);oscSweep(f,f*0.3,'sine',0.06,s,0.08);}
export function playHit(force=0.5){if(muted)return;const f=Number.isFinite(force)?Math.max(0,Math.min(2,force)):0.5;noise(0.03+f*0.03,0.04+f*0.08,t());}
export function playKill(typeId){if(muted)return;const s=t(),f=gemFreq(typeId);noise(0.06,0.08,s);osc(f*1.5,'sine',0.08,s+0.02,0.2);osc(f*2,'sine',0.04,s+0.06,0.15);}
export function playWaveStart(){if(muted)return;const s=t();osc(220,'sawtooth',0.06,s,0.3);osc(330,'sawtooth',0.04,s+0.1,0.25);osc(440,'triangle',0.05,s+0.2,0.3);}
export function playWaveClear(){if(muted)return;const s=t();[523,659,784,1047].forEach((f,i)=>osc(f,'sine',0.07,s+i*0.08,0.25));}
export function playVictory(){if(muted)return;const s=t();[523,659,784,1047,1318].forEach((f,i)=>{osc(f,'sine',0.08,s+i*0.12,0.4);osc(f*0.5,'triangle',0.03,s+i*0.12,0.3);});}
export function playDefeat(){if(muted)return;const s=t();[440,349,293,220].forEach((f,i)=>osc(f,'sawtooth',0.06,s+i*0.2,0.5));}
export function playLeak(){if(muted)return;const s=t();osc(200,'square',0.08,s,0.15);osc(150,'square',0.06,s+0.1,0.15);}
export function playPlace(){if(muted)return;const s=t();osc(880,'sine',0.05,s,0.1);noise(0.03,0.03,s);}
export function playMana(){if(muted)return;osc(1200,'sine',0.03,t(),0.08);}
