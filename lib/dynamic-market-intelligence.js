"use strict";

/*
 * DAGBO Dynamic Market Intelligence Engine
 * Deterministic, explainable market-condition features. It never treats a
 * confluence score as a win probability and never manufactures missing inputs.
 */
const LAYERS = [
  "temporal", "regime", "priceAction", "volatility", "momentum",
  "crossMarket", "news", "execution", "historical", "risk"
];
function n(v) { const x = Number(v); return Number.isFinite(x) ? x : null; }
function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }
function mean(a) { return a.length ? a.reduce((s, x) => s + x, 0) / a.length : null; }
function std(a) { if (a.length < 2) return null; const m = mean(a); return Math.sqrt(mean(a.map(x => (x - m) ** 2))); }
function candle(c) {
  const open=n(c && c.open), high=n(c && c.high), low=n(c && c.low), close=n(c && c.close);
  if (![open,high,low,close].every(Number.isFinite) || low<=0 || high<low || high<Math.max(open,close) || low>Math.min(open,close)) return null;
  return {open,high,low,close,volume:n(c.volume)||0,datetime:c.datetime||null};
}
function ema(a, p) {
  if (!a.length) return null;
  const k=2/(p+1); let v=a[0];
  for(let i=1;i<a.length;i++) v=a[i]*k+v*(1-k);
  return v;
}
function extractFeatures(raw, pair, timeframe, nowMs) {
  const bars=(Array.isArray(raw)?raw:[]).map(candle).filter(Boolean);
  if(bars.length<30) return {ok:false,reason:"At least 30 valid candles are required.",bars:bars.length};
  const closes=bars.map(x=>x.close), ranges=bars.map(x=>x.high-x.low), returns=[];
  for(let i=1;i<closes.length;i++) returns.push((closes[i]-closes[i-1])/closes[i-1]);
  const last=bars[bars.length-1], prev=bars[bars.length-2], recent=bars.slice(-20);
  const atr=mean(ranges.slice(-14)), baseRange=mean(ranges.slice(-50,-14)) || mean(ranges.slice(0,-14)) || atr;
  const fast=ema(closes.slice(-50),9), slow=ema(closes.slice(-100),21);
  const mom=closes.length>10?(last.close/closes[closes.length-11]-1):0;
  const up=recent.filter(x=>x.close>x.open).length, down=recent.filter(x=>x.close<x.open).length;
  const high20=Math.max(...recent.slice(0,-1).map(x=>x.high)), low20=Math.min(...recent.slice(0,-1).map(x=>x.low));
  const sweptHigh=last.high>high20 && last.close<high20, sweptLow=last.low<low20 && last.close>low20;
  const trendPct=slow?Math.abs(fast-slow)/last.close:0;
  const regime=trendPct>0.0015 && Math.abs(mom)>0.001 ? "TRENDING" : (atr/(last.close||1)<0.0007 ? "LOW_VOLATILITY" : "RANGING_OR_TRANSITIONAL");
  const now=new Date(Number(nowMs)||Date.now());
  const parts=new Intl.DateTimeFormat("en-US",{timeZone:"Africa/Lagos",weekday:"short",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(now);
  const clock=Object.fromEntries(parts.map(x=>[x.type,x.value]));
  const hour=Number(clock.hour), minute=Number(clock.minute);
  const session=hour>=13&&hour<17?"LONDON_NEW_YORK_OVERLAP":hour>=13&&hour<22?"NEW_YORK":hour>=7&&hour<16?"LONDON":hour>=0&&hour<8?"ASIA":"QUIET_OR_TRANSITION";
  const latestMs=last.datetime?Date.parse(String(last.datetime).replace(" ","T")+"Z"):NaN;
  const barAgeMs=Number.isFinite(latestMs)?Math.max(0,Number(nowMs||Date.now())-latestMs):null;
  const candleRange=last.high-last.low, body=Math.abs(last.close-last.open);
  return {
    pair:String(pair||"").toUpperCase(),timeframe:String(timeframe||"15"),bars:bars.length,
    temporal:{weekday:clock.weekday,localHour:hour,localMinute:minute,session,month:now.getUTCMonth()+1,barAgeMs},
    regime:{label:regime,trendStrength:clamp(trendPct*50000,0,100),momentumPct:mom*100},
    priceAction:{direction:last.close>last.open?"BULLISH":last.close<last.open?"BEARISH":"NEUTRAL",sweptHigh,sweptLow,rangeBreak:last.close>high20?"UP":last.close<low20?"DOWN":"NONE",bodyToRange:candleRange?body/candleRange:0,upBars:up,downBars:down},
    volatility:{atr,rangeRatio:baseRange?atr/baseRange:1,expanding:baseRange?atr>baseRange*1.25:false,contracting:baseRange?atr<baseRange*.75:false,returnStd:std(returns)},
    momentum:{ema9:fast,ema21:slow,bias:fast>slow?"BULLISH":fast<slow?"BEARISH":"NEUTRAL",momentumPct:mom*100},
    dataQuality:{latestCandleTime:last.datetime,barAgeMs,volumeBars:bars.filter(x=>x.volume>0).length}
  };
}
function conditionKey(f) {
  const r=f.regime.label, m=f.momentum.bias, v=f.volatility.expanding?"EXPANDING":f.volatility.contracting?"CONTRACTING":"NORMAL";
  const p=f.priceAction.sweptHigh?"SWEEP_HIGH":f.priceAction.sweptLow?"SWEEP_LOW":f.priceAction.rangeBreak!=="NONE"?"BREAKOUT":"NO_SWEEP";
  return [f.pair,f.timeframe,r,m,v,p,f.temporal.session].join("|");
}
function evaluate(f, samples, opts) {
  const o=opts||{}, minSamples=Math.max(30,Number(o.minSamples)||30);
  const matching=(Array.isArray(samples)?samples:[]).filter(s=>s&&s.conditionKey===conditionKey(f)&&["WIN","LOSS"].includes(s.outcome));
  const wins=matching.filter(s=>s.outcome==="WIN").length, losses=matching.length-wins, count=matching.length;
  const prior=0.5, priorWeight=10;
  const raw=(wins+prior*priorWeight)/(count+priorWeight);
  const enough=count>=minSamples;
  const sampleQuality=clamp(count/minSamples,0,1);
  const probability=enough?clamp(raw,0.01,0.99):null;
  const confidence=enough?Math.round(100*sampleQuality*(1-Math.min(.5,Math.sqrt(raw*(1-raw)/(count+priorWeight))))):0;
  const riskFlags=[];
  if(f.volatility.expanding && f.volatility.rangeRatio>2) riskFlags.push("VOLATILITY_SPIKE");
  if(f.priceAction.sweptHigh&&f.priceAction.sweptLow) riskFlags.push("TWO_SIDED_LIQUIDITY_SWEEP");
  if(f.dataQuality.barAgeMs===null) riskFlags.push("CANDLE_TIMESTAMP_MISSING");
  const layers={
    temporal:{status:"MEASURED",value:f.temporal},
    regime:{status:"MEASURED",value:f.regime},
    priceAction:{status:"MEASURED",value:f.priceAction},
    volatility:{status:"MEASURED",value:f.volatility},
    momentum:{status:"MEASURED",value:f.momentum},
    crossMarket:{status:"UNAVAILABLE",reason:"Synchronized related-market candles are not connected to this assessment."},
    news:{status:"UNAVAILABLE",reason:"Verified event surprise and live reaction data are not present in this request."},
    execution:{status:"UNAVAILABLE",reason:"Broker spread, slippage and fill telemetry are not present in this request."},
    historical:{status:enough?"VALIDATED":"INSUFFICIENT_SAMPLE",sampleCount:count,required:minSamples,wins,losses,conditionKey:conditionKey(f),probability,confidence},
    risk:{status:riskFlags.length?"CAUTION":"CHECKED",flags:riskFlags}
  };
  const missing=["crossMarket","news","execution"].filter(k=>layers[k].status==="UNAVAILABLE");
  const tradeEligible=Boolean(enough && probability>=0.58 && confidence>=55 && riskFlags.length===0 && !missing.length);
  return {status:tradeEligible?"FAVOURABLE":"NO_TRADE",tradeEligible,probability,confidence,winRate:count?wins/count:null,sampleCount:count,conditionKey:conditionKey(f),layers,missingLayers:missing,reason:!enough?"Insufficient matched historical outcomes; probability withheld.":missing.length?"Required live inputs are unavailable; fail-closed NO TRADE.":riskFlags.length?"Risk conditions require caution.":probability<.58?"Historical probability is below the configured threshold.":confidence<55?"Probability confidence is too low.":"All gates passed."};
}
module.exports={LAYERS,extractFeatures,conditionKey,evaluate};
