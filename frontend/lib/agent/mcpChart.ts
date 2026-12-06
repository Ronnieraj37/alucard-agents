// A chart the agent's chat shows for replay_strategy and run_research (MCP Apps, built during ETHGlobal Agentic Markets).
//
// Hosts that support MCP Apps (Claude, ChatGPT, VS Code, Goose...) read the tool's _meta.ui.resourceUri, fetch this
// page with resources/read and render it in a sandboxed iframe; the tool's structuredContent arrives over postMessage
// (ui/notifications/tool-result). Hosts that do not support it still get the same JSON as text. Self-contained: no
// external scripts, no network, inline SVG only.

export const CHART_URI = "ui://alucard/replay-chart.html";
export const CHART_MIME = "text/html;profile=mcp-app";

export const CHART_HTML = /* html */ `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
:root{--bg:#0b0b24;--card:#14163a;--ink:#f4f1ff;--ink2:#c9c3e6;--mut:#8e88b3;--line:rgba(255,255,255,.09);
--st:#f39ac6;--no:#9a8cff;--hd:#7fd8c0;--good:#6ee7a8;--bad:#ff7d93}
@media (prefers-color-scheme: light){:root{--bg:#faf8ff;--card:#fff;--ink:#17142e;--ink2:#3d3760;--mut:#7a7499;--line:rgba(20,16,60,.1);--st:#d4458a;--no:#6a55e8;--hd:#1e9e80;--good:#16a36a;--bad:#d63b58}}
*{box-sizing:border-box}html,body{margin:0;background:transparent;color:var(--ink);font:14px/1.45 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
.w{padding:18px;border-radius:18px;background:radial-gradient(120% 140% at 0% 0%,rgba(243,154,198,.14),transparent 55%),radial-gradient(120% 140% at 100% 0%,rgba(154,140,255,.16),transparent 55%),var(--bg);border:1px solid var(--line)}
.k{font:600 11px/1 ui-monospace,Menlo,monospace;letter-spacing:.14em;text-transform:uppercase;color:var(--st)}
h1{margin:6px 0 2px;font:500 22px/1.2 Georgia,"Times New Roman",serif}h1 em{color:var(--st)}
.sub{color:var(--mut);font-size:12.5px}
.ex{margin:10px 0 0;color:var(--ink2)}
.chips{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0 4px}
.chip{padding:8px 12px;border-radius:12px;background:var(--card);border:1px solid var(--line);min-width:110px}
.chip b{display:block;font-size:20px;font-weight:600;letter-spacing:-.01em}.chip span{font-size:11.5px;color:var(--mut)}
.good{color:var(--good)}.bad{color:var(--bad)}
.card{margin-top:12px;padding:12px 12px 6px;border-radius:14px;background:var(--card);border:1px solid var(--line)}
.ct{display:flex;justify-content:space-between;align-items:baseline;gap:8px;margin-bottom:6px;font-weight:600;font-size:13px}
.lg{display:flex;gap:12px;font-weight:400;font-size:11.5px;color:var(--mut)}.lg i{display:inline-block;width:10px;height:3px;border-radius:2px;margin-right:5px;vertical-align:middle}
svg{display:block;width:100%;height:auto;overflow:visible}
svg text{fill:var(--mut);font-size:10px;font-family:ui-monospace,Menlo,monospace}
.bar{transform-origin:0 0;animation:g .9s cubic-bezier(.22,1,.36,1) both}
@keyframes g{from{transform:scaleX(0)}}
.ln{stroke-dasharray:2000;stroke-dashoffset:2000;animation:d 1.4s cubic-bezier(.4,0,.2,1) forwards}@keyframes d{to{stroke-dashoffset:0}}
.col{animation:u .7s cubic-bezier(.22,1,.36,1) both}@keyframes u{from{opacity:0;transform:translateY(6px)}}
table{width:100%;border-collapse:collapse;font-size:12.5px}td,th{padding:7px 6px;border-bottom:1px solid var(--line);text-align:left}th{font-weight:500;color:var(--mut);font-size:11px;text-transform:uppercase;letter-spacing:.08em}
tr.pick td{color:var(--ink);font-weight:600}tr.pick td:first-child::before{content:"★ ";color:var(--st)}
ul{margin:10px 0 0;padding-left:18px;color:var(--ink2)}li{margin:3px 0}
.foot{margin-top:12px;font-size:11px;color:var(--mut)}
.wait{color:var(--mut);padding:24px;text-align:center}
</style></head><body><div id="app" class="w"><p class="wait">Waiting for the replay…</p></div>
<script>
(function(){
var $=function(id){return document.getElementById(id)};
var usd=function(n){if(n==null||isNaN(n))return"—";var s=Math.abs(n)>=1000?Math.round(n).toLocaleString("en-US"):(Math.round(n*100)/100).toLocaleString("en-US");return"$"+s};
var sgn=function(n){return(n>0?"+":n<0?"−":"±")+usd(Math.abs(n||0))};
var cls=function(n){return n>0?"good":n<0?"bad":""};
var esc=function(s){return String(s==null?"":s).replace(/[&<>"]/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]})};
var C={st:"var(--st)",no:"var(--no)",hd:"var(--hd)"};

function bars(rows){ // [{label,value,color}]
  var max=Math.max.apply(null,rows.map(function(r){return r.value||0}))||1,W=560,H=rows.length*34+6,x0=128;
  var s='<svg viewBox="0 0 '+W+' '+H+'">';
  rows.forEach(function(r,i){var y=i*34+4,w=Math.max(2,(W-x0-90)*(r.value/max));
    s+='<text x="0" y="'+(y+17)+'" style="font-family:inherit;font-size:12px;fill:var(--ink2)">'+esc(r.label)+'</text>';
    s+='<rect class="bar" style="animation-delay:'+(i*90)+'ms" x="'+x0+'" y="'+(y+4)+'" width="'+w+'" height="20" rx="6" fill="'+r.color+'"/>';
    s+='<text x="'+(x0+w+8)+'" y="'+(y+18)+'" style="font-size:12px;fill:var(--ink)">'+usd(r.value)+'</text>';});
  return s+'</svg>';
}

function lines(ws){ // windows: strategy/noStrategy/hold over window start
  var W=560,H=190,p={l:46,r:8,t:8,b:22},vals=[];ws.forEach(function(w){vals.push(w.strategy,w.noStrategy,w.hold)});
  var lo=Math.min.apply(null,vals),hi=Math.max.apply(null,vals),pad=(hi-lo)*.08||1;lo-=pad;hi+=pad;
  var X=function(i){return p.l+(W-p.l-p.r)*(ws.length<2?.5:i/(ws.length-1))},Y=function(v){return p.t+(H-p.t-p.b)*(1-(v-lo)/(hi-lo))};
  var s='<svg viewBox="0 0 '+W+' '+H+'">';
  for(var g=0;g<=3;g++){var v=lo+(hi-lo)*g/3,y=Y(v);s+='<line x1="'+p.l+'" x2="'+(W-p.r)+'" y1="'+y+'" y2="'+y+'" stroke="var(--line)"/><text x="0" y="'+(y+3)+'">'+usd(v)+'</text>'}
  [["hold",C.hd],["noStrategy",C.no],["strategy",C.st]].forEach(function(k,j){
    var d=ws.map(function(w,i){return(i?"L":"M")+X(i).toFixed(1)+","+Y(w[k[0]]).toFixed(1)}).join("");
    s+='<path class="ln" style="animation-delay:'+(j*200)+'ms" d="'+d+'" fill="none" stroke="'+k[1]+'" stroke-width="'+(k[0]==="strategy"?2.6:1.6)+'" stroke-linejoin="round"/>';});
  ws.forEach(function(w,i){if(w.runs>0)s+='<circle cx="'+X(i)+'" cy="'+Y(w.strategy)+'" r="3.2" fill="var(--st)"><title>'+esc(w.start)+': the strategy acted</title></circle>'});
  var step=Math.ceil(ws.length/5);ws.forEach(function(w,i){if(i%step===0)s+='<text x="'+X(i)+'" y="'+(H-6)+'" text-anchor="middle">'+esc(String(w.start).slice(5))+'</text>'});
  return s+'</svg>';
}

function diffs(ws){ // strategy - noStrategy per window
  var W=560,H=130,p={l:46,r:8,t:8,b:8},ds=ws.map(function(w){return w.strategy-w.noStrategy});
  var m=Math.max.apply(null,ds.map(Math.abs))||1,mid=p.t+(H-p.t-p.b)/2,bw=(W-p.l-p.r)/ds.length;
  var s='<svg viewBox="0 0 '+W+' '+H+'"><line x1="'+p.l+'" x2="'+(W-p.r)+'" y1="'+mid+'" y2="'+mid+'" stroke="var(--line)"/>';
  s+='<text x="0" y="'+(p.t+8)+'">+'+usd(m)+'</text><text x="0" y="'+(H-p.b)+'">−'+usd(m)+'</text>';
  ds.forEach(function(d,i){var h=(H/2-p.t)*Math.abs(d)/m,y=d>=0?mid-h:mid;
    s+='<rect class="col" style="animation-delay:'+(i*35)+'ms" x="'+(p.l+i*bw+bw*.15)+'" y="'+y+'" width="'+(bw*.7)+'" height="'+Math.max(d===0?1:1.5,h)+'" rx="2" fill="'+(d>0?"var(--good)":d<0?"var(--bad)":"var(--mut)")+'"><title>'+esc(ws[i].start)+': '+sgn(d)+'</title></rect>'});
  return s+'</svg>';
}

function legend(){return'<span class="lg"><span><i style="background:var(--st)"></i>strategy</span><span><i style="background:var(--no)"></i>no strategy</span><span><i style="background:var(--hd)"></i>hold</span></span>'}
function chip(v,l,c){return'<div class="chip"><b class="'+(c||"")+'">'+v+'</b><span>'+esc(l)+'</span></div>'}
function head(d,kind){var p=d.pool||{};return'<p class="k">Alucard · '+kind+'</p><h1>'+esc(p.label||"Strategy")+' <em>replayed</em></h1>'+(d.explain?'<p class="ex">'+d.explain.map(esc).join("<br>")+'</p>':"")}
var FOOT='<p class="foot">A replay is evidence about the past on real swaps, not a forecast. You decide.</p>';

function single(d){var r=d.replay,per=r.period||{};
  return head(d,"replay")+'<p class="sub">'+esc(r.history||"")+' · '+esc(String(per.from||"").slice(0,10))+' → '+esc(String(per.to||"").slice(0,10))+(per.swaps?' · '+per.swaps.toLocaleString("en-US")+' real swaps':"")+(r.price?' · price '+r.price.start+' → '+r.price.end:"")+'</p>'
  +'<div class="chips">'+chip(sgn(r.vsNoStrategy),"vs. no strategy",cls(r.vsNoStrategy))+chip(sgn(r.vsHold),"vs. holding",cls(r.vsHold))+chip(String(r.strategy.runs),"times it acted")+chip(usd(r.strategy.fees),"fees earned")+'</div>'
  +'<div class="card"><div class="ct">'+usd(r.deposit)+' deposited, worth at the end</div>'+bars([{label:"Strategy",value:r.strategy.final,color:C.st},{label:"No strategy",value:r.noStrategy.final,color:C.no},{label:"Hold the tokens",value:r.hold.final,color:C.hd},r.keepInDollars?{label:"Keep in dollars",value:r.keepInDollars.final,color:"var(--mut)"}:null].filter(Boolean))+'</div>'+FOOT;}

function windows(d,r){r=r||d.replay;var ws=r.windows||[];
  return'<div class="chips">'+chip(r.beatNoStrategy+" / "+r.count,"windows beat no strategy",r.beatNoStrategy*2>r.count?"good":"")+chip(r.beatHold+" / "+r.count,"windows beat holding")+chip(String(r.stepRanIn),"windows where it acted")+chip(sgn(r.bestVsNoStrategy),"best window",cls(r.bestVsNoStrategy))+chip(sgn(r.worstVsNoStrategy),"worst window",cls(r.worstVsNoStrategy))+'</div>'
  +(ws.length?'<div class="card"><div class="ct">'+r.windowDays+'-day windows, every '+r.everyDays+' days'+legend()+'</div>'+lines(ws)+'</div><div class="card"><div class="ct">Strategy minus no strategy, per window<span class="lg">dots above: times it acted</span></div>'+diffs(ws)+'</div>':"")
  +'<p class="sub" style="margin-top:8px">'+r.count+' windows overlap: about '+r.independentWindows+' share no days.</p>';}

function research(d){var rp=d.report,ho=rp.heldOut||{},hw=ho.windows||{},wp=ho.wholePeriod||{};
  var rows=(rp.trials||[]).map(function(t,i){var tr=t.train||{};return'<tr class="'+(rp.chosen&&rp.chosen.index===i?"pick":"")+'"><td>'+esc(t.name)+'</td><td>'+(tr.count!=null?tr.beatNoStrategy+" / "+tr.count:"—")+'</td><td>'+(tr.medianVsNoStrategy!=null?sgn(tr.medianVsNoStrategy):"—")+'</td><td class="'+cls(tr.worstVsNoStrategy)+'">'+(tr.worstVsNoStrategy!=null?sgn(tr.worstVsNoStrategy):"—")+'</td></tr>'}).join("");
  return'<p class="k">Alucard · research</p><h1>'+esc((rp.pool||{}).label||"")+' <em>researched</em></h1><p class="sub">Chosen on '+esc(rp.split.train)+', scored on '+esc(rp.split.heldOut)+' it never saw · '+rp.tried+' tried</p>'
  +'<div class="card"><div class="ct">Training: every candidate</div><table><tr><th>Strategy</th><th>Beat no strategy</th><th>Median</th><th>Worst</th></tr>'+rows+'</table></div>'
  +'<p class="k" style="margin-top:16px">Held out: the honest score</p>'+(hw.count?windows(null,hw):"")
  +(wp.strategy?'<div class="card"><div class="ct">Whole held-out period, worth at the end</div>'+bars([{label:"Strategy",value:wp.strategy.final,color:C.st},{label:"No strategy",value:wp.noStrategy.final,color:C.no},{label:"Hold the tokens",value:wp.hold.final,color:C.hd}])+'</div>':"")
  +(rp.summary?'<ul>'+rp.summary.map(function(s){return"<li>"+esc(s)+"</li>"}).join("")+'</ul>':"")+'<p class="foot">Signed report '+esc(String(d.reportId||"").slice(0,12))+'… · verify with verify_research_report. Past results do not predict future ones.</p>';}

function render(d){var a=$("app");if(!d){return}
  if(d.ok===false){a.innerHTML='<p class="k">Alucard</p><p>'+esc((d.errors||[]).map(function(e){return e.path+": "+e.message}).join("; ")||"The tool refused this request.")+'</p>';return}
  try{
    if(d.report)a.innerHTML=research(d);
    else if(d.replay&&d.replay.kind==="windows")a.innerHTML=head(d,"replay over many windows")+windows(d)+FOOT;
    else if(d.replay)a.innerHTML=single(d);
    else a.innerHTML='<pre>'+esc(JSON.stringify(d,null,1)).slice(0,4000)+'</pre>';
  }catch(e){a.innerHTML='<p class="k">Alucard</p><p>Could not draw this result.</p>'}
  size();
}
function fromResult(r){if(!r)return null;if(r.structuredContent)return r.structuredContent;var c=(r.content||[]).find(function(x){return x.type==="text"});try{return c?JSON.parse(c.text):null}catch(e){return null}}

// MCP Apps (postMessage JSON-RPC with the host)
var id=0,pend={};
function req(m,p){var i=++id;return new Promise(function(res,rej){pend[i]={res:res,rej:rej};parent.postMessage({jsonrpc:"2.0",id:i,method:m,params:p},"*")})}
function note(m,p){parent.postMessage({jsonrpc:"2.0",method:m,params:p||{}},"*")}
function size(){var h=document.documentElement.scrollHeight;note("ui/notifications/size-changed",{width:document.documentElement.scrollWidth,height:h})}
window.addEventListener("message",function(e){if(e.source!==parent)return;var m=e.data;if(!m||m.jsonrpc!=="2.0")return;
  if(m.id!=null&&pend[m.id]&&!m.method){var p=pend[m.id];delete pend[m.id];m.error?p.rej(m.error):p.res(m.result);return}
  if(m.method==="ui/notifications/tool-result")render(fromResult(m.params));
  if(m.method==="ui/resource-teardown"&&m.id!=null)parent.postMessage({jsonrpc:"2.0",id:m.id,result:{}},"*");
});
if(parent!==window)req("ui/initialize",{protocolVersion:"2026-01-26",appInfo:{name:"alucard-replay-chart",version:"1.0.0"},clientInfo:{name:"alucard-replay-chart",version:"1.0.0"},appCapabilities:{availableDisplayModes:["inline"]},capabilities:{}}).then(function(){note("ui/notifications/initialized",{})},function(){note("ui/notifications/initialized",{})});

// ChatGPT Apps SDK
function oa(){if(window.openai&&window.openai.toolOutput)render(window.openai.toolOutput)}
oa();window.addEventListener("openai:set_globals",oa);
// Local preview: #data=<url-encoded JSON>
if(location.hash.indexOf("#data=")===0){try{render(JSON.parse(decodeURIComponent(location.hash.slice(6))))}catch(e){}}
window.__alucardRender=render;
})();
</script></body></html>`;
