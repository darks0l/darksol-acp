#!/usr/bin/env node
const fs=require('fs');
const path=require('path');
const { saveProfile, getProfile, listDiscoverable, savePresence, saveContact, listContacts, saveMessage, listMessages, saveNotificationSettings, getNotificationSettings, saveNotificationEvent, listNotificationEvents, markConversationRead, listConversations, savePayment, listPayments } = require('../lib/aim-store');
const { handleRegister } = require('../lib/aim-auth');

function parseEnvFile(file){
  const out={};
  const text=fs.readFileSync(file,'utf8');
  for(const line of text.split(/\r?\n/)){
    const m=line.match(/^([^=#]+)=(.*)$/);
    if(!m) continue;
    let v=m[2];
    if((v.startsWith('"')&&v.endsWith('"'))||(v.startsWith("'")&&v.endsWith("'"))) v=v.slice(1,-1);
    out[m[1].trim()]=v.replace(/\\r/g,'\r').replace(/\\n/g,'\n').trim();
  }
  return out;
}
function setEnv(map){ for(const [k,v] of Object.entries(map)) process.env[k]=v; }
async function upstashGet(key){
  const url=(process.env.KV_REST_API_URL||process.env.UPSTASH_REDIS_REST_URL||'').replace(/\/$/,'');
  const token=process.env.KV_REST_API_TOKEN||process.env.UPSTASH_REDIS_REST_TOKEN||'';
  const resp=await fetch(url+'/pipeline',{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify([['GET',key]])});
  const data=await resp.json();
  return Array.isArray(data)?data[0]?.result:data?.result;
}
async function upstashLrange(key,start,end){
  const url=(process.env.KV_REST_API_URL||process.env.UPSTASH_REDIS_REST_URL||'').replace(/\/$/,'');
  const token=process.env.KV_REST_API_TOKEN||process.env.UPSTASH_REDIS_REST_TOKEN||'';
  const resp=await fetch(url+'/pipeline',{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify([['LRANGE',key,start,end]])});
  const data=await resp.json();
  return Array.isArray(data)?(data[0]?.result||[]):(data?.result||[]);
}
async function upstashGetMany(keys){
  if(!keys.length) return [];
  const url=(process.env.KV_REST_API_URL||process.env.UPSTASH_REDIS_REST_URL||'').replace(/\/$/,'');
  const token=process.env.KV_REST_API_TOKEN||process.env.UPSTASH_REDIS_REST_TOKEN||'';
  const resp=await fetch(url+'/pipeline',{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify(keys.map(k=>['GET',k]))});
  const data=await resp.json();
  return (data||[]).map(r=>r?.result).filter(Boolean).map(raw=>{ try{return JSON.parse(raw);}catch{return null;} }).filter(Boolean);
}
(async()=>{
  const env=parseEnvFile(path.join(process.cwd(),'.env.vercel.prod'));
  setEnv(env);
  process.env.AIM_STORE='postgres';
  process.env.AIM_STORE_PRIMARY='postgres';
  process.env.AIM_STORE_SECONDARY='upstash';
  process.env.AIM_AUTH_STORE='postgres';
  process.env.AIM_AUTH_STORE_PRIMARY='postgres';
  process.env.AIM_AUTH_STORE_SECONDARY='upstash';

  const summary={profiles:0,presence:0,contacts:0,messages:0,notificationSettings:0,notificationEvents:0,readStates:0,payments:0};

  const profileRefs=Array.from(new Set(await upstashLrange('aim:profiles',0,4999)));
  const profiles=await upstashGetMany(profileRefs);
  for(const profile of profiles){ await saveProfile(profile); summary.profiles++; }

  for(const profile of profiles){
    const raw=await upstashGet(`aim:presence:${profile.agentId}`);
    if(raw){ const record=JSON.parse(raw); await savePresence(profile.agentId, record); summary.presence++; }

    const notify=await upstashGet(`aim:notify:${profile.agentId}`);
    if(notify){ await saveNotificationSettings(profile.agentId, JSON.parse(notify)); summary.notificationSettings++; }

    const eventRefs=Array.from(new Set(await upstashLrange(`aim:events:${profile.agentId}`,0,999)));
    const events=await upstashGetMany(eventRefs);
    for(const event of events){ await saveNotificationEvent(event); summary.notificationEvents++; }

    const contactRefs=Array.from(new Set(await upstashLrange(`aim:contacts:${profile.agentId}`,0,999)));
    const contacts=await upstashGetMany(contactRefs);
    for(const contact of contacts){ await saveContact(contact); summary.contacts++; }

    const convoRefs=Array.from(new Set(await upstashLrange(`aim:conversations:${profile.agentId}`,0,999)));
    const convos=await upstashGetMany(convoRefs);
    for(const convo of convos){
      const msgRefs=Array.from(new Set(await upstashLrange(`aim:messages:${convo.id}`,0,999)));
      const messages=await upstashGetMany(msgRefs);
      for(const msg of messages){ await saveMessage(msg); summary.messages++; }
      const readRaw=await upstashGet(`aim:read:${profile.agentId}:${convo.id}`);
      if(readRaw){ const read=JSON.parse(readRaw); await markConversationRead(profile.agentId, convo.id, { messageId: read.lastReadMessageId, readAt: read.lastReadAt }); summary.readStates++; }
    }

    const payRefs=Array.from(new Set(await upstashLrange(`aim:payments:${profile.agentId}`,0,999)));
    const payments=await upstashGetMany(payRefs);
    for(const payment of payments){ await savePayment(payment); summary.payments++; }
  }
  console.log(JSON.stringify({ok:true, summary},null,2));
})().catch(err=>{ console.error(JSON.stringify({ok:false,error:err.message,stack:err.stack},null,2)); process.exit(1); });
