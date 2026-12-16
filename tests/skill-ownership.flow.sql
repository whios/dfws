-- Disposable database only: run after skill-versions.fixture.sql and both migrations.
begin;
alter table public.skill_resources add column if not exists review_note text;
grant usage on schema public,auth,storage to authenticated;
grant select on public.profiles,public.partners,public.skill_resources,public.operation_audit_logs,public.notifications to authenticated;
grant update on public.skill_resources to authenticated;
alter table public.skill_resources enable row level security;
create policy "ownership test select" on public.skill_resources for select to authenticated
 using(public.dfws_can_read_skill_resource(skill_resources));
update public.profiles set account_status='active';
insert into public.partners values('00000000-0000-0000-0000-000000000003','先之','同品牌另一伙伴','部门');
insert into public.profiles values('10000000-0000-0000-0000-000000000006','partner','00000000-0000-0000-0000-000000000003','active');
insert into public.skill_resources(id,partner_id,uploaded_by,status,title,description,visibility_scope,file_name,file_path,size_bytes,version_number)
values('20000000-0000-0000-0000-000000000099','00000000-0000-0000-0000-000000000002',
 '10000000-0000-0000-0000-000000000004','rejected','代提交成果',
 E'成果类型：Skill\n\n成果展示附件路径：10000000-0000-0000-0000-000000000004/showcase.pdf\n\n成果展示附件名称：showcase.pdf',
 'brand_only','old.zip','10000000-0000-0000-0000-000000000004/old.zip',100,1);
create trigger ownership_test_notice after update of status on public.skill_resources
 for each row execute function public.create_skill_status_notification();

select set_config('test.uid','10000000-0000-0000-0000-000000000002',false);
set role authenticated;
do $$declare r public.skill_resources; payload jsonb;
begin
 select * into r from public.skill_resources where id='20000000-0000-0000-0000-000000000099';
 assert r.id is not null,'Owner must read a returned result submitted by staff';
 assert public.dfws_owns_skill_resource(r);
 -- Direct PATCH cannot alter submission attribution or approve a result.
 update public.skill_resources set uploaded_by=auth.uid(),status='published' where id=r.id;
 assert not found,'Partner must use the guarded resubmission RPC';
 payload:=jsonb_build_object('title','修改后重提','description',r.description,'visibility_scope','brand_only',
 'file_name',r.file_name,'file_path',r.file_path,'size_bytes',r.size_bytes,'tested',true,
 'uploaded_by',auth.uid(),'partner_id','00000000-0000-0000-0000-000000000001','status','published','version_number',99);
 r:=public.resubmit_returned_skill(r.id,payload);
 assert r.status='pending' and r.version_number=1 and r.partner_id='00000000-0000-0000-0000-000000000002';
 assert r.uploaded_by='10000000-0000-0000-0000-000000000004','Original operator must remain unchanged';
 assert r.file_path='10000000-0000-0000-0000-000000000004/old.zip';
 assert public.skill_resource_field(r.description,'成果展示附件路径')='10000000-0000-0000-0000-000000000004/showcase.pdf';
 begin
  perform public.resubmit_returned_skill(r.id,payload);
  raise exception 'TEST SHOULD FAIL';
 exception when others then if sqlerrm='TEST SHOULD FAIL' then raise; end if; end;
 assert exists(select 1 from public.operation_audit_logs where target_id=r.id and actor_id=auth.uid() and action='重新提交成果');
end $$;
reset role;

-- Brand reviewer returns the result; notify the bound owner rather than proxy.
select set_config('test.uid','10000000-0000-0000-0000-000000000004',false);
set role authenticated;
update public.skill_resources set status='rejected',review_note='补充试用说明'
 where id='20000000-0000-0000-0000-000000000099';
reset role;
do $$begin
 assert (select recipient_id from public.notifications where skill_resource_id='20000000-0000-0000-0000-000000000099' limit 1)='10000000-0000-0000-0000-000000000002';
end $$;

