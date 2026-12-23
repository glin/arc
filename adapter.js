(()=>{function Q(t,e,n){if(t.length<=e)return t;let o=t.slice(0,Math.max(0,e-n.length)),r=o.charCodeAt(o.length-1);return r>=55296&&r<=56319&&(o=o.slice(0,-1)),o+n}var It=/[\p{Cc}\p{Cf}\p{Cs}]/gu,_t=/[\u200c\u200d\u{e0020}-\u{e007f}]/u,Nt=/\u200d+$/u,Dt=/[^\p{White_Space}\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}]/u;function Z(t,e){if(typeof t!="string")return"";let r=t.normalize("NFC").replace(/\p{White_Space}+/gu," ").replace(It,s=>_t.test(s)?s:"").normalize("NFC").trim(),a=Q(r,e,"").replace(Nt,"").trim();return Dt.test(a)?a:""}function M(t){return t.toLocaleLowerCase()}function z(t){return t===1?"carried by one session":`carried by ${t} sessions`}var Ot=20,Wt=500,$t=2;function te(t){return Z(t,40)}function Ce(t,e){let n=[],o=new Set;for(let r of t){let a=te(r);if(!a)continue;let s=M(a),u=e.get(s);if(u===void 0&&e.set(s,a),!o.has(s)&&(o.add(s),n.push(u??a),n.length===Ot))break}return n}function ne(t,e){let n=Object.prototype.hasOwnProperty.call(t,e)?t[e]:null;return Array.isArray(n)?[...n]:[]}function Te(t,e,n){let o=!!e&&e!=="__proto__"&&Ce(n,new Map).length>0,r=[];for(let[l,c]of Object.entries(t))l!==e&&l!=="__proto__"&&r.push([l,c]);let a=Wt-(o?1:0),s=new Map,u={};for(let[l,c]of r.slice(Math.max(0,r.length-Math.max(0,a)))){u[l]=[...c];for(let d of c){let m=M(d);s.has(m)||s.set(m,d)}}return o&&(u[e]=Ce(n,s)),u}function Ft(t){let e=t.slice(0,$t),n=t.slice(e.length);return{chips:e,more:n.length?`+${n.length}`:null,rest:n}}function Ae(t,e){let{chips:n,more:o,rest:r}=Ft(t);return{labels:[...t],labelChips:n,labelsMore:o,labelsMoreName:r.length?r.join(", "):null,labelClause:t.length?`${e} ${t.join(", ")}`:null}}function re(t){let e=new Map;for(let[n,o]of Object.entries(t)){if(!n||n==="__proto__"||!Array.isArray(o))continue;let r=new Set;for(let a of o){let s=te(a);if(!s)continue;let u=M(s);if(r.has(u))continue;r.add(u);let l=e.get(u);l?l.count+=1:e.set(u,{name:s,count:1})}}return[...e.values()].sort((n,o)=>o.count-n.count||n.name.localeCompare(o.name)).map(n=>({...n,countName:z(n.count)}))}function Ht(t,e){let n=re(t),o=new Map(n.map(s=>[M(s.name),s])),r=new Set,a=[];for(let s of ne(t,e)){let u=te(s);if(!u)continue;let l=M(u),c=o.get(l);!c||r.has(l)||(r.add(l),a.push({...c,applied:!0}))}for(let s of n)r.has(M(s.name))||a.push({...s,applied:!1});return a}function Me(t,e,n,o,r=n){let a=e.find(s=>s.id===n)?.label??n;return{type:"labelEditor",session:r,heading:`${o} ${a}`,rows:Ht(t,n)}}function Ee(t,e,n,o=0,r=new Map){if(e.has(t.key)||t.promptId!==void 0&&r.get(t.key)===t.promptId)return!0;let a=n.get(t.sessionId)??o;return a>0&&t.startedAt<=a}function Le(t,e,n,o=0,r=new Map){let a=e instanceof Set?e:new Set(e),s=new Map;for(let l of t){if(l.kind!=="turn"||l.origin==="scheduled"||!Ee(l,a,n,o))continue;let c=s.get(l.sessionId);(c===void 0||l.startedAt>c)&&s.set(l.sessionId,l.startedAt)}let u=new Map;for(let l of t){if(l.kind!=="turn"||(u.has(l.sessionId)||u.set(l.sessionId,0),l.origin==="scheduled"||Ee(l,a,n,o,r)))continue;let c=s.get(l.sessionId);c!==void 0&&l.startedAt<=c||u.set(l.sessionId,u.get(l.sessionId)+1)}return u}var Pe="-v\\d+(?::\\d+)?",Ar=new RegExp(`^(?:${Pe}|@[\\w-]+)$`),Mr=new RegExp(`${Pe}$`);var Ut=/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;function Ie(t){let e=Ut.exec(t);return e?{release:[Number(e[1]),Number(e[2]),Number(e[3])],prerelease:e[4]?e[4].split("."):[]}:null}var v={kind:"recorded",sources:["https://platform.claude.com/docs/en/build-with-claude/prompt-caching","https://docs.aws.amazon.com/bedrock/latest/userguide/prompt-caching.html"]},O={prefixes:/^(?:global|[a-z]{2})?$/,regionalMultiplier:1.1,window:272e3,cachePolicy:{kind:"documented",lifetime:"30m",sources:["https://docs.aws.amazon.com/bedrock/latest/userguide/prompt-caching.html"]}};var _e=[{effortChangeKeepsCache:/^claude-fable-5-2(?:-\d{8})?(?:\[[^\]]+\])?$/,pattern:/^claude-(fable|mythos)-5-2(?:-\d{8})?(?:\[[^\]]+\])?$/,rate:{input:8,cacheRead:.2,output:40},fast:{input:16,cacheRead:.4,output:80},cachePolicy:v,window:1e6},{effortChangeKeepsCache:/^claude-fable-5-1(?:-\d{8})?(?:\[[^\]]+\])?$/,pattern:/^claude-(fable|mythos)-5-1(?:-\d{8})?(?:\[[^\]]+\])?$/,rate:{input:10,cacheRead:.25,output:50},cachePolicy:v,window:1e6},{pattern:/^claude-(fable|mythos)-5(?:-\d{8})?(?:\[[^\]]+\])?$/,rate:{input:10,output:50},cachePolicy:v,window:1e6},{effortChangeKeepsCache:!0,pattern:/^claude-opus-5-6(?:-\d{8})?(?:\[[^\]]+\])?$/,rate:{input:4,cacheRead:.2,output:20},fast:{input:8,cacheRead:.4,output:40},cachePolicy:v,window:1e6},{effortChangeKeepsCache:!0,pattern:/^claude-opus-5-5(?:-\d{8})?(?:\[[^\]]+\])?$/,rate:{input:4,cacheRead:.2,output:20},fast:{input:8,cacheRead:.4,output:40},cachePolicy:v,window:1e6},{pattern:/^claude-opus-(5|4-8)(?:-\d{8})?(?:\[[^\]]+\])?$/,rate:{input:5,output:25},fast:{input:10,output:50},cachePolicy:v,window:1e6},{pattern:/^claude-opus-(4-7|4-6)(?:-\d{8})?(?:\[[^\]]+\])?$/,rate:{input:5,output:25},cachePolicy:v,window:1e6},{pattern:/^claude-opus-4-5(?:-\d{8})?(?:\[[^\]]+\])?$/,rate:{input:5,output:25},cachePolicy:v,window:2e5},{effortChangeKeepsCache:!0,pattern:/^claude-sonnet-5-6(?:-\d{8})?(?:\[[^\]]+\])?$/,rate:{input:2,cacheRead:.1,output:10},cachePolicy:v,window:1e6},{effortChangeKeepsCache:!0,pattern:/^claude-sonnet-5-5(?:-\d{8})?(?:\[[^\]]+\])?$/,rate:{input:2,cacheRead:.1,output:10},cachePolicy:v,window:1e6,effectiveDate:"2026-10-07"},{pattern:/^claude-sonnet-5(?:-\d{8})?(?:\[[^\]]+\])?$/,rate:{input:2,output:10},cachePolicy:v,window:1e6,effectiveDate:"2026-08-10"},{pattern:/^claude-sonnet-4-6(?:-\d{8})?(?:\[[^\]]+\])?$/,rate:{input:3,output:15},cachePolicy:v,window:1e6},{pattern:/^claude-sonnet-4-5(?:-\d{8})?(?:\[[^\]]+\])?$/,rate:{input:3,output:15},cachePolicy:v,window:2e5},{effortChangeKeepsCache:!0,pattern:/^claude-haiku-5-5(?:-\d{8})?(?:\[[^\]]+\])?$/,rate:{input:.1,output:.5},longContext:{threshold:1e5,inputMultiplier:5,outputMultiplier:5},cachePolicy:v,window:1e6,effectiveDate:"2026-10-07"},{pattern:/^claude-haiku-4-5(?:-\d{8})?(?:\[[^\]]+\])?$/,rate:{input:1,output:5},cachePolicy:v,window:2e5},{pattern:/^gpt-6\.3-astra$/,rate:{input:8,cacheWrite30m:10,cacheRead:.4,output:40},window:105e4,cachePolicy:{kind:"documented",lifetime:"30m",sources:["https://developers.openai.com/api/docs/guides/prompt-caching"]},providers:["openai"],serviceTierMultipliers:{fast:2,priority:2,batch:.5},maxPricedContext:272e3,longContext:{threshold:272e3,inputMultiplier:2,outputMultiplier:1.5},bedrock:{prefixes:/^(?:us|global)?$/,regionalMultiplier:1.1,window:105e4,cachePolicy:{kind:"documented",lifetime:"30m",sources:["https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-6-3-astra.html"]},effectiveDate:null}},{pattern:/^gpt-6\.2-astra$/,rate:{input:8,cacheWrite30m:10,cacheRead:.4,output:40},window:105e4,cachePolicy:{kind:"documented",lifetime:"30m",sources:["https://developers.openai.com/api/docs/guides/prompt-caching"]},providers:["openai"],serviceTierMultipliers:{fast:2,priority:2,batch:.5,ultrafast:6},serviceTierPromotions:{ultrafast:{before:"2027-03-01T08:00:00Z",multiplier:3}},maxPricedContext:272e3,longContext:{threshold:272e3,inputMultiplier:2,outputMultiplier:1.5},bedrock:{prefixes:/^(?:us|global)?$/,regionalMultiplier:1.1,window:105e4,cachePolicy:{kind:"documented",lifetime:"30m",sources:["https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-6-2-astra.html"]},effectiveDate:null,serviceTierMultipliers:{ultrafast:6},serviceTierPromotions:{ultrafast:{before:"2027-03-01T08:00:00Z",multiplier:3}}}},{pattern:/^gpt-6\.2-sol$/,rate:{input:2,cacheWrite30m:2.5,cacheRead:.1,output:10},window:105e4,cachePolicy:{kind:"documented",lifetime:"30m",sources:["https://developers.openai.com/api/docs/guides/prompt-caching"]},providers:["openai"],serviceTierMultipliers:{fast:2,priority:2,batch:.5,ultrafast:6},serviceTierPromotions:{ultrafast:{before:"2027-03-01T08:00:00Z",multiplier:3}},maxPricedContext:272e3,longContext:{threshold:272e3,inputMultiplier:2,outputMultiplier:1.5},bedrock:{prefixes:/^(?:us|global)?$/,regionalMultiplier:1.1,window:105e4,cachePolicy:{kind:"documented",lifetime:"30m",sources:["https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-6-2-sol.html"]},effectiveDate:null}},{pattern:/^gpt-6-astra$/,rate:{input:10,cacheWrite30m:12.5,cacheRead:1,output:50},window:105e4,cachePolicy:{kind:"documented",lifetime:"30m",sources:["https://developers.openai.com/api/docs/guides/prompt-caching"]},providers:["openai"],serviceTierMultipliers:{fast:2,priority:2,flex:.5,batch:.5,ultrafast:6},maxPricedContext:272e3,longContext:{threshold:272e3,inputMultiplier:2,outputMultiplier:1.5},bedrock:{prefixes:/^(?:us|global)?$/,regionalMultiplier:1.1,window:105e4,cachePolicy:{kind:"unknown",sources:["https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-6-astra.html"]},effectiveDate:null}},{pattern:/^gpt-6\.1-sol$/,rate:{input:2,cacheWrite30m:2.5,cacheRead:.1,output:10},window:105e4,cachePolicy:{kind:"documented",lifetime:"30m",sources:["https://developers.openai.com/api/docs/guides/prompt-caching"]},providers:["openai"],serviceTierMultipliers:{fast:2,priority:2,flex:.5,batch:.5,ultrafast:6},maxPricedContext:272e3,longContext:{threshold:272e3,inputMultiplier:2,outputMultiplier:1.5},bedrock:{prefixes:/^(?:us|global)?$/,regionalMultiplier:1.1,window:1e6,cachePolicy:{kind:"documented",lifetime:"30m",sources:["https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-6-1-sol.html"]},effectiveDate:"2026-09-29"}},{pattern:/^gpt-6\.1-terra$/,rate:{input:1,cacheWrite30m:1.25,cacheRead:.05,output:5},window:105e4,cachePolicy:{kind:"documented",lifetime:"30m",sources:["https://developers.openai.com/api/docs/guides/prompt-caching"]},providers:["openai"],serviceTierMultipliers:{fast:2,priority:2,flex:.5,batch:.5},maxPricedContext:272e3,longContext:{threshold:272e3,inputMultiplier:2,outputMultiplier:1.5},bedrock:{prefixes:/^(?:us|global)?$/,regionalMultiplier:1.1,window:105e4,cachePolicy:{kind:"documented",lifetime:"30m",sources:["https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-6-1-terra.html"]},effectiveDate:null}},{pattern:/^gpt-6-sol$/,rate:{input:2,cacheWrite30m:2.5,cacheRead:.2,output:10},window:105e4,cachePolicy:{kind:"documented",lifetime:"30m",sources:["https://developers.openai.com/api/docs/guides/prompt-caching"]},providers:["openai"],serviceTierMultipliers:{fast:2,priority:2,flex:.5,batch:.5},maxPricedContext:272e3,longContext:{threshold:272e3,inputMultiplier:2,outputMultiplier:1.5},bedrock:{...O,effectiveDate:"2026-09-22"}},{pattern:/^gpt-6-luna$/,rate:{input:.1,cacheWrite30m:.125,cacheRead:.01,output:.5},window:105e4,cachePolicy:{kind:"documented",lifetime:"30m",sources:["https://developers.openai.com/api/docs/guides/prompt-caching"]},providers:["openai"],serviceTierMultipliers:{fast:2,priority:2,flex:.5,batch:.5},maxPricedContext:272e3,longContext:{threshold:272e3,inputMultiplier:2,outputMultiplier:1.5},bedrock:{...O,effectiveDate:"2026-09-22"}},{pattern:/^gpt-5\.5(?:-2026-04-23)?$/,rate:{input:5,cacheRead:.5,output:30},window:105e4,cachePolicy:{kind:"documented",lifetime:"30m",sources:["https://developers.openai.com/api/docs/guides/prompt-caching"]},providers:["openai"],serviceTierMultipliers:{fast:2.5,priority:2.5,flex:.5,batch:.5},serviceTierBands:{fast:["short"],priority:["short"]},maxPricedContext:272e3,longContext:{threshold:272e3,inputMultiplier:2,outputMultiplier:1.5}},{pattern:/^gpt-5\.4(?:-2026-03-05)?$/,serviceTierRates:{flex:{short:{input:1.25,output:7.5,cacheRead:.13},long:{input:2.5,output:11.25,cacheRead:.25}},batch:{short:{input:1.25,output:7.5,cacheRead:.13},long:{input:2.5,output:11.25,cacheRead:.25}}},rate:{input:2.5,cacheRead:.25,output:15},window:105e4,cachePolicy:{kind:"documented",lifetime:"5m",sources:["https://developers.openai.com/api/docs/guides/prompt-caching"]},providers:["openai"],serviceTierMultipliers:{fast:2,priority:2,flex:.5,batch:.5},serviceTierBands:{fast:["short"],priority:["short"]},maxPricedContext:272e3,longContext:{threshold:272e3,inputMultiplier:2,outputMultiplier:1.5}},{pattern:/^gpt-5\.6(?:-sol)?$/,promotion:{until:"2026-11-21",standard:{input:5,cacheWrite30m:6.25,cacheRead:.5,output:30},note:"OpenAI held gpt-5.6-sol at $4/$20 at least to this date, against a standard $5/$30. Review the published source before changing rates. Retain this promotion metadata and its promotional rates."},rate:{input:4,cacheWrite30m:5,cacheRead:.4,output:20},window:272e3,cachePolicy:{kind:"documented",lifetime:"30m",sources:["https://developers.openai.com/api/docs/guides/prompt-caching"]},providers:["openai"],serviceTierMultipliers:{fast:2,priority:2,flex:.5,batch:.5},maxPricedContext:272e3,longContext:{threshold:272e3,inputMultiplier:2,outputMultiplier:1.5},bedrock:{...O,model:"gpt-5.6-sol",effectiveDate:"2026-08-21",profileEffectiveDate:"2026-08-20"}},{pattern:/^gpt-5\.6-terra$/,rate:{input:2,cacheWrite30m:2.5,cacheRead:.2,output:12},window:272e3,cachePolicy:{kind:"documented",lifetime:"30m",sources:["https://developers.openai.com/api/docs/guides/prompt-caching"]},providers:["openai"],serviceTierMultipliers:{fast:2,priority:2,flex:.5,batch:.5},maxPricedContext:272e3,longContext:{threshold:272e3,inputMultiplier:2,outputMultiplier:1.5},bedrock:{...O,effectiveDate:"2026-07-30",profileEffectiveDate:"2026-08-20"}},{pattern:/^gpt-5\.6-luna$/,rate:{input:.2,cacheWrite30m:.25,cacheRead:.02,output:1.2},window:272e3,cachePolicy:{kind:"documented",lifetime:"30m",sources:["https://developers.openai.com/api/docs/guides/prompt-caching"]},providers:["openai"],serviceTierMultipliers:{fast:2,priority:2,flex:.5,batch:.5},maxPricedContext:272e3,longContext:{threshold:272e3,inputMultiplier:2,outputMultiplier:1.5},bedrock:{...O,effectiveDate:"2026-07-30",profileEffectiveDate:"2026-08-20"}}],Dr=_e.flatMap(t=>t.promotion?[{pattern:t.pattern,promo:t.promotion}]:[]),Or=[...new Set(_e.flatMap(t=>[t.serviceTierPromotions,t.bedrock?.serviceTierPromotions].flatMap(e=>Object.values(e??{}).map(n=>Date.parse(n.before)))))].sort((t,e)=>t-e);var Bt="codex-auto-review",Wr={[Bt]:"gpt-5.4"};var $r=Ie("2.1.347");var Fr={"5m":5*6e4,"30m":30*6e4,"1h":60*6e4};var oe="…",W=6e3;function Ne(t){return!!t&&/^\S{1,200}$/.test(t)}var zt=200,$=2e3,Gt=/^answer:\d{1,4}$/,Yt=/^prompt:\d{1,4}$/;function Xt(t){return t==="prompt"||t==="summary"||typeof t=="string"&&Gt.test(t)||typeof t=="string"&&Yt.test(t)||typeof t=="string"&&t.startsWith("said:")&&Ne(t.slice(5))?t:"summary"}function Jt(t){if(!t||typeof t!="object"||Array.isArray(t))return null;let e=t,n=(d,m)=>typeof d=="string"?Q(d,m,oe):"",o=d=>typeof d=="number"&&Number.isFinite(d)?d:null,r=n(e.id,$),a=n(e.sessionId,$),s=n(e.turnKey,$),u=n(e.note,W).trim(),l=o(e.at),c=o(e.turnAt);return!r||!a||!s||!u||l===null||c===null?null:{id:r,sessionId:a,turnKey:s,part:Xt(e.part),quote:n(e.quote,W),...typeof e.matchQuote=="string"?{matchQuote:n(e.matchQuote,W)}:{},offset:typeof e.offset=="number"&&Number.isFinite(e.offset)&&e.offset>=0?Math.trunc(e.offset):void 0,note:u,headline:n(e.headline,$),sessionTitle:n(e.sessionTitle,$),turnAt:c,at:l}}function N(t){let e=[];if(Array.isArray(t))for(let n of t){let o=Jt(n);o&&e.push(o)}return e.slice(Math.max(0,e.length-zt))}function De(t,e){if(!e||typeof e!="object")return[...t];let n=e;if(n.op==="clear"){let s=typeof n.sessionId=="string"?n.sessionId:"";return s?N(t.filter(u=>u.sessionId!==s)):[...t]}if(n.op==="delete"){let s=typeof n.id=="string"?n.id:"";return s?N(t.filter(u=>u.id!==s)):[...t]}if(n.op!=="write")return[...t];let[o]=N([n.note]);if(!o)return[...t];let r=t.findIndex(s=>s.id===o.id),a=[...t];return r<0?a.push(o):a[r]=o,N(a)}function Oe(){return{places:[],at:-1}}function ie(t){return t.at>=0&&t.at<t.places.length?t.places[t.at]:null}function Zt(t){return t.at>0}function en(t){return t.at>=0&&t.at<t.places.length-1}function We(t,e){if(!e||ie(t)===e)return t;let n=t.places.slice(0,t.at+1);return n.push(e),tn({places:n,at:n.length-1})}function $e(t){return Zt(t)?{places:t.places,at:t.at-1}:null}function Fe(t){return en(t)?{places:t.places,at:t.at+1}:null}function tn(t){if(t.places.length<=50)return t;let e=t.places.length-50;return{places:t.places.slice(e),at:t.at-e}}function He(t){return/^Mac/.test(t||"")}function Ue(t,e){return He(e)?!!t.metaKey&&!t.ctrlKey:!!t.ctrlKey&&!t.metaKey}function Be(t,e){return!t||t.key!=="Enter"||t.altKey||t.shiftKey?!1:Ue(t,e)}var nn="`",Eo=nn.repeat(3);function qe(t,e){if(t.defaultPrevented||t.isComposing||t.keyCode===229||t.metaKey)return null;if(/^Win/.test(e))return!t.altKey||t.ctrlKey||t.shiftKey?null:t.key==="ArrowLeft"?"goBack":t.key==="ArrowRight"?"goForward":null;if((t.key==="-"||t.code==="Minus")&&t.ctrlKey){if(t.shiftKey&&!t.altKey)return"goForward";if(!t.shiftKey&&t.altKey===!/^Mac/.test(e))return"goBack"}return null}var F={unit:"hour",count:1},rn="label",Ve="find",Qe="in",on=["both","prompt","summary"],je={response:"summary",answer:"summary",reply:"summary",ask:"prompt",me:"prompt"},ze="is",sn=["input","unread","read","running","warm","active","needsyou","archived","agentrun"],Ke={waiting:"input",blocked:"input"},H="active",an=[{prefix:"id",field:"session"},{prefix:"session",field:"session"},{prefix:"agent",field:"agent"},{prefix:"title",field:"title"},{prefix:rn,field:"labels"},{prefix:"cost",field:"cost"},{prefix:"cache-expiry",field:"cache-expiry"},{prefix:ze,field:"status"},{prefix:H,field:"active"}],ln=["cost","cache-expiry"],G="-",un=/\s/,cn=/^(>|<)(\d+(?:\.\d+)?)$/,dn=/^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i,pn=/^(\d+)([hd])$/,Ge="today",fn=3600*1e3,Do=24*fn;function se(t){let e=t.toLowerCase();if(e===Ge)return{unit:"today"};let n=pn.exec(e),o=n?Number(n[1]):0;return!n||!Number.isSafeInteger(o)||o<1?null:{unit:n[2]==="h"?"hour":"day",count:o}}function Y(t){return t.unit==="today"?Ge:`${t.count}${t.unit==="hour"?"h":"d"}`}function mn(t){let e=dn.exec(t);if(!e)return null;let n=e[2]??"",o=e[3]?Number(e[3]):0;if(!Number.isSafeInteger(o))return null;let r=`${e[1]}${n}`.replace(/^0+/,"");if(!r)return{digits:"0",exponent:0};let a=o-n.length;for(;r.endsWith("0");)r=r.slice(0,-1),a++;return{digits:r,exponent:a}}function gn(t){let e=[],n="",o=-1,r=!1,a=!1,s=!1,u=l=>{o!==-1&&e.push({text:n,start:o,end:l,quoted:a,quotedHead:s}),n="",o=-1,a=!1,s=!1};for(let l=0;l<t.length;l++){let c=t[l];if(!r&&un.test(c)){u(l);continue}if(o===-1&&(o=l,s=c==='"'),c==='"'){if(a=!0,r&&t[l+1]==='"'){n+='"',l++;continue}r=!r;continue}n+=c}return u(t.length),e}function Ye(t){let e=t.indexOf(":");return e>0?t.slice(0,e).toLowerCase():""}function hn(t){let e=Ye(t);return e===Ve||e===Qe}function yn(t){if(t.quotedHead)return null;let e=!t.quotedHead&&t.text.startsWith("-"),n=e?t.text.slice(1):t.text,o=Ye(n);if(o!=="session"&&o!=="id")return null;let r=n.slice(n.indexOf(":")+1),a=/^(claude|codex):(.+)$/i.exec(r),s=a?a[1].toLowerCase():"any",u=a?a[2]:r,l={any:new Set,claude:new Set,codex:new Set},c=!u||/[\s:/\\]/.test(u);return c||l[s].add(u),{field:"session",needle:r,identities:l,...o==="id"?{shorthand:!0}:{},...e?{negated:!0}:{},...c?{invalid:!0}:{}}}function Xe(t){return ae(t).terms.some(e=>e.invalid)?"Use session IDs or prefixes of at least eight characters. Join positive selectors with OR.":null}function*bn(t,e){for(let n=0;n<t.length;n++){if(t[n].text!=="OR"||t[n].quoted)continue;let o=n-1,r=n+1;for(;o>=0&&t[o].text==="OR"&&!t[o].quoted;)o--;for(;r<t.length&&t[r].text==="OR"&&!t[r].quoted;)r++;!e[o]&&!e[r]||(yield{at:n,left:o,right:r})}}function ae(t){let e={terms:[],find:[],where:"both",unknownWhere:[],unknownIs:[]},n=!1,o=gn(t),r=o.map(yn),a=new Set;for(let{at:u,left:l,right:c}of bn(o,r)){let d=r[l],m=r[c];if(l!==u-1||c!==u+1||!d||!m||d.negated||m.negated||d.invalid||m.invalid){e.terms.push({field:"session",needle:"",invalid:!0}),a.add(u);continue}m.shorthand&&(d.shorthand=!0);for(let p of["any","claude","codex"])for(let f of m.identities[p])d.identities[p].add(f);r[c]=d,a.add(l),a.add(u)}for(let u=0;u<o.length;u++){if(a.has(u))continue;if(r[u]){e.terms.push(r[u]);continue}let{text:l,quoted:c,quotedHead:d}=o[u];if(!l||!d&&l===G||!d&&l.startsWith(G+G))continue;let m=!d&&l[0]===G&&!hn(l.slice(1)),p=m?l.slice(1):l,f=m?{negated:!0}:{},g=p.toLowerCase(),w=p.indexOf(":"),E=w>0?p.slice(0,w).toLowerCase():"",S=w>0?p.slice(w+1):"",x=S.toLowerCase();if(E===Ve){n=!0,x&&e.find.push(x);continue}if(E===Qe){let R=on.find(b=>b===x)||(Object.prototype.hasOwnProperty.call(je,x)?je[x]:void 0);R?e.where=R:x&&e.unknownWhere.push(x);continue}if(E===H){let R=c||!S?null:se(S);R?e.terms.push({field:"active",needle:Y(R),activeWindow:R,...f}):S&&e.terms.push({field:"active",needle:S,...f});continue}if(E===ze){let R=sn.find(b=>b===x)||(Object.prototype.hasOwnProperty.call(Ke,x)?Ke[x]:void 0);R?e.terms.push({field:"status",needle:R,...f}):x&&e.unknownIs.push(l);continue}let T=an.find(R=>R.prefix===E&&!(d&&R.field==="session"));if(T){if(ln.includes(T.field)){let R=c?null:cn.exec(S),b=R?mn(R[2]):null;e.terms.push({field:T.field,needle:S,...f,...R&&b?{comparison:{operator:R[1],threshold:b}}:{}});continue}S&&e.terms.push({field:T.field,needle:T.field==="labels"?S:x,...f});continue}n?e.find.push(g):e.terms.push({field:"title",needle:g,plain:!0,...f})}let s=e.terms.filter(u=>u.field==="session"&&u.shorthand&&!u.negated&&!u.invalid);if(s.length>1){let u=s[0];for(let l of s.slice(1))for(let c of["any","claude","codex"])for(let d of l.identities[c])u.identities[c].add(d);e.terms=e.terms.filter(l=>!s.includes(l)||l===u)}return e}function Je(t,e,n,o){return t!==!1&&!e&&(n||o)?!1:t}var Ze={productName:"Arc",repositoryName:"arc",publisher:"glin",extensionName:"arc",extensionId:"glin.arc",commandPrefix:"arc",settingsSection:"arc",panelType:"arc.panel",panelStateKey:"arc.panelState",homeDirectory:".arc",snapshotsDirectory:"snapshots",environmentPrefix:"ARC_",visualizationScheme:"arc-visualization:",sessionScheme:"arc-session:",cliPackageName:"@glin/arc",cliExecutable:"arc",vsixFileName:"arc.vsix",baselineScheme:"arc-baseline",patchScheme:"arc-patch"};function Rn(t){return t.length>0&&!/[\s\u0000-\u001f\u007f-\u009f\\/?#]/u.test(t)}function et(t){let e=t.trimStart(),n=Ze.sessionScheme;if(e.slice(0,n.length).toLowerCase()!==n)return{kind:"other"};try{let o=decodeURIComponent(e.slice(n.length));return Rn(o)?{kind:"session",session:o}:{kind:"invalid"}}catch{return{kind:"invalid"}}}function xn(t,e){if(!t.trim())return!0;let n=p=>{throw new Error(`The menu stand-in cannot read the when clause "${t}": ${p}.`)},o=[],r=/\s*('[^']*'|==|!=|&&|\|\||[!()]|[A-Za-z_][\w.:-]*)/y;for(;r.lastIndex<t.length&&t.slice(r.lastIndex).trim();){let p=r.lastIndex,f=r.exec(t);f||n(`unsupported text at "${t.slice(p).trim()}"`),o.push(f[1])}let a=p=>p!==void 0&&/^[A-Za-z_]/.test(p),s=0,u=p=>p?.startsWith("'")?p.slice(1,-1):(a(p)||n(`a comparison has no value after "${o[s-2]} ${o[s-1]}"`),p==="true"?!0:p==="false"?!1:p),l=()=>{let p=o[s++];if(p==="("){let g=d();return o[s++]!==")"&&n("a parenthesis is not closed"),g}if(p==="!")return!l();a(p)||n(p===void 0?"it ends early":`unexpected "${p}"`);let f=e[p];if(o[s]==="=="||o[s]==="!="){let g=o[s++]==="==",w=u(o[s++]);return(f===w||String(f)===String(w))===g}return!!f},c=()=>{let p=l();for(;o[s]==="&&";)s++,p=l()&&p;return p},d=()=>{let p=c();for(;o[s]==="||";)s++,p=c()||p;return p},m=d();return s<o.length&&n(`unexpected "${o[s]}"`),m}function wn(t,e){let n=new Map;for(let o of t){if(!xn(o.when,e))continue;let[r,a]=o.group.split("@"),s=n.get(r)??[];s.push({order:Number(a)||0,entry:o}),n.set(r,s)}return[...n.keys()].sort((o,r)=>o==="navigation"?-1:r==="navigation"?1:o<r?-1:o>r?1:0).map(o=>n.get(o).sort((r,a)=>r.order-a.order).map(r=>r.entry))}function vn(t){let e=[];for(let n=t;n;n=n.parentElement){let o=n.dataset?.vscodeContext;if(o)try{e.push(JSON.parse(o))}catch{}}return Object.assign({},...e.reverse())}function tt(t,e,n){let o=t.defaultView,r=null;o.addEventListener("contextmenu",a=>{let s=a.target instanceof Element?a.target:null;if(!s||s.closest(".demo-menu"))return;r?.(!1);let u=vn(s),l=wn(e,u);if(!l.length)return;a.preventDefault();let c=t.activeElement instanceof HTMLElement?t.activeElement:null,d=t.createElement("div");d.className="demo-menu",d.setAttribute("role","menu"),l.forEach((b,V)=>{if(V){let P=t.createElement("div");P.setAttribute("role","separator"),d.append(P)}for(let P of b){let _=t.createElement("button");_.type="button",_.setAttribute("role","menuitem"),_.tabIndex=-1,_.textContent=P.title,_.addEventListener("click",()=>{r?.(!0),n(P.command,u)}),d.append(_)}}),t.body.append(d);let m=Array.from(d.querySelectorAll('[role="menuitem"]')),p=s.getBoundingClientRect(),f=a.clientX===0&&a.clientY===0,g=f?p.left:a.clientX,w=f?p.bottom:a.clientY,E=d.offsetWidth,S=d.offsetHeight;d.style.left=`${Math.max(0,g+E>o.innerWidth?o.innerWidth-E:g)}px`,d.style.top=`${Math.max(0,w+S>o.innerHeight?w-S:w)}px`;let x=b=>{(!(b.target instanceof Node)||!d.contains(b.target))&&r?.(!1)},T=b=>{d.remove(),t.removeEventListener("pointerdown",x,!0),o.removeEventListener("blur",R),r=null,b&&c?.isConnected&&c.focus()},R=()=>T(!1);r=T,t.addEventListener("pointerdown",x,!0),o.addEventListener("blur",R),d.addEventListener("keydown",b=>{let V=m.indexOf(t.activeElement),P=b.key==="ArrowDown"?(V+1)%m.length:b.key==="ArrowUp"?(V-1+m.length)%m.length:b.key==="Home"?0:b.key==="End"?m.length-1:-1;P>=0?(b.preventDefault(),m[P].focus()):(b.key==="Escape"||b.key==="Tab")&&(b.preventDefault(),T(!0))}),m[0].focus()})}var le=[["toolCallTokens","Tool calls"],["toolResultTokens","Tool results"],["attachmentTokens","Attachments"],["assistantMessageTokens","Assistant messages"],["userMessageTokens","User messages"],["redirectedContextTokens","Redirected context"],["unattributedTokens","Unattributed"]],Sn=new Map([["prompt_snapshot","System prompt"],["skill_listing","Skills"],["instructions","Memory files"],["mcp_instructions_delta","MCP server instructions"]]);function nt(t){return t==="pending-tools"||t==="awaiting-measurement"}function A(t){return typeof t=="string"&&t.length<=256*2&&Array.from(t).length<=256}function y(t){return typeof t=="number"&&Number.isSafeInteger(t)&&t>=0}function U(t){if(!t||typeof t!="object")return!1;let e=t;return A(e.session)&&!!e.session&&A(e.model)&&A(e.source)&&(e.provider==="claude"||e.provider==="codex")&&y(e.generation)&&y(e.request)}function X(t,e="unavailable"){return{...t,status:e,capturedAt:Date.now(),measurement:"provider-estimate",used:null,capacity:null,remaining:null,reserve:null,categories:[]}}function rt(t,e,n=Date.now()){if(e.provider==="codex")return Tn(t,e,n);let o=X(e);if(!U(e)||e.provider!=="claude"||!t||typeof t!="object")return o;let r=t;if(!y(r.totalTokens)||!y(r.rawMaxTokens)||r.rawMaxTokens===0||!A(r.model)||!Array.isArray(r.categories)||r.categories.length>32)return o;let a=[],s=new Set,u=null,l=null;for(let f of r.categories){if(!f||typeof f!="object")return o;let g=f;if(!A(g.name)||!g.name.trim()||!y(g.tokens)||typeof g.kind!="string"||!["used","free","buffer","deferred"].includes(g.kind))return o;let w=g.name;if(s.has(w))return o;s.add(w),g.kind==="used"&&a.push({key:w,name:g.name,tokens:g.tokens,relationship:"used"}),g.kind==="free"&&(u=(u??0)+g.tokens),g.kind==="buffer"&&(l=(l??0)+g.tokens)}let c=a.reduce((f,g)=>f+g.tokens,0);if(!y(c)||u!==null&&!y(u)||l!==null&&!y(l))return o;a.sort((f,g)=>g.tokens-f.tokens);let d=a.find(f=>f.key==="Messages"),m=r.messageBreakdown,p;return d&&m&&typeof m=="object"&&(p=Cn(m,d.tokens,a)),{...e,model:r.model,capturedAt:n,measurement:"provider-estimate",status:c===r.totalTokens?"available":"mismatch",used:r.totalTokens,capacity:r.rawMaxTokens,remaining:u,reserve:l,categories:a,...p?{messageBreakdown:p}:{}}}function Cn(t,e,n){let o=[];for(let[l,c]of le){let d=t[l];if(!y(d))return;o.push({key:l,name:c,tokens:d})}let r=o.find(l=>l.key==="attachmentTokens"),a=kn(t.attachmentsByType,r.tokens,n);if(a===void 0)return;let s=o.reduce((l,c)=>l+c.tokens,0);if(!y(s))return;if(s===e)return o;r.tokens-=a;let u=s-a;if(!(u>e)&&!o.every(l=>l.key==="unattributedTokens"||l.tokens===0))return o.find(l=>l.key==="unattributedTokens").tokens+=e-u,o}function kn(t,e,n){if(t===void 0)return 0;if(!Array.isArray(t)||t.length>64)return;let o=new Set,r=0,a=0;for(let s of t){if(!s||typeof s!="object")return;let{name:u,tokens:l}=s;if(!A(u)||!y(l)||o.has(u))return;o.add(u),r+=l;let c=Sn.get(u);c&&n.some(d=>d.key===c)&&(a+=l)}return y(r)&&r===e?a:void 0}function Tn(t,e,n){let o=X(e);if(!U(e)||!t||typeof t!="object")return o;let r=t;if(r.kind==="codex-context-unavailable")return r.session!==e.session||!A(r.model)||!r.model||e.model&&r.model!==e.model||!nt(r.reason)?o:{...o,capturedAt:n,reason:r.reason};if(r.kind!=="codex-retained-context"||!["request","retained-estimate"].includes(String(r.basis))||r.session!==e.session||!A(r.model)||!r.model||e.model&&r.model!==e.model||!y(r.used)||!y(r.capacity)||!r.capacity||!Array.isArray(r.categories)||!r.categories.length||r.categories.length>32)return o;let a={...e,model:r.model,capturedAt:n,measurement:"local-estimate",basis:r.basis,status:r.categories.reduce((s,u)=>s+(u?.tokens??NaN),0)===r.used?"available":"mismatch",used:r.used,capacity:r.capacity,remaining:Math.max(0,r.capacity-r.used),reserve:null,categories:r.categories.map(s=>({key:s?.key,name:s?.name,tokens:s?.tokens,relationship:s?.relationship}))};return I(a)?(a.categories.sort((s,u)=>u.tokens-s.tokens),a):o}function I(t){if(!U(t))return!1;let e=t;if(!["loading","available","mismatch","unavailable","stale"].includes(e.status)||e.reason!==void 0&&(e.status!=="unavailable"||(e.provider==="codex"?!nt(e.reason):e.reason!=="claude-no-live-session"))||!y(e.capturedAt)||!["provider-estimate","local-estimate"].includes(e.measurement)||e.measurement==="local-estimate"&&(e.provider!=="codex"||e.reserve!==null)||e.measurement==="local-estimate"&&!["request","retained-estimate"].includes(String(e.basis))||![e.used,e.capacity,e.remaining,e.reserve].every(a=>a===null||y(a))||!Array.isArray(e.categories)||e.categories.length>32)return!1;let n=new Set;for(let a of e.categories){if(!a||!A(a.key)||!A(a.name)||!a.name.trim()||!y(a.tokens)||a.relationship!=="used"||n.has(a.key))return!1;n.add(a.key)}let o=e.status==="available"||e.status==="mismatch";if(e.messageBreakdown!==void 0){if(e.provider!=="claude"||!o||!Array.isArray(e.messageBreakdown)||e.messageBreakdown.length!==le.length)return!1;let a=new Set;for(let u of e.messageBreakdown){if(!u||!le.some(([l,c])=>u.key===l&&u.name===c)||!y(u.tokens)||a.has(u.key))return!1;a.add(u.key)}let s=e.messageBreakdown.reduce((u,l)=>u+l.tokens,0);if(!y(s)||s!==e.categories.find(u=>u.key==="Messages")?.tokens)return!1}let r=e.categories.reduce((a,s)=>a+s.tokens,0);return o&&(e.used===null||!e.capacity||!y(r)||e.status==="available"!=(r===e.used))||!o&&(e.categories.length||e.used!==null||e.capacity!==null)?!1:new TextEncoder().encode(JSON.stringify({type:"contextDetail",detail:e})).length<=32768}function An(t){if(!/^https?:\/\/[^\s/\\?#]+(?:[/?#]|$)/i.test(t)||/[\u0000-\u001f\u007f\\]/.test(t))return!1;try{let e=new URL(t);return(e.protocol==="http:"||e.protocol==="https:")&&!!e.hostname}catch{return!1}}function ot(t){if(!t||typeof t!="object")return null;let e=t;return e.kind==="url"&&typeof e.url=="string"&&An(e.url)?{kind:"url",url:e.url}:(e.kind==="path"||e.kind==="fileCitation")&&typeof e.path=="string"&&e.path?{kind:e.kind,path:e.path}:null}var J=["latest","cost-desc","cost-asc","needs-you"];var ue=200;var Mn="needs-you",En="is:needsyou -is:archived -is:agentrun",Ln=["All sessions","Running","Active","Unread","Needs input","Needs you","Custom"],ri=new Set(Ln.map(t=>Nn(t))),ce=["running","active","unread","input"],B=["1h","3h","6h","12h","today","2d"],Pn="1h";function de(t){return se(t)??F}var D="-is:archived -is:agentrun",In={running:`is:running ${D}`,active:`${H}:${Pn} ${D}`,unread:`is:unread ${D}`,input:`is:input ${D}`};function st(t,e=F){return t==="active"?`${H}:${Y(e)} ${D}`:In[t]}function it(t,e=F){return st(t,e).split(" ")[0]}var oi=ue+[En.split(" ")[0],...ce.filter(t=>t!=="active").map(t=>it(t)),D].join(" ").length+Math.max(...B.map(t=>it("active",de(t)).length))+2;function _n(t){return ce.includes(t)}function at(t){return _n(t)||t===Mn}function Nn(t){return t.toLocaleLowerCase()}var On=5,Wn=1048576;function lt(...t){let e=new Map;for(let n of t)if(Array.isArray(n))for(let o of n){if(!o||typeof o!="object")continue;let r=o;if(typeof r.id!="string"||!r.id||r.id.length>200||typeof r.source!="string"||r.source.length>200||typeof r.text!="string"||r.text.length>Wn||!Number.isSafeInteger(r.order)||r.order<1||!Number.isSafeInteger(r.revision)||r.revision<0)continue;let a={id:r.id,order:r.order,source:r.source,revision:r.revision,text:r.text};typeof r.owner=="string"&&r.owner.length<=200&&Number.isSafeInteger(r.ownerRevision)&&r.ownerRevision>0&&(a.owner=r.owner,a.ownerRevision=r.ownerRevision,r.accepted===!0&&(a.accepted=!0)),r.setup&&(r.setup.agent==="claude"||r.setup.agent==="codex")&&["model","effort","permissionMode"].every(u=>typeof r.setup[u]=="string"&&r.setup[u].length<=200)&&(a.setup={agent:r.setup.agent,model:r.setup.model,effort:r.setup.effort,permissionMode:r.setup.permissionMode,source:r.setup.source==="inherited"||r.setup.source==="recent"?r.setup.source:"custom"});let s=e.get(r.id);if(s&&(s.order!==a.order||s.source!==a.source||s.revision!==a.revision||s.text!==a.text||s.setup&&a.setup&&["agent","model","effort","permissionMode","source"].some(u=>s.setup[u]!==a.setup[u])))throw new Error("The saved prompt conflicts with another copy.");(!s||(a.ownerRevision??0)>(s.ownerRevision??0))&&e.set(r.id,a)}return[...e.values()].sort((n,o)=>n.order-o.order||(n.id<o.id?-1:n.id>o.id?1:0)).slice(-On)}var ut=64,$n=200;var Fn=["claude","codex"];function pe(t){return typeof t=="string"&&t.length<=$n?t:null}function q(t){if(!t||typeof t!="object")return null;let e=t,n=Fn.find(s=>s===e.agent),o=pe(e.model),r=pe(e.effort),a=pe(e.permissionMode);return!n||o===null||r===null||a===null?null:{agent:n,model:o,effort:r,permissionMode:a}}function pt(t){return typeof t=="object"&&t!==null&&!Array.isArray(t)}function ct(t){return Number.isSafeInteger(t)&&t>=0}function ft(t){return Array.isArray(t)&&t.every(e=>typeof e=="string")}function dt(t){return t===void 0||pt(t)&&ct(t.head)&&ct(t.tail)&&ft(t.ids)}function fe(t){return t===void 0?!0:pt(t)&&Number.isSafeInteger(t.revision)&&(t.base===null||Number.isSafeInteger(t.base))&&(t.sessionsBase===void 0||t.sessionsBase===null||Number.isSafeInteger(t.sessionsBase))&&dt(t.sessionOrder)&&dt(t.railOrder)&&(t.statsRemoved===void 0||ft(t.statsRemoved))}var mt="railgroup:",Pi=`${mt}view:`;var Ii=B.map(de);var _i=`${mt}all`;var gt=["comfortable","compact"];var ht=["time","label","agent","status","none"];var bt=12e4,Rt=["all","running","unread","input","active-1h","active-3h","active-6h","active-12h","active-today","active-2d","active-other","custom"],Un=["expand","collapse"],Bn=["files","commits","agents","dispatched","cost","context","duration","rate","tokens","cache-expiry","dropped-context","tools","skills","other"],qn=["web","citation","path"],jn=[...Rt.map(t=>`list-${t}`),"search","subagent","dispatched","response","other"],xt={filter:Rt,window:B,sort:J,group:ht,rows:gt},me=Object.keys(xt);function ge(t,e){let n=xt[t];return!!n&&typeof e=="string"&&n.includes(e)}var yt={"view:card":Un,"view:popover":Bn,"view:link":qn,"view:show":jn};function wt(t){if(t.startsWith("view:filter-ms")||t.startsWith("view:start-"))return!1;let e=t.indexOf("="),n=e>0?yt[t.slice(0,e)]:yt[t];return!n||e>0&&n.includes(t.slice(e+1))}var Kn=["two-columns","one-column","compact"],Vn=["above","below"];function he(t){return typeof t=="string"&&Kn.includes(t)}function ye(t){return typeof t=="string"&&Vn.includes(t)}function Qn(t){if(!t||typeof t!="object")return null;let e=t;return!Number.isSafeInteger(e.revision)||e.revision<0||!Number.isFinite(e.since)||e.since<0||!Array.isArray(e.read)||e.read.length>2e3||e.read.some(n=>typeof n!="string")||!e.readTo||typeof e.readTo!="object"||Array.isArray(e.readTo)||Object.values(e.readTo).some(n=>!Number.isFinite(n)||n<0)||!Array.isArray(e.agentRead)||e.agentRead.length>2e3||e.agentRead.some(n=>!Array.isArray(n)||n.length!==2||n.some(o=>typeof o!="string"||!o))?null:{revision:e.revision,read:[...e.read],readTo:{...e.readTo},since:e.since,agentRead:e.agentRead.map(([n,o])=>[n,o])}}function zn(t){if(!t||typeof t!="object")return null;let e=t;if(typeof e.id!="string"||!e.id||e.id.length>128||!Number.isSafeInteger(e.observedRevision)||e.observedRevision<0)return null;if(e.action==="reset")return Number.isFinite(e.since)&&e.since>=0?{id:e.id,observedRevision:e.observedRevision,action:"reset",since:e.since}:null;if(e.action!=="turn"&&e.action!=="session")return null;let n=e.target;return!n||typeof n.sessionId!="string"||!n.sessionId||!Number.isFinite(n.startedAt)||n.startedAt<0||n.promptId!==void 0&&(typeof n.promptId!="string"||!n.promptId)||typeof e.read!="boolean"||e.action==="session"&&(!Number.isFinite(e.newestAt)||e.newestAt<e.target.startedAt)?null:structuredClone(e)}var Gn={readerDocument:!0,readerReadAdmission:!0,readState:!0,applySessionFilter:!0,health:!0,visibility:!0,queryContext:!0,startupProgress:!0,firstProjectInvalidated:!0,contextDetail:!0,focusProjectSpend:!0,openLauncher:!0,savePinnedSetupResult:!0,labelEditor:!0,labelsChanged:!0,openLabelEditor:!0,showSessionDetails:!0,openViewEditor:!0,openSessionRename:!0,sessionRenameResult:!0,focusComposer:!0,pathCompletion:!0,insertPrompt:!0,fileStaging:!0,fileStagingRejected:!0,usage:!0,askRejected:!0,projectSpend:!0,layout:!0,live:!0,activity:!0,selection:!0,rail:!0,openPick:!0,takeDraft:!0,takeQueuedDraft:!0,promptRecovery:!0,requestPromptRecovery:!0,restoreDraft:!0,notes:!0,openComment:!0,sendSelectedText:!0,setRead:!0,forgetState:!0,setSessionRead:!0,setSessionArchived:!0,setSessionPinned:!0,setSessionTurnsOpen:!0,setComposerHidden:!0,results:!0,render:!0};function h(t){return t!==null&&typeof t=="object"&&!Array.isArray(t)?t:null}function i(t){return typeof t=="string"}function k(t){return typeof t=="number"&&Number.isFinite(t)}function Yn(t){return i(t)&&Object.prototype.hasOwnProperty.call(Gn,t)}function be(t){return t===void 0||i(t)}function L(t){return Array.isArray(t)&&t.every(e=>h(e)!==null)}function j(t){return Array.isArray(t)&&t.every(i)}function Re(t){let e=h(t);return!!e&&i(e.name)&&k(e.count)&&i(e.countName)}function Xn(t){let e=h(t);return Re(t)&&typeof e?.applied=="boolean"}function Jn(t){let e=h(t);return!!e&&i(e.id)&&e.id!==""&&i(e.name)&&i(e.query)&&typeof e.archived=="boolean"}function xe(t){return Array.isArray(t)&&t.every(Jn)}function Zn(t){let e=h(t);return!!e&&i(e.id)&&e.id!==""&&i(e.name)&&i(e.query)&&J.includes(e.sort)&&(e.lens===void 0||e.lens===null||at(e.lens))}function we(t){return Array.isArray(t)&&t.every(Zn)}function St(t){let e=h(t);return!!e&&i(e.provisional)&&i(e.durable)}function er(t){let e=h(t);return!!e&&i(e.id)&&i(e.label)&&i(e.name)&&k(e.size)&&(e.preview===null||i(e.preview))&&i(e.kind)&&i(e.stem)&&i(e.ext)&&i(e.sizeLabel)&&be(e.removeLabel)&&be(e.removeName)&&be(e.removeControl)}function tr(t){let e=h(t);return!!e&&i(e.name)&&typeof e.directory=="boolean"&&i(e.label)&&i(e.accessibleName)&&i(e.completion)}function nr(t){let e=h(t);return!!e&&(e.kind==="prompt"||e.kind==="compact")&&(e.state==="sent"||e.state==="running"||e.state==="failed"||e.state==="done"||e.state==="interrupted"||e.state==="unknown")&&(e.tone==="running"||e.tone==="failed"||e.tone==="done"||e.tone==="interrupted"||e.tone==="unknown")&&i(e.relative)&&i(e.absolute)&&i(e.agent)&&i(e.model)&&(e.speed===void 0||e.speed===null||i(e.speed))&&i(e.label)&&i(e.headline)&&i(e.status)&&i(e.reply)&&k(e.at)&&(e.since===null||k(e.since))&&i(e.dismissLabel)&&i(e.dismissName)&&i(e.dismissControl)&&i(e.restoreLabel)&&i(e.restoreName)&&i(e.restoreControl)&&(e.cancelCompaction===void 0||e.kind==="compact"&&e.cancelCompaction===!0)&&i(e.reason)&&Array.isArray(e.files)&&e.files.every(er)}function C(t,e){return typeof t=="string"?t:e}function Ct(t,e){return typeof t=="number"&&Number.isFinite(t)?t:e}var rr=24,or=8,ir=1e6;function sr(t){let e=Array.isArray(t.types)?t.types.filter(i).slice(0,rr).map(o=>o.slice(0,120)):[],n=Array.isArray(t.values)?t.values.flatMap(o=>{let r=h(o);return r&&i(r.type)&&i(r.data)&&r.data.length<=ir?[{type:r.type.slice(0,120),data:r.data}]:[]}).slice(0,or):[];return{types:e,values:n}}function kt(t){return i(t)&&t.trim().length>0&&t.length<=ut}function At(t){return i(t)&&/^[a-f0-9]{32}$/.test(t)}function Tt(t){let e=h(t);return e?e.kind==="row"&&i(e.key)?{kind:"row",key:e.key}:e.kind==="custom"&&i(e.agent)&&i(e.model)&&i(e.effort)&&i(e.permissionMode)?{kind:"custom",agent:e.agent,model:e.model,effort:e.effort,permissionMode:e.permissionMode}:null:null}function ar(t){let e=h(t);if(!e)return null;if(e.decision==="allow")return{decision:"allow"};if(e.decision==="deny"&&i(e.reason))return{decision:"deny",reason:e.reason};if(e.decision==="answer"){let n=h(e.answers);if(!n)return null;let o={};for(let[r,a]of Object.entries(n)){let s=h(a);if(!s||!Array.isArray(s.labels)||!s.labels.every(i)||!i(s.written))return null;o[r]={labels:[...s.labels],written:s.written}}return{decision:"answer",answers:o}}return null}function K(t){return typeof t=="number"&&Number.isSafeInteger(t)&&t>0}function Mt(t){let e=h(t);if(!e)return null;switch(e.type){case"applySessionFilter":return Object.keys(e).sort().join(",")==="deadline,query,request,type"&&i(e.request)&&e.request.length>0&&e.request.length<=128&&i(e.query)&&e.query.length<=ue&&!Xe(e.query)&&k(e.deadline)?{type:"applySessionFilter",request:e.request,query:e.query,deadline:e.deadline}:null;case"health":return Number.isSafeInteger(e.sequence)&&e.sequence>0?{type:"health",sequence:e.sequence}:null;case"visibility":return typeof e.visible=="boolean"&&Number.isSafeInteger(e.revision)&&e.revision>=0?{type:"visibility",visible:e.visible,revision:e.revision}:null;case"queryContext":return e.queryContext!==void 0&&lr(e.queryContext)?{type:"queryContext",queryContext:e.queryContext}:null;case"startupProgress":return(e.complete===void 0||typeof e.complete=="boolean")&&(e.failed===void 0||typeof e.failed=="boolean")&&(e.held===void 0||typeof e.held=="boolean")&&(e.firstProject===void 0||K(e.firstProject))&&Number.isSafeInteger(e.generation)&&Number.isSafeInteger(e.sequence)&&i(e.epoch)&&Number.isSafeInteger(e.completed)&&Number.isSafeInteger(e.known)&&e.generation>=0&&e.sequence>=0&&e.completed>=0&&e.known>=e.completed?e:null;case"firstProjectInvalidated":return K(e.epoch)?{type:"firstProjectInvalidated",epoch:e.epoch}:null;case"focusProjectSpend":return{type:"focusProjectSpend"};case"openLauncher":return e.firstProject!==void 0&&!K(e.firstProject)?null:{type:"openLauncher",custom:e.custom===!0,...e.firstProject===void 0?{}:{firstProject:e.firstProject}};case"savePinnedSetupResult":return At(e.attempt)&&typeof e.saved=="boolean"?{type:"savePinnedSetupResult",attempt:e.attempt,saved:e.saved}:null;case"labelEditor":return i(e.session)&&i(e.heading)&&Array.isArray(e.rows)&&e.rows.every(Xn)?{type:"labelEditor",session:e.session,heading:e.heading,rows:e.rows}:null;case"labelsChanged":return i(e.session)?{type:"labelsChanged",session:e.session}:null;case"openLabelEditor":return i(e.session)?{type:"openLabelEditor",session:e.session}:null;case"showSessionDetails":return i(e.session)&&e.session.length>0?{type:"showSessionDetails",session:e.session}:null;case"openViewEditor":return i(e.view)&&(e.mode==="rename"||e.mode==="delete")?{type:"openViewEditor",view:e.view,mode:e.mode}:null;case"openSessionRename":return i(e.session)&&e.session.length>0&&i(e.title)?{type:"openSessionRename",session:e.session,title:e.title}:null;case"sessionRenameResult":return i(e.session)&&e.session.length>0&&Number.isSafeInteger(e.request)&&i(e.title)&&i(e.error)?{type:"sessionRenameResult",session:e.session,request:e.request,title:e.title,error:e.error}:null;case"focusComposer":return i(e.session)&&(e.firstProject===void 0||K(e.firstProject))?{type:"focusComposer",session:e.session,...e.firstProject===void 0?{}:{firstProject:e.firstProject}}:null;case"contextDetail":if(e.detail&&typeof e.detail=="object"&&"messageBreakdown"in e.detail&&!I(e.detail)){let{messageBreakdown:n,...o}=e.detail;if(I(o))return{type:"contextDetail",detail:o}}return I(e.detail)?{type:"contextDetail",detail:e.detail}:U(e.detail)?{type:"contextDetail",detail:X({session:e.detail.session,provider:e.detail.provider,model:e.detail.model,source:e.detail.source,generation:e.detail.generation,request:e.detail.request})}:null;case"pathCompletion":return i(e.session)&&k(e.request)&&i(e.token)&&k(e.caret)&&Array.isArray(e.rows)&&e.rows.every(tr)?{type:"pathCompletion",session:e.session,request:e.request,token:e.token,caret:e.caret,rows:e.rows}:null;case"insertPrompt":return i(e.session)&&i(e.text)?{type:"insertPrompt",session:e.session,text:e.text}:null;case"fileStaging":return i(e.session)?{type:"fileStaging",session:e.session,token:C(e.token,""),pending:e.pending===!0,...typeof e.count=="number"&&Number.isInteger(e.count)&&e.count>0?{count:e.count}:{}}:null;case"fileStagingRejected":return i(e.session)&&i(e.token)?{type:"fileStagingRejected",session:e.session,token:e.token}:null;case"usage":return{type:"usage",usage:e.usage};case"askRejected":return i(e.session)&&i(e.id)?{type:"askRejected",session:e.session,id:e.id}:null;case"projectSpend":return{type:"projectSpend",projectSpend:e.projectSpend};case"layout":{let n=h(e.layout);return n&&he(n.cardLayout)&&ye(n.promptPosition)?{type:"layout",layout:{cardLayout:n.cardLayout,promptPosition:n.promptPosition}}:null}case"live":return i(e.session)&&Array.isArray(e.live)&&e.live.every(nr)?{type:"live",session:e.session,live:e.live}:null;case"activity":return L(e.cards)?{type:"activity",cards:e.cards}:i(e.session)?{type:"activity",session:e.session,card:e.card}:null;case"selection":return L(e.cards)&&L(e.sessions)&&L(e.rail)&&h(e.stats)!==null&&j(e.replaces)?e:null;case"rail":{let n=h(e.stats),o=e.sessionAdoptions===void 0?[]:e.sessionAdoptions;return L(e.rail)&&n!==null&&Array.isArray(e.labels)&&e.labels.every(Re)&&xe(e.views)&&we(e.railFilters)&&Array.isArray(o)&&o.every(St)&&j(e.hidden)&&j(e.pinnedTop)&&fe(e.rows)?{type:"rail",rail:e.rail,stats:n,labels:e.labels,views:e.views,railFilters:e.railFilters,sessionAdoptions:o,hidden:e.hidden,pinnedTop:e.pinnedTop,...e.rows===void 0?{}:{rows:e.rows}}:null}case"openPick":return i(e.control)?{type:"openPick",control:e.control}:null;case"takeDraft":return i(e.session)&&i(e.text)?{type:"takeDraft",session:e.session,text:e.text}:null;case"takeQueuedDraft":return i(e.session)&&i(e.text)&&Number.isSafeInteger(e.revision)&&e.revision>=0&&i(e.value)?{type:"takeQueuedDraft",session:e.session,text:e.text,revision:e.revision,value:e.value}:null;case"promptRecovery":try{return{type:"promptRecovery",submittedPrompts:lt(e.submittedPrompts)}}catch{return null}case"requestPromptRecovery":return i(e.request)?{type:"requestPromptRecovery",request:e.request}:null;case"restoreDraft":return i(e.session)&&i(e.text)&&typeof e.revision=="number"?{type:"restoreDraft",session:e.session,text:e.text,revision:e.revision,...i(e.notice)&&e.notice?{notice:e.notice}:{}}:null;case"notes":return{type:"notes",comments:e.comments};case"openComment":return i(e.key)?{type:"openComment",key:e.key}:null;case"sendSelectedText":return i(e.key)&&e.key.length>0&&typeof e.copyLabels=="boolean"?{type:"sendSelectedText",key:e.key,copyLabels:e.copyLabels}:null;case"readerDocument":return[e.readerPageId,e.documentId,e.challenge].every(n=>typeof n=="string"&&/^[a-f0-9]{32}$/.test(n))?e:null;case"readerReadAdmission":return i(e.id)&&e.id.length<=128&&typeof e.admitted=="boolean"?{type:"readerReadAdmission",id:e.id,admitted:e.admitted}:null;case"readState":{let n=Qn(e.state);return n?{type:"readState",state:n}:null}case"setRead":return i(e.key)?{type:"setRead",key:e.key,read:e.read===!0}:null;case"forgetState":return typeof e.since=="number"?{type:"forgetState",since:e.since}:null;case"setSessionRead":return i(e.session)?{type:"setSessionRead",session:e.session,read:e.read===!0}:null;case"setSessionArchived":return i(e.session)?{type:"setSessionArchived",session:e.session,archived:e.archived===!0}:null;case"setSessionPinned":return i(e.session)?{type:"setSessionPinned",session:e.session,pinned:e.pinned===!0}:null;case"setSessionTurnsOpen":return i(e.session)?{type:"setSessionTurnsOpen",session:e.session,open:e.open===!0}:null;case"setComposerHidden":return{type:"setComposerHidden",hidden:e.hidden===!0};case"results":return i(e.query)&&i(e.scope)?{type:"results",query:e.query,hits:e.hits,scope:e.scope}:null;case"render":{let n=e.sessionAdoptions;return L(e.cards)&&L(e.sessions)&&L(e.rail)&&h(e.stats)!==null&&j(e.hidden)&&j(e.pinnedTop)&&L(e.comments)&&Array.isArray(e.labels)&&e.labels.every(Re)&&xe(e.views)&&we(e.railFilters)&&Array.isArray(e.iconFonts)&&e.iconFonts.every(i)&&Array.isArray(n)&&n.every(St)&&fe(e.rows)?e:null}default:return null}}function lr(t){if(t===void 0)return!0;let e=h(t);return!!e&&["complete","incomplete","unavailable"].includes(String(e.coverage))&&i(e.scope)&&i(e.revision)&&Array.isArray(e.identities)&&e.identities.every(n=>{let o=h(n);return!!o&&i(o.sessionId)&&i(o.agent)})}var Et=200,ve=256,ur=1e6;function cr(t){let e=h(t);if(!e)return null;let n=Object.entries(e);if(n.length>Et)return null;for(let[o,r]of n)if(o.length>ve||!/^(?:key|view):./.test(o)||!wt(o)||!Number.isSafeInteger(r)||r<1||r>ur)return null;return Object.fromEntries(n)}function Se(t,e){let n=Object.keys(t).sort();return n.length===e.length&&[...e].sort().every((o,r)=>o===n[r])}function dr(t){let e=h(t);return!e||!Se(e,me)?null:me.every(n=>ge(n,e[n]))?e:null}function pr(t){let e=h(t);if(!e)return null;let n=["active","document","filter","idle"];if(!Se(e,e.settings===void 0?n:[...n,"settings"]))return null;let{active:o,document:r,filter:a,idle:s}=e;if(typeof o!="boolean"||typeof r!="string"||!r||r.length>ve||!ge("filter",a)||!Number.isSafeInteger(s)||s<0||s>bt)return null;let u=e.settings===void 0?void 0:dr(e.settings);return u===null?null:{active:o,document:r,filter:a,idle:s,...u?{settings:u}:{}}}function fr(t){return!Array.isArray(t)||t.length>Et?null:t.every(e=>typeof e=="string"&&e.length>0&&e.length<=ve)?t:null}function Lt(t){let e=h(t);if(!e)return null;switch(e.type){case"readerRead":{let n=zn(e.operation);return n?{type:"readerRead",operation:n}:null}case"sessionFilterApplied":return Object.keys(e).sort().join(",")==="request,state,type"&&i(e.request)&&e.request.length>0&&e.request.length<=128&&h(e.state)?{type:"sessionFilterApplied",request:e.request,state:e.state}:null;case"health":return Number.isSafeInteger(e.sequence)&&e.sequence>0?{type:"health",sequence:e.sequence,...Number.isSafeInteger(e.heapBytes)&&e.heapBytes>=0?{heapBytes:e.heapBytes}:{}}:null;case"ready":{let n=["readerPageId","readerDocumentId","readerChallenge"];return n.some(o=>e[o]!==void 0&&(typeof e[o]!="string"||!/^[a-f0-9]{32}$/.test(e[o])))||e.readerChallenge!==void 0&&(e.readerPageId===void 0||e.readerDocumentId===void 0)?null:{type:"ready",...Object.fromEntries(n.filter(o=>e[o]!==void 0).map(o=>[o,e[o]]))}}case"selectionPainted":return Number.isSafeInteger(e.id)&&e.id>0&&i(e.sessionId)&&k(e.receivedAt)&&e.receivedAt>=0&&(k(e.paintedAt)&&e.paintedAt>=e.receivedAt&&e.reason===void 0||e.paintedAt===void 0&&(e.reason==="replaced"||e.reason==="disposed"||e.reason==="hidden"||e.reason==="unsettled"||e.reason==="rows-gap"))?e:null;case"painted":return Number.isSafeInteger(e.generation)&&e.generation>=0&&(e.stage==="railReady"||e.stage==="firstCard"||e.stage==="completeRender")?{type:"painted",generation:e.generation,stage:e.stage,...e.usableRows===!0?{usableRows:!0}:{}}:null;case"rowsGap":return{type:"rowsGap"};case"initialize":return{type:"initialize"};case"developmentReload":return{type:"developmentReload"};case"refresh":return{type:"refresh"};case"perf":return Yn(e.kind)&&k(e.ms)&&e.ms>=0?{type:"perf",kind:e.kind,ms:e.ms}:null;case"goBack":return{type:"goBack"};case"goForward":return{type:"goForward"};case"newSession":{if(e.owner!==void 0&&!i(e.owner)||e.firstProject!==void 0&&(!K(e.firstProject)||!e.owner))return null;let n={...e.owner===void 0?{}:{owner:e.owner},...e.firstProject===void 0?{}:{firstProject:e.firstProject}};if(e.request===void 0)return{type:"newSession",...n};let o=Tt(e.request);if(!o)return null;if(o.kind==="row"&&o.key.startsWith("pin:")){let r=q(h(e.request)?.values);return!r||!kt(o.key.slice(4))?null:{type:"newSession",request:{...o,values:r},...n}}return{type:"newSession",request:o,...n}}case"pinSetup":{if(e.owner!==void 0&&!i(e.owner))return null;let n=e.owner===void 0?{}:{owner:e.owner},o=Tt(e.request);if(!o)return null;if(o.kind==="custom")return{type:"pinSetup",request:o,...n};let r=q(h(e.request)?.values);return r?{type:"pinSetup",request:{...o,values:r},...n}:null}case"unpinSetup":case"savePinnedSetup":{if(e.owner!==void 0&&!i(e.owner)||!kt(e.id))return null;let n=q(e.values);if(!n)return null;let o=e.owner===void 0?{}:{owner:e.owner};if(e.type==="unpinSetup")return{type:"unpinSetup",id:e.id,values:n,...o};let r=q(e.original);return r&&At(e.attempt)?{type:"savePinnedSetup",id:e.id,original:r,values:n,attempt:e.attempt,...o}:null}case"refreshUsage":return{type:"refreshUsage",agent:i(e.agent)?e.agent:null,force:e.force===!0};case"requestDefaults":return(e.agent==="claude"||e.agent==="codex")&&i(e.model)&&e.model.length<=200?{type:"requestDefaults",agent:e.agent,model:e.model}:null;case"openControl":return i(e.control)&&i(e.session)?{type:"openControl",control:e.control,session:e.session}:null;case"pick":return i(e.agent)&&i(e.value)&&i(e.session)?{type:"pick",control:String(e.control),agent:e.agent,session:e.session,model:C(e.model,""),value:e.value}:null;case"draft":return i(e.text)&&i(e.session)?{type:"draft",text:e.text,keep:C(e.keep,e.text),session:e.session,...Number.isSafeInteger(e.revision)?{revision:e.revision}:{}}:null;case"contextDetail":return A(e.session)&&e.session&&y(e.request)&&y(e.generation)?{type:"contextDetail",session:e.session,request:e.request,generation:e.generation}:null;case"pathCompletion":return i(e.session)&&k(e.request)&&i(e.token)&&k(e.caret)?{type:"pathCompletion",session:e.session,request:e.request,token:e.token,caret:e.caret}:null;case"answerAsk":{if(!i(e.session)||!i(e.id))return null;let n=ar(e.answer);return n?{type:"answerAsk",session:e.session,id:e.id,answer:n}:null}case"dropUris":return i(e.session)?{type:"dropUris",session:e.session,...sr(e)}:null;case"beginFileStaging":return i(e.session)?{type:"beginFileStaging",session:e.session,token:C(e.token,"")}:null;case"attachFiles":return i(e.session)?{type:"attachFiles",session:e.session,token:C(e.token,""),clipboard:e.clipboard===!0,files:e.files}:null;case"fileReadError":return i(e.session)?{type:"fileReadError",session:e.session,token:C(e.token,""),name:C(e.name,"")}:null;case"fileRejected":return i(e.session)?{type:"fileRejected",session:e.session,code:C(e.code,"read"),name:C(e.name,""),size:Ct(e.size,0),rejected:Ct(e.rejected,0)}:null;case"removeFile":return i(e.session)&&i(e.value)?{type:"removeFile",session:e.session,value:e.value}:null;case"importPromptRecovery":return{type:"importPromptRecovery",submittedPrompts:e.submittedPrompts,...i(e.request)?{request:e.request}:{}};case"sendPrompt":return i(e.text)&&i(e.session)?{type:"sendPrompt",text:e.text,session:e.session,...e.attempt&&typeof e.attempt=="object"?{attempt:e.attempt}:{},revision:typeof e.revision=="number"&&Number.isSafeInteger(e.revision)&&e.revision>=0?e.revision:0}:null;case"compact":return i(e.session)?{type:"compact",session:e.session}:null;case"cancelCompaction":return i(e.session)&&k(e.at)?{type:"cancelCompaction",session:e.session,at:e.at}:null;case"dismissLive":return i(e.session)?{type:"dismissLive",session:e.session,kind:C(e.kind,"")}:null;case"restoreLive":return i(e.session)?{type:"restoreLive",session:e.session,kind:C(e.kind,"")}:null;case"stopTurn":return i(e.session)?{type:"stopTurn",session:e.session}:null;case"dequeue":return i(e.value)&&i(e.session)?{type:"dequeue",value:e.value,session:e.session}:null;case"editQueued":return i(e.value)&&i(e.session)&&Number.isSafeInteger(e.revision)&&e.revision>=0?{type:"editQueued",value:e.value,session:e.session,revision:e.revision}:null;case"acceptQueuedEdit":return i(e.value)&&i(e.session)&&Number.isSafeInteger(e.revision)&&e.revision>=0&&Number.isSafeInteger(e.currentRevision)&&e.currentRevision>=0&&typeof e.accepted=="boolean"?{type:"acceptQueuedEdit",value:e.value,session:e.session,revision:e.revision,currentRevision:e.currentRevision,accepted:e.accepted}:null;case"copy":return i(e.text)?{type:"copy",text:e.text}:null;case"note":return{type:"note",note:e.note};case"armSelectedText":return i(e.session)&&e.session.length>0&&i(e.key)&&e.key.length>0?{type:"armSelectedText",session:e.session,key:e.key}:null;case"selectedTextHandoff":return i(e.session)&&e.session.length>0&&i(e.key)&&e.key.length>0&&i(e.text)&&e.text.trim().length>0&&typeof e.copyLabels=="boolean"?{type:"selectedTextHandoff",session:e.session,key:e.key,text:e.text,copyLabels:e.copyLabels}:null;case"armLinkMenu":{let n=ot(e.destination);return i(e.token)&&e.token.length>0&&e.token.length<=128&&n?{type:"armLinkMenu",token:e.token,destination:n}:null}case"armSessionDetails":return i(e.session)&&e.session.length>0?{type:"armSessionDetails",session:e.session}:null;case"armComposer":return{type:"armComposer"};case"showReaderParent":return i(e.session)&&e.session.length>0?{type:"showReaderParent",session:e.session}:null;case"showSession":return i(e.session)&&(e.responseLink===void 0||e.responseLink===!0)?{type:"showSession",session:e.session,...e.parent===!0?{parent:!0}:{},...e.responseLink===!0?{responseLink:!0}:{}}:null;case"labelEditor":return i(e.session)?{type:"labelEditor",session:e.session,...e.refresh===!0?{refresh:!0}:{}}:null;case"setLabels":return i(e.session)&&Array.isArray(e.names)?{type:"setLabels",session:e.session,names:e.names.filter(i)}:null;case"setViews":return xe(e.views)?{type:"setViews",views:e.views}:null;case"renameSession":return i(e.session)&&e.session.length>0&&Number.isSafeInteger(e.request)&&i(e.title)?{type:"renameSession",session:e.session,request:e.request,title:e.title}:null;case"setRailFilters":return we(e.railFilters)?{type:"setRailFilters",railFilters:e.railFilters}:null;case"sessionMembership":return i(e.session)?e.action==="pin"?e.openPinned!==void 0&&typeof e.openPinned!="boolean"?null:{type:"sessionMembership",action:e.action,session:e.session,...e.openPinned===!0?{openPinned:!0}:{}}:e.action==="archive"||e.action==="unarchive"||e.action==="unpin"?{type:"sessionMembership",action:e.action,session:e.session}:null:null;case"setLayout":return e.key==="cardLayout"&&he(e.value)?{type:"setLayout",key:"cardLayout",value:e.value}:e.key==="promptPosition"&&ye(e.value)?{type:"setLayout",key:"promptPosition",value:e.value}:null;case"exportSession":return i(e.session)&&e.session.length>0?{type:"exportSession",session:e.session}:null;case"saveState":return{type:"saveState",state:e.state};case"panelUsageMetrics":{if(!Se(e,e.focus===void 0?["counts","queries","type"]:["counts","focus","queries","type"]))return null;let n=cr(e.counts),o=fr(e.queries),r=e.focus===void 0?void 0:pr(e.focus);return!n||!o||r===null?null:{type:"panelUsageMetrics",counts:n,queries:o,...r?{focus:r}:{}}}case"search":return{type:"search",text:C(e.text,""),...e.retained===!0?{retained:!0}:{}};case"loadOlder":return i(e.session)?{type:"loadOlder",session:e.session,token:C(e.token,"")}:null;case"openDirectory":return i(e.path)?{type:"openDirectory",path:e.path}:null;case"openLink":if(e.destination!==void 0){let n=h(e.destination);return n&&n.kind==="fileCitation"&&i(n.path)&&e.href===void 0?{type:"openLink",destination:{kind:"fileCitation",path:n.path},beside:e.beside===!0}:null}return i(e.href)?{type:"openLink",href:e.href,beside:e.beside===!0}:null;case"openVisualization":return i(e.path)?{type:"openVisualization",path:e.path}:null;case"openImage":return i(e.path)?{type:"openImage",path:e.path,beside:e.beside===!0}:null;case"openTurnDiff":return i(e.key)?{type:"openTurnDiff",key:e.key,beside:e.beside===!0}:null;case"openCommit":return i(e.key)&&i(e.sha)?{type:"openCommit",key:e.key,sha:e.sha,dir:i(e.dir)?e.dir:null,beside:e.beside===!0}:null;case"openFile":return i(e.key)&&i(e.path)?{type:"openFile",key:e.key,path:e.path,beside:e.beside===!0,...i(e.sourceSessionId)?{sourceSessionId:e.sourceSessionId}:{}}:null;case"openSkill":return i(e.key)&&i(e.path)?{type:"openSkill",key:e.key,path:e.path,beside:e.beside===!0}:null;default:return null}}var mr={readerRead:"noop",sessionFilterApplied:"noop",health:"noop",contextDetail:"handled",ready:"handled",rowsGap:"noop",painted:"noop",selectionPainted:"noop",initialize:"noop",developmentReload:"noop",refresh:"noop",perf:"noop",goBack:"handled",goForward:"handled",newSession:"noop",pinSetup:"noop",unpinSetup:"noop",savePinnedSetup:"handled",refreshUsage:"noop",openControl:"noop",requestDefaults:"noop",pick:"noop",draft:"noop",pathCompletion:"handled",answerAsk:"noop",beginFileStaging:"noop",attachFiles:"noop",dropUris:"noop",fileReadError:"noop",fileRejected:"noop",removeFile:"noop",sendPrompt:"noop",importPromptRecovery:"handled",compact:"noop",cancelCompaction:"noop",dismissLive:"noop",restoreLive:"noop",stopTurn:"noop",dequeue:"noop",editQueued:"noop",acceptQueuedEdit:"noop",copy:"handled",note:"handled",armSelectedText:"noop",selectedTextHandoff:"noop",armLinkMenu:"noop",armSessionDetails:"noop",armComposer:"noop",showReaderParent:"handled",showSession:"handled",labelEditor:"handled",setLabels:"handled",setViews:"handled",renameSession:"noop",setRailFilters:"handled",sessionMembership:"handled",setLayout:"handled",exportSession:"handled",saveState:"handled",panelUsageMetrics:"noop",search:"noop",loadOlder:"noop",openLink:"noop",openDirectory:"noop",openVisualization:"noop",openImage:"noop",openTurnDiff:"noop",openCommit:"noop",openFile:"noop",openSkill:"noop"};function gr(t,e,n){let o=e.agent==="codex"?"codex":"claude",r=e.contextTokens,a=e.contextWindow??2e5,s=e.model??"",u=Math.floor(r*.12),l=Math.floor(r*.35),c=Math.floor(r*.38),d=[{key:"instructions",name:o==="codex"?"Instructions":"System prompt",tokens:u,relationship:"used"},{key:"messages",name:"Messages",tokens:l,relationship:"used"},{key:"tools",name:o==="codex"?"Tool results":"System tools",tokens:c,relationship:"used"},{key:"other",name:o==="codex"?"Unattributed context":"Memory files",tokens:r-u-l-c,relationship:"used"}],m=Math.floor(l*.3),p=Math.floor(l*.25),f=Math.floor(l*.2),g=Math.floor(l*.15),w=Math.floor(l*.07),E={toolCallTokens:f,toolResultTokens:m,attachmentTokens:0,assistantMessageTokens:p,userMessageTokens:g,redirectedContextTokens:w,unattributedTokens:l-f-m-p-g-w},S=o==="codex"?{kind:"codex-retained-context",basis:"request",session:t.session,model:s,used:r,capacity:a,categories:d}:{model:s,totalTokens:r,rawMaxTokens:a,categories:[...d.map(T=>({name:T.name,tokens:T.tokens,kind:"used"})),{name:"Free space",tokens:Math.max(0,a-r-Math.floor(a*.1)),kind:"free"},{name:"Compaction buffer",tokens:Math.floor(a*.1),kind:"buffer"}],messageBreakdown:E},x=rt(S,{...t,provider:o,model:s,source:"demo"},n);if(!I(x)||x.status!=="available")throw new Error("Invalid demo context detail");return{type:"contextDetail",detail:x}}var Pt={policy:mr,parsePanelToHost:Lt,parseHostToPanel:Mt,contextReply:gr};window.__ARC_DEMO_SAMPLES__.host=Pt;window.__ARC_DEMO_SAMPLES__.labelRules={labelCounts:re,labelEditorReply:Me,labelsOf:ne,railLabelFields:Ae,setSessionLabels:Te};window.__ARC_DEMO_SAMPLES__.readRules={newBySession:Le};window.__ARC_DEMO_SAMPLES__.railRules={panelAgentRun:Je};window.__ARC_DEMO_SAMPLES__.commentRules={applyComment:De,normalizeComments:N};window.__ARC_DEMO_SAMPLES__.placeRules={emptyTrail:Oe,visitPlace:We,stepBack:$e,stepForward:Fe,trailPlace:ie};window.__ARC_DEMO_SAMPLES__.isSendChord=Be;window.__ARC_DEMO_SAMPLES__.navigationShortcut=qe;window.__ARC_DEMO_SAMPLES__.parseSessionLink=et;window.__ARC_DEMO_SAMPLES__.installMenu=tt;})();
(() => {
  'use strict';
  const sample = window.__ARC_DEMO_SAMPLES__;
  const ids = Object.keys(sample.payloads);
  let selected = ids[0];
  const placeRules = sample.placeRules;
  let trail = placeRules.visitPlace(placeRules.emptyTrail(), selected);
  let layout = { cardLayout: 'two-columns', promptPosition: 'above' };
  let views = sample.payloads[selected].views;
  let railFilters = sample.payloads[selected].railFilters;
  const pinnedTop = new Set(sample.payloads[selected].pinnedTop);
  const hidden = new Set(sample.payloads[selected].hidden);
  const unread = new Set(sample.payloads[selected].rail.filter((row) => row.unread).map((row) => row.id));
  const labelRules = sample.labelRules;
  const readRules = sample.readRules;
  const railRules = sample.railRules;
  let labels = sample.labels;
  let browserState = null;
  let comments = sample.commentRules.normalizeComments(
    Object.values(sample.payloads).flatMap((payload) => payload.comments),
  );
  // Initialize turn read marks to match session unread state. Saves then derive session unread state with the production rule.
  const initialState = {
    composerHidden: false,
    railWidth: sample.railWidth,
    railFolds: sample.railFolds,
    open: ids.flatMap((id) => sample.payloads[id].cards.map((card) => card.key)),
    read: ids
      .filter((id) => !unread.has(id))
      .flatMap((id) => sample.payloads[id].cards.filter((card) => card.kind === 'turn').map((card) => card.key)),
  };
  const approved = new WeakSet();
  const exportDownloads = new WeakSet();
  const header = document.querySelector('.demo-header');
  const headerSize = () =>
    document.body.style.setProperty('--demo-header-height', `${header.getBoundingClientRect().height}px`);
  new ResizeObserver(headerSize).observe(header);
  headerSize();
  const RealDate = Date;
  window.Date = class SampleDate extends RealDate {
    constructor(...args) {
      super(...(args.length ? args : [sample.clock]));
    }
    static now() {
      return sample.clock;
    }
  };

  window.addEventListener(
    'message',
    (event) => {
      if (!approved.has(event)) event.stopImmediatePropagation();
    },
    true,
  );
  function deliver(data) {
    const parsed = sample.host.parseHostToPanel(data);
    if (!parsed) throw new Error(`Invalid demo reply: ${data.type}`);
    const event = new MessageEvent('message', { data: parsed });
    approved.add(event);
    window.dispatchEvent(event);
  }
  function exportSession(session) {
    const filename = sample.exports[session];
    if (!ids.includes(session) || !filename) return;
    const download = document.createElement('a');
    download.href = `./${filename}`;
    download.download = filename;
    exportDownloads.add(download);
    document.body.append(download);
    download.click();
    download.remove();
  }
  function railRows() {
    const original = sample.payloads[selected];
    const rows = original.rail.map((row) => {
      const archived = hidden.has(row.id);
      const pinned = pinnedTop.has(row.id) && !archived;
      const membership = archived ? 'archived' : pinned ? 'pinned' : 'normal';
      const reading = unread.has(row.id) ? 'unread' : 'read';
      const variant = original.railVariants[`${membership}:${reading}`][row.id];
      const held = labelRules.labelsOf(labels, row.id);
      const { labelClause, ...labelFields } = labelRules.railLabelFields(held, sample.labelWords.labelled);
      // The variants omit labels, so the label half of the filing rule applies here.
      const classified = original.railVariants['normal:read'][row.id].runByAgent;
      const runByAgent = railRules.panelAgentRun(classified, archived, pinned, held.length > 0);
      return {
        ...row,
        ...variant,
        ...labelFields,
        runByAgent,
        agentRun: runByAgent === true && !archived,
        nameAfterAge: [variant.nameAfterAge, labelClause].filter(Boolean).join(', '),
        current: row.id === selected,
        archived,
        pinnedTop: pinned,
      };
    });
    return [
      ...rows.filter((row) => row.pinnedTop),
      ...rows.filter((row) => !row.pinnedTop && !row.archived),
      ...rows.filter((row) => row.archived),
    ];
  }
  function railMessage() {
    const original = sample.payloads[selected];
    deliver({
      type: 'rail',
      rail: railRows(),
      labels: labelRules.labelCounts(labels),
      views,
      railFilters,
      stats: original.stats,
      hidden: [...hidden],
      pinnedTop: [...pinnedTop],
      sessionAdoptions: [],
    });
  }
  function render() {
    const { queryContext, ...original } = sample.payloads[selected];
    deliver({ type: 'queryContext', queryContext });
    deliver({
      ...original,
      comments,
      rail: railRows(),
      labels: labelRules.labelCounts(labels),
      views,
      railFilters,
      hidden: [...hidden],
      pinnedTop: [...pinnedTop],
      timelineLayout: layout,
    });
  }
  function labelEditorReply(session) {
    return labelRules.labelEditorReply(labels, sample.payloads[selected].sessions, session, sample.labelWords.heading);
  }
  function visit(session) {
    if (!Object.hasOwn(sample.payloads, session) || session === selected) return;
    trail = placeRules.visitPlace(trail, session);
    selected = session;
    render();
  }
  function navigate(direction) {
    const next = direction === 'goBack' ? placeRules.stepBack(trail) : placeRules.stepForward(trail);
    if (!next) return;
    trail = next;
    selected = placeRules.trailPlace(trail);
    render();
  }
  function membership(action, session) {
    if (!ids.includes(session)) return;
    if (action === 'pin') {
      pinnedTop.add(session);
      hidden.delete(session);
    } else if (action === 'unpin') pinnedTop.delete(session);
    else if (action === 'archive') {
      hidden.add(session);
      pinnedTop.delete(session);
    } else if (action === 'unarchive') hidden.delete(session);
    else return;
    browserState = { ...browserState, hidden: [...hidden], pinnedTop: [...pinnedTop] };
    railMessage();
  }
  function copy(text) {
    if (typeof text === 'string' && text) navigator.clipboard?.writeText(text).catch(() => {});
  }
  // Answer supported context menu actions in page memory. Host actions start nothing.
  sample.installMenu(document, sample.menuEntries, (command, context) => {
    const session = ids.includes(context.session) ? context.session : null;
    const card = Object.values(sample.payloads)
      .flatMap((payload) => payload.cards)
      .find((item) => item.key === context.key);
    switch (command) {
      case 'arc.pinSession':
      case 'arc.unpinSession':
      case 'arc.archiveSession':
      case 'arc.unarchiveSession':
        membership(
          { 'arc.pinSession': 'pin', 'arc.unpinSession': 'unpin', 'arc.archiveSession': 'archive' }[command] ??
            'unarchive',
          session,
        );
        break;
      case 'arc.markSessionRead':
      case 'arc.markSessionUnread':
        if (session) deliver({ type: 'setSessionRead', session, read: command === 'arc.markSessionRead' });
        break;
      case 'arc.markTurnRead':
      case 'arc.markTurnUnread':
        if (card) deliver({ type: 'setRead', key: card.key, read: command === 'arc.markTurnRead' });
        break;
      case 'arc.labelSession':
        if (session) deliver({ type: 'openLabelEditor', session });
        break;
      case 'arc.showSessionDetails':
        if (session) deliver({ type: 'showSessionDetails', session });
        break;
      case 'arc.exportSession':
        exportSession(session);
        break;
      case 'arc.copySessionId':
        copy(session);
        break;
      case 'arc.copyTurnSummary':
        copy(card?.summary);
        break;
      case 'arc.commentOnTurn':
        if (card && card.sessionId === session && session === selected) deliver({ type: 'openComment', key: card.key });
        break;
      case 'arc.renameView':
      case 'arc.deleteView':
        if (views.some((view) => view.id === context.view))
          deliver({
            type: 'openViewEditor',
            view: context.view,
            mode: command === 'arc.renameView' ? 'rename' : 'delete',
          });
        break;
      default:
        break;
    }
  });
  window.acquireVsCodeApi = () => ({
    postMessage(raw) {
      const message = sample.host.parsePanelToHost(raw);
      if (!message || sample.host.policy[message.type] !== 'handled') return;
      switch (message.type) {
        case 'exportSession':
          exportSession(message.session);
          break;
        case 'contextDetail':
          if (ids.includes(message.session))
            deliver(sample.host.contextReply(message, sample.contexts[message.session], sample.clock));
          break;
        case 'pathCompletion':
          deliver({ ...message, rows: [] });
          break;
        case 'savePinnedSetup':
          deliver({ type: 'savePinnedSetupResult', attempt: message.attempt, saved: false });
          break;
        case 'importPromptRecovery':
          deliver({ type: 'promptRecovery', submittedPrompts: [] });
          break;
        case 'ready':
          render();
          break;
        case 'showSession':
        case 'showReaderParent':
          visit(message.session);
          break;
        case 'goBack':
        case 'goForward':
          navigate(message.type);
          break;
        case 'refreshUsage':
        case 'newSession':
          break;
        case 'copy':
          copy(message.text);
          break;
        case 'note':
          comments = sample.commentRules.applyComment(comments, message.note);
          deliver({ type: 'notes', comments });
          break;
        case 'setViews':
          if (!Array.isArray(message.views)) break;
          views = message.views;
          railMessage();
          break;
        case 'labelEditor':
          if (ids.includes(message.session)) deliver(labelEditorReply(message.session));
          break;
        case 'setLabels':
          if (!ids.includes(message.session) || !Array.isArray(message.names)) break;
          labels = labelRules.setSessionLabels(
            labels,
            message.session,
            message.names.filter((name) => typeof name === 'string'),
          );
          railMessage();
          deliver(labelEditorReply(message.session));
          deliver({ type: 'labelsChanged', session: message.session });
          break;
        case 'setRailFilters':
          if (!Array.isArray(message.railFilters)) break;
          railFilters = message.railFilters;
          railMessage();
          break;
        case 'sessionMembership':
          membership(message.action, message.session);
          break;
        case 'setLayout':
          if (message.key === 'cardLayout' && ['compact', 'one-column', 'two-columns'].includes(message.value))
            layout = { ...layout, cardLayout: message.value };
          else if (message.key === 'promptPosition' && ['above', 'below'].includes(message.value))
            layout = { ...layout, promptPosition: message.value };
          else break;
          deliver({ type: 'layout', layout });
          break;
        case 'saveState':
          browserState = message.state;
          if (browserState && typeof browserState === 'object') {
            const read = Array.isArray(browserState.read) ? browserState.read : [];
            const readTo = new Map(
              Object.entries(browserState.readTo ?? {}).filter(([, at]) => typeof at === 'number'),
            );
            const since = typeof browserState.since === 'number' ? browserState.since : 0;
            let changed = false;
            for (const id of ids) {
              const isUnread =
                (readRules.newBySession(sample.payloads[id].cards, read, readTo, since).get(id) ?? 0) > 0;
              if (isUnread === unread.has(id)) continue;
              if (isUnread) unread.add(id);
              else unread.delete(id);
              changed = true;
            }
            if (changed) railMessage();
          }
          break;
        case 'painted':
        case 'perf':
        case 'armSessionDetails':
        case 'armSelectedText':
        case 'armComposer':
          break;
      }
    },
    getState() {
      return browserState ?? initialState;
    },
    setState(state) {
      browserState = state;
    },
  });

  for (const kind of ['paste', 'drop', 'dragenter', 'dragover', 'change', 'submit']) {
    document.addEventListener(
      kind,
      (event) => {
        if (kind === 'paste' && !event.clipboardData?.files.length) return;
        if (
          ['drop', 'dragenter', 'dragover'].includes(kind) &&
          !Array.from(event.dataTransfer?.types ?? []).includes('Files')
        )
          return;
        if (kind === 'change' && !(event.target instanceof HTMLInputElement && event.target.type === 'file')) return;
        event.preventDefault();
        event.stopImmediatePropagation();
      },
      true,
    );
  }
  document.addEventListener(
    'keydown',
    (event) => {
      const target = event.target;
      const prompt = target instanceof HTMLTextAreaElement && target.id === 'prompt';
      const editable = target instanceof Element && target.closest('input,textarea,[contenteditable]');
      const chord = sample.isSendChord(event, navigator.platform);
      const composing = event.isComposing || event.keyCode === 229;
      if (!editable) {
        const direction = sample.navigationShortcut(event, navigator.platform);
        if (direction) {
          event.preventDefault();
          event.stopImmediatePropagation();
          navigate(direction);
          return;
        }
      }
      const enter =
        prompt &&
        event.key === 'Enter' &&
        !event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        (composing || target.getAttribute('aria-expanded') !== 'true');
      if ((chord && (prompt || !editable)) || enter) {
        if (!composing) event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
    },
    true,
  );
  document.addEventListener(
    'click',
    (event) => {
      if (!(event.target instanceof Element)) return;
      if (exportDownloads.has(event.target.closest('a'))) return;
      const link = event.target.closest('#list .summary a[data-link]');
      const target = link && sample.parseSessionLink(link.dataset.link || '');
      if (target?.kind === 'session' && ids.includes(target.session)) return;
      if (event.target.closest('#composer .csend')) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      const label = event.target.closest('label');
      if (
        !event.target.closest('a,input[type="file"]') &&
        !(label?.control instanceof HTMLInputElement && label.control.type === 'file')
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    true,
  );
  document.getElementById('demo-theme').addEventListener('change', (event) => {
    const name = event.target.value;
    if (!['onedark', 'dark', 'light'].includes(name)) return;
    document.documentElement.dataset.theme = name;
    document.body.dataset.theme = name;
    document.body.className = name === 'light' ? 'vscode-light' : 'vscode-dark';
  });
})();
