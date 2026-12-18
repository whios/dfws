import assert from 'node:assert/strict';
import handler from '../api/staff/list-operation-audit-logs.js';
import fs from 'node:fs';
import vm from 'node:vm';
Object.assign(process.env,{SUPABASE_URL:'https://fixture.invalid',SUPABASE_SERVICE_ROLE_KEY:'fixture',SUPABASE_PUBLISHABLE_KEY:'fixture'});
const actor='10000000-0000-0000-0000-000000000001',rid='20000000-0000-0000-0000-000000000001';
let role='ai_officer',disabled=false,logRequests=[];
globalThis.fetch=async(url,options)=>{
 const u=new URL(url);let data=[];let headers={};
 if(u.pathname==='/auth/v1/user')data={id:actor};
 else if(u.pathname==='/rest/v1/profiles'&&u.searchParams.get('select')==='role,account_status')data=[{role,account_status:disabled?'disabled':'active'}];
 else if(u.pathname==='/rest/v1/profiles')data=[{id:actor,display_name:'实际操作人',email:'actor@fixture.invalid'}];
 else if(u.pathname==='/rest/v1/skill_resources')data=[{id:rid,partners:{owner_name:'成果归属人',department:'研究院'}}];
 else if(u.pathname==='/rest/v1/operation_audit_logs'){
  logRequests.push(u);assert.equal(options.headers.Prefer,'count=exact');
  const offset=Number(u.searchParams.get('offset'));data=Array.from({length:Math.min(50,123-offset)},(_,i)=>({id:String(offset+i),actor_id:actor,target_id:rid,target_type:'skill_resource',action:'重新提交成果'}));headers={'content-range':`${offset}-${offset+data.length-1}/123`};
 }
 return new Response(JSON.stringify(data),{status:200,headers});
};
async function call(page,authorization='Bearer fixture'){
 let status,body;const response={status(s){status=s;return this},setHeader(){return this},send(s){body=JSON.parse(s)}};
 await handler({method:'GET',url:'/api/staff/list-operation-audit-logs?page='+page,headers:{authorization}},response);return {status,body};
}
for(const [page,size] of [[1,50],[2,50],[3,23]]){const r=await call(page);assert.equal(r.status,200);assert.equal(r.body.rows.length,size);assert.equal(r.body.total,123);assert.equal(r.body.rows[0].actor_name,'实际操作人');assert.equal(r.body.rows[0].owner_name,'成果归属人');}
assert.equal(logRequests[1].searchParams.get('offset'),'50');
for(const r of ['brand_admin','partner','leader']){role=r;assert.equal((await call(1)).status,403)}
role='ai_officer';disabled=true;assert.equal((await call(1)).status,403);disabled=false;
assert.equal((await call(0)).status,400);assert.equal((await call('NaN')).status,400);assert.equal((await call(1,'')).status,401);

const code=fs.readFileSync(new URL('../personnel.js',import.meta.url),'utf8');
const start=code.indexOf('  const loadAudit =');const end=code.indexOf('  const load =',start);
const elements=new Map();const $=key=>{if(!elements.has(key))elements.set(key,{});return elements.get(key)};
const ctx={$ ,auditBusy:false,auditPage:1,esc:s=>String(s).replaceAll('<','&lt;'),window:{DfwsCloud:{listOperationAuditLogs:async(page)=>({page,pageSize:50,total:123,rows:[{action:'重新提交成果',created_at:'2026-12-18',target_type:'skill_resource',target_name:'成果',owner_name:'归属人',actor_name:'<操作者>',actor_email:'actor@fixture.invalid'}]})}}};
vm.runInNewContext(code.slice(start,end)+'\nglobalThis.run=loadAudit;',ctx);
await ctx.run(1);assert.equal($('#audit-prev').disabled,true);assert.equal($('#audit-next').disabled,false);
await ctx.run(3);assert.equal($('#audit-next').disabled,true);assert.equal($('#audit-prev').disabled,false);assert.match($('#audit-page-summary').textContent,/123.*3 \/ 3/);assert.match($('#operation-audit-body').innerHTML,/&lt;操作者>/);
console.log('PASS: history pagination, separate owner/operator, authorization, disabled accounts, invalid pages, UI navigation and escaping');
