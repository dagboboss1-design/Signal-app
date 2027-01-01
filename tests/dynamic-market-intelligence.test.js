"use strict";
const assert=require("node:assert/strict");
const engine=require("../lib/dynamic-market-intelligence");
function bars(count=80){
 const rows=[];let p=2000;const end=Date.now()-900000;
 for(let i=0;i<count;i++){const o=p,c=o+0.7+Math.sin(i*.6)*.15;rows.push({datetime:new Date(end-(count-1-i)*900000).toISOString().slice(0,19).replace("T"," "),open:String(o),high:String(c+.4),low:String(o-.3),close:String(c),volume:String(100+i)});p=c;}
 return rows;
}
const f=engine.extractFeatures(bars(),"XAUUSD","15",Date.now());
assert.equal(f.ok,true);
assert.equal(f.pair,"XAUUSD");
assert.ok(f.temporal.session);
assert.ok(f.regime.label);
assert.ok(Number.isFinite(f.volatility.atr));
assert.ok(["BULLISH","BEARISH","NEUTRAL"].includes(f.momentum.bias));
const empty=engine.evaluate(f,[]);
assert.equal(empty.status,"NO_TRADE");
assert.equal(empty.probability,null);
assert.equal(empty.layers.historical.status,"INSUFFICIENT_SAMPLE");
assert.equal(empty.layers.crossMarket.status,"UNAVAILABLE");
assert.equal(empty.layers.news.status,"UNAVAILABLE");
assert.equal(empty.layers.execution.status,"UNAVAILABLE");
const key=engine.conditionKey(f);
const samples=Array.from({length:40},(_,i)=>({conditionKey:key,outcome:i<30?"WIN":"LOSS"}));
const calibrated=engine.evaluate(f,samples);
assert.equal(calibrated.sampleCount,40);
assert.ok(calibrated.probability>0.5&&calibrated.probability<1);
assert.equal(calibrated.layers.historical.status,"VALIDATED");
// Missing live layers must prevent a trade even with strong historical performance.
assert.equal(calibrated.tradeEligible,false);
assert.equal(calibrated.status,"NO_TRADE");
assert.equal(engine.extractFeatures(bars(10),"XAUUSD","15",Date.now()).ok,false);
console.log("DAGBO dynamic market intelligence tests passed.");
