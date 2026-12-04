import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

const root = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(root, 'data');
const dbFile = path.join(dataDir, 'radar.json');
const mime = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.svg':'image/svg+xml' };
let db = { services: [], contracts: [], changes: [] };
await fs.mkdir(dataDir, { recursive: true });
try { db = JSON.parse(await fs.readFile(dbFile, 'utf8')); } catch {}
async function save() { await fs.writeFile(dbFile, JSON.stringify(db, null, 2)); }
function send(res, status, body, type='application/json; charset=utf-8') { res.writeHead(status, { 'content-type': type, 'access-control-allow-origin':'*' }); res.end(type.startsWith('application/json') ? JSON.stringify(body) : body); }
async function body(req) { let s=''; for await (const c of req) { s+=c; if(s.length>13_000_000) throw Error('Filen er for stor (maks 12 MB).'); } return JSON.parse(s || '{}'); }
const methods = new Set(['get','put','post','delete','options','head','patch','trace']);
function operations(spec) { const out=new Map(); for(const [p, item] of Object.entries(spec.paths||{})) for(const [m, op] of Object.entries(item||{})) if(methods.has(m.toLowerCase())) out.set(`${m.toUpperCase()} ${p}`, {path:p, method:m.toLowerCase(), op, item}); return out; }
function schemaAt(value, spec, seen=new Set()) {
  if(!value || typeof value!=='object') return value;
  if(value.$ref?.startsWith('#/')) { if(seen.has(value.$ref)) return value; seen.add(value.$ref); const target=value.$ref.slice(2).split('/').map(x=>x.replaceAll('~1','/').replaceAll('~0','~')).reduce((a,k)=>a?.[k],spec); return schemaAt(target,spec,seen); }
  if(Array.isArray(value)) return value.map(v=>schemaAt(v,spec,seen));
  return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,schemaAt(v,spec,seen)]));
}
function compareSchema(oldS, newS, label, mode, out, specOld, specNew) {
  if(!oldS || !newS) return;
  oldS=schemaAt(oldS,specOld); newS=schemaAt(newS,specNew);
  if(oldS.type && newS.type && oldS.type!==newS.type) out.push({kind:'breaking', label, detail:`Skjematype endret fra ${oldS.type} til ${newS.type}.`});
  const oldReq=new Set(oldS.required||[]), newReq=new Set(newS.required||[]);
  for(const p of Object.keys(oldS.properties||{})) if(!(p in (newS.properties||{}))) out.push({kind:'breaking', label, detail:`Feltet «${p}» er fjernet.`});
  for(const p of Object.keys(newS.properties||{})) if(!(p in (oldS.properties||{}))) {
    if(mode==='request' && newReq.has(p)) out.push({kind:'breaking', label, detail:`Nytt obligatorisk felt «${p}».`});
    else out.push({kind:'additive', label, detail:`Nytt felt «${p}»${newReq.has(p)?' (obligatorisk)':''}.`});
  }
  for(const p of oldReq) if(!newReq.has(p)) out.push({kind:'additive',label,detail:`Feltet «${p}» er ikke lenger obligatorisk.`});
  for(const p of newReq) if(!oldReq.has(p) && p in (oldS.properties||{})) out.push({kind:'breaking',label,detail:`Feltet «${p}» er nå obligatorisk.`});
  if(oldS.enum && newS.enum) {
    const removed=oldS.enum.filter(x=>!newS.enum.includes(x)), added=newS.enum.filter(x=>!oldS.enum.includes(x));
    if(removed.length) out.push({kind:mode==='request'?'breaking':'review',label,detail:`Verdier fjernet fra enum: ${removed.join(', ')}.`});
    if(added.length) out.push({kind:mode==='response'?'review':'additive',label,detail:`Verdier lagt til i enum: ${added.join(', ')}.`});
  }
  for(const p of Object.keys(oldS.properties||{})) if(newS.properties?.[p]) compareSchema(oldS.properties[p],newS.properties[p],`${label} → ${p}`,mode,out,specOld,specNew);
  if(oldS.items && newS.items) compareSchema(oldS.items,newS.items,`${label}[]`,mode,out,specOld,specNew);
}
function refs(spec) { let n=0; const walk=x=>{ if(!x||typeof x!=='object')return; if(typeof x.$ref==='string'&&!x.$ref.startsWith('#/')) n++; for(const v of Object.values(x))walk(v); }; walk(spec); return n; }
function diff(a,b) {
  const out=[], A=operations(a), B=operations(b);
  for(const [key,x] of A) if(!B.has(key)) out.push({kind:'breaking',label:key,detail:'Operasjonen er fjernet.'});
  for(const [key,x] of B) if(!A.has(key)) out.push({kind:'additive',label:key,detail:'Ny operasjon.'});
  for(const [key,x] of A) { const y=B.get(key); if(!y) continue;
    const pars=o=>[...(o.item.parameters||[]),...(o.op.parameters||[])];
    const oldP=pars(x), newP=pars(y), id=p=>`${p.in}:${p.name}`;
    for(const p of oldP) if(!newP.some(q=>id(q)===id(p))) out.push({kind:'breaking',label:key,detail:`Parameter ${p.in} «${p.name}» er fjernet.`});
    for(const p of newP) { const prev=oldP.find(q=>id(q)===id(p)); if(!prev) out.push({kind:p.required?'breaking':'additive',label:key,detail:`Parameter ${p.in} «${p.name}» lagt til${p.required?' som obligatorisk':''}.`}); else if(!prev.required&&p.required) out.push({kind:'breaking',label:key,detail:`Parameter «${p.name}» er nå obligatorisk.`}); }
    if(!x.op.requestBody?.required && y.op.requestBody?.required) out.push({kind:'breaking',label:key,detail:'Request body er nå obligatorisk.'});
    const media=(o,type)=>Object.values(o||{}).flatMap(v=>Object.entries(v.content||{}).map(([ct,c])=>[ct,c.schema]));
    const oldRb=media({body:x.op.requestBody},''); const newRb=media({body:y.op.requestBody},'');
    if(oldRb[0]?.[1]&&newRb[0]?.[1]) compareSchema(oldRb[0][1],newRb[0][1],`${key} request`, 'request',out,a,b);
    const oldRes=x.op.responses||{}, newRes=y.op.responses||{};
    for(const code of Object.keys(oldRes)) if(!(code in newRes)) out.push({kind:'breaking',label:key,detail:`Respons ${code} er fjernet.`});
    for(const code of Object.keys(newRes)) if(!(code in oldRes)) out.push({kind:'additive',label:key,detail:`Respons ${code} lagt til.`});
    for(const code of Object.keys(oldRes)) if(newRes[code]) { const os=oldRes[code].content||{}, ns=newRes[code].content||{}; for(const ct of Object.keys(os)) if(!(ct in ns)) out.push({kind:'breaking',label:key,detail:`Responsformat ${ct} fjernet fra ${code}.`}); for(const ct of Object.keys(ns)) if(os[ct]?.schema&&ns[ct]?.schema) compareSchema(os[ct].schema,ns[ct].schema,`${key} response ${code}`, 'response',out,a,b); }
    if(JSON.stringify(x.op.security||a.security||[])!==JSON.stringify(y.op.security||b.security||[])) out.push({kind:'review',label:key,detail:'Sikkerhetskrav endret; vurder klienter og tilgang.'});
    if(y.op.deprecated && !x.op.deprecated) out.push({kind:'review',label:key,detail:'Operasjonen er markert som utgående.'});
  }
  const ext=refs(a)+refs(b); if(ext) out.push({kind:'review',label:'Eksterne $ref',detail:`Fant ${ext} ekstern(e) referanse(r). De er ikke hentet automatisk; vurder dem manuelt.`});
  return out;
}
function parseContract(raw, fileName='openapi.yaml') {
  const spec=/\.json(?:$|\?)/i.test(fileName)?JSON.parse(raw):YAML.parse(raw);
  if(!spec||!/^3\./.test(spec.openapi||'')||typeof spec.paths!=='object') throw Error('Forventet gyldig OpenAPI 3.x-dokument med paths. Swagger 2.0 må først konverteres til OpenAPI 3.x.');
  return spec;
}
async function fetchText(url) {
  const response=await fetch(url,{headers:{accept:'application/json, application/yaml, text/yaml, text/html;q=0.8, */*;q=0.5'},signal:AbortSignal.timeout(15000)});
  if(!response.ok) throw Error(`Kilden svarte ${response.status} ${response.statusText}.`);
  const text=await response.text(); if(text.length>12_000_000) throw Error('Kontrakten er større enn 12 MB.');
  return {text,url:response.url||url,type:response.headers.get('content-type')||''};
}
async function fetchSpec(sourceUrl) {
  let first=await fetchText(sourceUrl), target=first.url, raw=first.text;
  if(/<html|swagger-ui/i.test(raw.slice(0,5000)) && !/"openapi"\s*:\s*"3\./.test(raw)) {
    const base=new URL(target); let candidates=[];
    for(const match of raw.matchAll(/(?:url|specUrl)\s*[:=]\s*["']([^"']+)["']/gi)) candidates.push(match[1]);
    for(const match of raw.matchAll(/<script[^>]+src=["']([^"']*swagger-ui-init[^"']*)["']/gi)) candidates.push(new URL(match[1],base).href);
    const query=new URL(target).searchParams.get('url'); if(query)candidates.unshift(query);
    candidates.push(new URL('swagger-ui-init.js',target).href);
    let specRaw='', specUrl='';
    for(const candidate of [...new Set(candidates)]) {
      try {
        let u=new URL(candidate,base).href, result=await fetchText(u), txt=result.text;
        const configUrl=txt.match(/(?:"url"|url)\s*:\s*["']([^"']+)["']/i)?.[1];
        const configUrls=txt.match(/(?:"urls"|urls)\s*:\s*\[([\s\S]*?)\]/i)?.[1]?.match(/["']url["']\s*:\s*["']([^"']+)["']/i)?.[1];
        if(configUrl||configUrls) { u=new URL(configUrl||configUrls,result.url).href; result=await fetchText(u); }
        if(!/<html/i.test(result.text.slice(0,1000))){specRaw=result.text;specUrl=result.url;break;}
      } catch {}
    }
    if(!specRaw) throw Error('Fant ikke en OpenAPI 3.x-kontrakt fra Swagger-siden. Bruk direkte URL til JSON/YAML-kontrakten.');
    raw=specRaw;target=specUrl;
  }
  const spec=parseContract(raw,target);
  return {spec,raw,url:target};
}
async function importSpec(service, spec, fileName, source='upload', raw='') {
  const previous=db.contracts.filter(c=>c.serviceId===service.id).at(-1);
  const digest=createHash('sha256').update(raw||JSON.stringify(spec)).digest('hex');
  if(previous?.digest===digest) return {unchanged:true,contract:previous,report:null,service};
  const contract={id:randomUUID(),serviceId:service.id,fileName:String(fileName).slice(0,180),version:String(spec.info?.version||'Ukjent versjon'),importedAt:new Date().toISOString(),spec,digest,source,operationCount:operations(spec).size,externalRefs:refs(spec)};
  db.contracts.push(contract); service.latestContractId=contract.id;service.latestVersion=contract.version;service.operationCount=contract.operationCount;
  let report=null;
  if(previous){const items=diff(previous.spec,spec),counts={breaking:items.filter(x=>x.kind==='breaking').length,review:items.filter(x=>x.kind==='review').length,additive:items.filter(x=>x.kind==='additive').length};report={id:randomUUID(),serviceId:service.id,oldVersion:previous.version,newVersion:contract.version,createdAt:contract.importedAt,items,counts,consumerIds:[...(service.consumerIds||[])]};db.changes.unshift(report);db.changes=db.changes.slice(0,100);}
  service.lastSourceError='';await save();return {unchanged:false,contract,report,service};
}
async function checkSource(service) {
  service.lastCheckedAt=new Date().toISOString();
  try { const {spec,raw,url}=await fetchSpec(service.sourceUrl); const result=await importSpec(service,spec,url,'url',raw);service.lastSourceError='';await save();return result; }
  catch(error) { service.lastSourceError=error.message;await save();throw error; }
}
const app=http.createServer(async(req,res)=>{ try {
  const url=new URL(req.url,'http://localhost');
  if(req.method==='OPTIONS') { res.writeHead(204,{'access-control-allow-origin':'*','access-control-allow-methods':'GET,POST,OPTIONS','access-control-allow-headers':'content-type'}); return res.end(); }
  if(url.pathname==='/api/data'&&req.method==='GET') return send(res,200,db);
  if(url.pathname==='/api/services/source'&&req.method==='POST') { const d=await body(req),s=db.services.find(x=>x.id===d.serviceId);if(!s)return send(res,404,{error:'API ikke funnet.'});const sourceUrl=(d.sourceUrl||'').trim();if(sourceUrl){try{const parsed=new URL(sourceUrl);if(!['https:','http:'].includes(parsed.protocol))throw Error();}catch{return send(res,400,{error:'Kildeadressen må være en gyldig HTTP- eller HTTPS-lenke.'});}}s.sourceUrl=sourceUrl;s.lastSourceError='';await save();if(!sourceUrl)return send(res,200,{service:s,disabled:true});try{return send(res,200,await checkSource(s));}catch(e){return send(res,502,{error:e.message,service:s});} }
  if(url.pathname==='/api/services/check'&&req.method==='POST') { const d=await body(req),s=db.services.find(x=>x.id===d.serviceId);if(!s)return send(res,404,{error:'API ikke funnet.'});if(!s.sourceUrl)return send(res,400,{error:'Legg inn en kontraktkilde først.'});try{return send(res,200,await checkSource(s));}catch(e){return send(res,502,{error:e.message,service:s});} }
  if(url.pathname==='/api/services'&&req.method==='POST') { const d=await body(req); if(!d.name?.trim())return send(res,400,{error:'Navn på API mangler.'}); const s={id:randomUUID(),name:d.name.trim(),team:(d.team||'').trim(),repoUrl:(d.repoUrl||'').trim(),consumerIds:[],createdAt:new Date().toISOString()}; db.services.push(s); await save(); return send(res,201,s); }
  if(url.pathname==='/api/services/update'&&req.method==='POST') { const d=await body(req), s=db.services.find(x=>x.id===d.serviceId); if(!s)return send(res,404,{error:'API ikke funnet.'}); const repo=(d.repoUrl||'').trim(); if(repo){try{const u=new URL(repo);if(!['http:','https:'].includes(u.protocol))throw Error();}catch{return send(res,400,{error:'Repo-lenken må være en gyldig HTTP- eller HTTPS-adresse.'});}} s.repoUrl=repo; await save(); return send(res,200,s); }
  if(url.pathname==='/api/services/remove'&&req.method==='POST') { const d=await body(req); db.services=db.services.filter(s=>s.id!==d.id); db.contracts=db.contracts.filter(c=>c.serviceId!==d.id); db.changes=db.changes.filter(c=>c.serviceId!==d.id); for(const s of db.services)s.consumerIds=(s.consumerIds||[]).filter(x=>x!==d.id); await save(); return send(res,200,{ok:true}); }
  if(url.pathname==='/api/consumers'&&req.method==='POST') { const d=await body(req), s=db.services.find(x=>x.id===d.serviceId); if(!s)return send(res,404,{error:'API ikke funnet.'}); s.consumerIds=(d.consumerIds||[]).filter(id=>id!==s.id&&db.services.some(x=>x.id===id)); await save(); return send(res,200,s); }
  if(url.pathname==='/api/contract'&&req.method==='POST') { const d=await body(req),s=db.services.find(x=>x.id===d.serviceId);if(!s)return send(res,404,{error:'API ikke funnet.'});try{return send(res,201,await importSpec(s,parseContract(d.raw,d.fileName),d.fileName||'openapi.yaml','upload',d.raw));}catch(e){return send(res,400,{error:`Kunne ikke lese kontrakten: ${e.message}`});} }
  const requested=decodeURIComponent(url.pathname); const file=path.resolve(root,requested==='/'?'index.html':'.'+requested); if(!file.startsWith(root+path.sep))return send(res,403,{error:'Forbidden'}); const content=await fs.readFile(file); return send(res,200,content,mime[path.extname(file)]||'application/octet-stream');
 } catch(e) { send(res,500,{error:e.message||'Uventet feil.'}); } });
const port=Number(process.env.PORT||4175); app.listen(port,'0.0.0.0',()=>console.log(`Endringsradar kjører på http://localhost:${port}`));
setInterval(()=>{for(const service of db.services)if(service.sourceUrl)checkSource(service).catch(error=>console.error(`Kildesjekk for ${service.name} feilet: ${error.message}`));},15*60*1000).unref();
setTimeout(()=>{for(const service of db.services)if(service.sourceUrl)checkSource(service).catch(error=>console.error(`Oppstartssjekk for ${service.name} feilet: ${error.message}`));},5000).unref();