-- Wrong partner, cross-brand staff, read-only leader, disabled owner are rejected.
do $$declare r public.skill_resources; payload jsonb; uid text;
begin
 select * into r from public.skill_resources where id='20000000-0000-0000-0000-000000000099';
 payload:=jsonb_build_object('title',r.title,'description',r.description,'visibility_scope','brand_only',
 'file_name',r.file_name,'file_path',r.file_path,'size_bytes',r.size_bytes,'tested',true);
 foreach uid in array array['10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000005','10000000-0000-0000-0000-000000000006'] loop
  perform set_config('test.uid',uid,false);
  assert not public.dfws_owns_skill_resource(r);
  perform expect_fail(format('select public.resubmit_returned_skill(%L,%L)',r.id,payload));
  if uid<>'10000000-0000-0000-0000-000000000005' and uid<>'10000000-0000-0000-0000-000000000006' then
   assert not public.dfws_can_read_skill_resource(r);
  end if;
 end loop;
 perform set_config('test.uid','10000000-0000-0000-0000-000000000002',false);
 update public.profiles set account_status='disabled' where id=auth.uid();
 perform expect_fail(format('select public.resubmit_returned_skill(%L,%L)',r.id,payload));
 update public.profiles set account_status='active' where id=auth.uid();
 perform expect_fail(format('select public.resubmit_returned_skill(%L,%L)',r.id,payload||'{"tested":false}'::jsonb));
 perform expect_fail(format('select public.resubmit_returned_skill(%L,%L)',r.id,payload||'{"file_path":"someone/private.zip"}'::jsonb));
 perform expect_fail(format('select public.resubmit_returned_skill(%L,%L)',r.id,payload||'{"description":"成果展示附件路径：someone/private.pdf"}'::jsonb));
end $$;

-- Publish and iterate the same delegated result; no duplicate resource or attribution change.
select set_config('test.uid','10000000-0000-0000-0000-000000000004',false);
update public.skill_resources set status='published' where id='20000000-0000-0000-0000-000000000099';
select set_config('test.uid','10000000-0000-0000-0000-000000000002',false);
set role authenticated;
do $$declare r public.skill_resources; v public.skill_versions; payload jsonb;
begin
 select * into r from public.skill_resources where id='20000000-0000-0000-0000-000000000099';
 payload:=jsonb_build_object('title','归属伙伴提交v2','description',r.description,'visibility_scope','brand_only',
 'file_name',r.file_name,'file_path',r.file_path,'size_bytes',r.size_bytes,'tested',true);
 v:=public.submit_skill_version(r.id,1,payload,'本人试用并更新');
 assert v.submitted_by=auth.uid();
 assert exists(select 1 from public.skill_versions where id=v.id),'Owner must read version history';
 assert public.dfws_can_read_version_file(r.file_path);
 assert (select version_number from public.skill_resources where id=r.id)=1;
end $$;
reset role;
do $$declare v public.skill_versions; r public.skill_resources;
begin
 select * into v from public.skill_versions where resource_id='20000000-0000-0000-0000-000000000099' and status='pending';
 perform set_config('test.uid','10000000-0000-0000-0000-000000000004',false);
 perform public.review_skill_version(v.id,'rejected','补充后再提交');
 perform set_config('test.uid','10000000-0000-0000-0000-000000000002',false);
 v:=public.submit_skill_version(v.resource_id,1,v.payload,'已补充');
 perform set_config('test.uid','10000000-0000-0000-0000-000000000004',false);
 perform public.review_skill_version(v.id,'published','通过');
 select * into r from public.skill_resources where id=v.resource_id;
 assert r.version_number=2 and r.uploaded_by='10000000-0000-0000-0000-000000000004';
 assert (select count(*) from public.skill_resources where id=r.id)=1;
 assert not exists(select 1 from public.notifications where skill_resource_id=r.id and recipient_id<>'10000000-0000-0000-0000-000000000002');
 raise notice 'PASS: delegated owner visibility, RLS, retained files and operator, guarded resubmission, audit, version reject/resubmit/publish, owner notifications';
end $$;
rollback;
