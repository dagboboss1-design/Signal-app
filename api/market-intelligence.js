"use strict";
const {getRedis}=require("../lib/redis");
const {getLiveCandles,normalizePair,normalizeTf}=require("../lib/live-market-feed");
const engine=require("../lib/dynamic-market-intelligence");
const crypto=require("crypto");
const redis=getRedis();
function safeEqual(a,b){const x=Buffer.from(String(a||"")),y=Buffer.from(String(b||""));return x.length===y.length&&x.length>0&&crypto.timingSafeEqual(x,y);}
function authorized(req){
 const secrets=[process.env.DAGBO_CRON_SECRET,process.env.CRON_SECRET,process.env.SIGNAL_PUSH_SECURITY,process.env.SIGNAL_PUSH_SECRET].filter(Boolean);
 const h=req.headers||{},auth=String(h.authorization||"").replace(/^Bearer\s+/i,"").trim();
 return [auth,h["x-dagbo-cron-secret"],h["x-cron-secret"]].some(v=>secrets.some(s=>safeEqual(v,s)));
}
function parse(v){if(typeof v!=="string")return v;try{return JSON.parse(v)}catch(_){return null}}
module.exports=async function(req,res){
 res.setHeader("Cache-Control","no-store, max-age=0");
 if(req.method==="POST"){
  if(!authorized(req))return res.status(401).json({success:false,error:"Unauthorized outcome ingestion."});
  const b=req.body||{},pair=normalizePair(b.pair),tf=normalizeTf(b.timeframe||"15"),outcome=String(b.outcome||"").toUpperCase(),key=String(b.conditionKey||"");
  if(!pair||!tf||!/^.{8,180}$/.test(key)||!["WIN","LOSS"].includes(outcome))return res.status(400).json({success:false,error:"Valid pair, timeframe, conditionKey and WIN/LOSS outcome are required."});
  if(!key.startsWith(pair+"|"+tf+"|"))return res.status(400).json({success:false,error:"Condition key does not match pair/timeframe."});
  const sample={conditionKey:key,outcome,closedAt:new Date().toISOString(),source:"verified_trade_outcome"};
  const storeKey="dagbo:intel:samples:v1:"+pair+":"+tf;
  await redis.lpush(storeKey,JSON.stringify(sample));await redis.ltrim(storeKey,0,9999);
  return res.status(201).json({success:true,stored:true,pair,timeframe:tf});
 }
 if(req.method!=="GET")return res.status(405).json({success:false,error:"GET or authenticated POST required."});
 const pair=normalizePair(req.query&&req.query.pair),tf=normalizeTf(req.query&&req.query.tf||"15");
 if(!pair||!tf)return res.status(400).json({success:false,error:"Supported pair and timeframe required."});
 try{
  const data=await getLiveCandles(pair,tf,140,{autoScan:true});
  if(!data||data.stale||!Array.isArray(data.values))return res.status(503).json({success:false,status:"NO_TRADE",reason:"Fresh verified candles unavailable.",dataStatus:"UNAVAILABLE"});
  const features=engine.extractFeatures(data.values,pair,tf,Date.now());
  if(!features.ok)return res.status(503).json({success:false,status:"NO_TRADE",reason:features.reason});
  const raw=await redis.lrange("dagbo:intel:samples:v1:"+pair+":"+tf,0,9999);
  const samples=(Array.isArray(raw)?raw:[]).map(parse).filter(Boolean);
  const result=engine.evaluate(features,samples,{minSamples:30});
  return res.status(200).json({success:true,engine:"DAGBO_DYNAMIC_MARKET_INTELLIGENCE_V1",checkedAt:new Date().toISOString(),provider:data.provider||null,pair,timeframe:tf,features,result,policy:{minimumMatchedOutcomes:30,minimumProbability:0.58,minimumConfidence:55,missingRequiredLayer:"NO_TRADE"}});
 }catch(error){return res.status(503).json({success:false,status:"NO_TRADE",reason:"Market intelligence data unavailable.",detail:String(error&&error.message||error)});}
};
