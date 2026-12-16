-- Apply after 20261121_skill_versions.sql, before deploying the matching UI.
-- Keep uploaded_by as the original actor. Ownership follows the bound partner.
begin;

create or replace function public.dfws_owns_skill_resource(resource public.skill_resources)
returns boolean language sql stable security definer set search_path=public as $$
 select exists(select 1 from public.profiles p where p.id=auth.uid()
 and p.role='partner' and p.account_status is distinct from 'disabled'
 and p.partner_id=resource.partner_id);
$$;
revoke all on function public.dfws_owns_skill_resource(public.skill_resources) from public,anon;
grant execute on function public.dfws_owns_skill_resource(public.skill_resources) to authenticated;

create or replace function public.dfws_skill_result_recipient(resource public.skill_resources)
returns uuid language sql stable security definer set search_path=public as $$
 select coalesce((select p.id from public.profiles p where p.partner_id=resource.partner_id
 and p.role='partner' and p.account_status is distinct from 'disabled' order by p.id limit 1),resource.uploaded_by);
$$;
revoke all on function public.dfws_skill_result_recipient(public.skill_resources) from public,anon,authenticated;

create or replace function public.dfws_can_read_skill_resource(resource public.skill_resources)
returns boolean language sql stable security definer set search_path=public as $$
 select public.dfws_can_manage_skill_resource(resource)
 or exists(select 1 from public.profiles where id=auth.uid() and role='leader')
 or resource.uploaded_by=auth.uid()
 or public.dfws_owns_skill_resource(resource)
 or (resource.status='published' and (resource.visibility_scope='all_partners' or exists(
   select 1 from public.profiles viewer
   join public.partners vp on vp.id=viewer.partner_id
   join public.partners rp on rp.id=resource.partner_id
   where viewer.id=auth.uid() and vp.brand=rp.brand)));
$$;

-- Partners resubmit through the RPC below so they cannot rewrite uploaded_by,
-- partner_id, version_number, or the original submission history with a PATCH.
drop policy if exists "DFWS scoped staff and owners update skill resources" on public.skill_resources;
drop policy if exists "DFWS scoped staff update skill resources" on public.skill_resources;
create policy "DFWS scoped staff update skill resources" on public.skill_resources for update
 using(public.dfws_can_manage_skill_resource(skill_resources))
 with check(public.dfws_can_manage_skill_resource(skill_resources));

create or replace function public.dfws_validate_skill_revision(resource public.skill_resources, changes jsonb)
returns void language plpgsql security definer set search_path=public as $$
declare path text;
begin
 if not coalesce((changes->>'tested')::boolean,false) then raise exception '请先实际试用，再提交审核'; end if;
 if nullif(btrim(changes->>'title'),'') is null or nullif(btrim(changes->>'description'),'') is null
 or nullif(changes->>'file_path','') is null or nullif(changes->>'file_name','') is null
 or coalesce(changes->>'visibility_scope','') not in ('all_partners','brand_only')
 or coalesce((changes->>'size_bytes')::bigint,-1) not between 0 and 209715200
 then raise exception '成果资料不完整'; end if;
 path:=changes->>'file_path';
 if path is distinct from resource.file_path and split_part(path,'/',1)<>auth.uid()::text
 then raise exception '成果文件不属于当前伙伴'; end if;
 path:=public.skill_resource_field(changes->>'description','成果展示附件路径');
 if path is not null and path is distinct from public.skill_resource_field(resource.description,'成果展示附件路径')
 and split_part(path,'/',1)<>auth.uid()::text then raise exception '展示附件不属于当前伙伴'; end if;
end $$;
revoke all on function public.dfws_validate_skill_revision(public.skill_resources,jsonb) from public,anon,authenticated;

create or replace function public.resubmit_returned_skill(target_resource uuid, changes jsonb)
returns public.skill_resources language plpgsql security definer set search_path=public as $$
declare r public.skill_resources; result public.skill_resources;
begin
 select * into r from public.skill_resources where id=target_resource for update;
 if r.id is null or not public.dfws_owns_skill_resource(r) or r.status<>'rejected'
 then raise exception '只能重新提交归属本人且被退回的成果'; end if;
 perform public.dfws_validate_skill_revision(r,changes);
 update public.skill_resources set title=changes->>'title',description=changes->>'description',
 visibility_scope=changes->>'visibility_scope',file_name=changes->>'file_name',file_path=changes->>'file_path',
 mime_type=changes->>'mime_type',size_bytes=(changes->>'size_bytes')::bigint,
 status='pending',review_note=null,updated_at=now() where id=r.id returning * into result;
 insert into public.operation_audit_logs(actor_id,action,target_type,target_id,target_name,brand,details)
 values(auth.uid(),'重新提交成果','skill_resource',r.id,result.title,
 (select brand from public.partners where id=r.partner_id),jsonb_build_object('original_uploaded_by',r.uploaded_by));
 return result;
end $$;
revoke all on function public.resubmit_returned_skill(uuid,jsonb) from public,anon;
grant execute on function public.resubmit_returned_skill(uuid,jsonb) to authenticated;

drop policy if exists "Owners and scoped staff read versions" on public.skill_versions;
create policy "Owners and scoped staff read versions" on public.skill_versions for select to authenticated
 using(exists(select 1 from public.skill_resources r where r.id=resource_id
 and (public.dfws_owns_skill_resource(r) or r.uploaded_by=auth.uid() or public.dfws_can_manage_skill_resource(r))));

create or replace function public.submit_skill_version(target_resource uuid, expected_version integer, changes jsonb, update_note text)
returns public.skill_versions language plpgsql security definer set search_path=public as $$
declare r public.skill_resources; result public.skill_versions; snapshot jsonb;
begin
 select * into r from public.skill_resources where id=target_resource for update;
 if r.id is null or not public.dfws_owns_skill_resource(r) or r.status<>'published'
 then raise exception '只能为归属本人且已发布的成果提交新版本'; end if;
 if r.version_number is distinct from expected_version then raise exception '当前版本已更新，请刷新后重新提交'; end if;
 if exists(select 1 from public.skill_versions where resource_id=r.id and status='pending') then raise exception '已有新版本待审核，请勿重复提交'; end if;
 if length(btrim(coalesce(update_note,''))) not between 1 and 2000 then raise exception '请填写本次更新说明（不超过2000字）'; end if;
 perform public.dfws_validate_skill_revision(r,changes);
 snapshot:=jsonb_build_object('title',r.title,'description',r.description,'visibility_scope',r.visibility_scope,'file_name',r.file_name,'file_path',r.file_path,'mime_type',r.mime_type,'size_bytes',r.size_bytes);
 insert into public.skill_versions(resource_id,version_number,change_note,payload,previous_payload,submitted_by)
 values(r.id,r.version_number+1,btrim(update_note),changes,snapshot,auth.uid()) returning * into result;
 return result;
end $$;

create or replace function public.review_skill_version(target_version uuid, decision text, note text)
returns void language plpgsql security definer set search_path=public as $$
declare v public.skill_versions; r public.skill_resources; rid uuid;
begin
 select resource_id into rid from public.skill_versions where id=target_version;
 select * into r from public.skill_resources where id=rid for update;
 select * into v from public.skill_versions where id=target_version for update;
 if v.id is null or not coalesce(public.dfws_can_manage_skill_resource(r),false) or not exists(select 1 from public.profiles where id=auth.uid() and account_status<>'disabled') then raise exception '当前账号没有审核此版本的权限'; end if;
 if v.status<>'pending' then raise exception '该版本已处理，请刷新'; end if;
 if decision is null or decision not in ('published','rejected') then raise exception '请选择通过或退回'; end if;
 if decision='rejected' and nullif(btrim(note),'') is null then raise exception '退回时请填写修改意见'; end if;
 if decision='published' then
  if r.status<>'published' or r.version_number<>v.version_number-1 then raise exception '原成果状态或版本已变化，请重新核对'; end if;
  if v.previous_payload is distinct from jsonb_build_object('title',r.title,'description',r.description,'visibility_scope',r.visibility_scope,'file_name',r.file_name,'file_path',r.file_path,'mime_type',r.mime_type,'size_bytes',r.size_bytes) then raise exception '旧版内容已被修改，请退回新版本重新核对'; end if;
  update public.skill_resources set title=v.payload->>'title',description=v.payload->>'description',visibility_scope=v.payload->>'visibility_scope',file_name=v.payload->>'file_name',file_path=v.payload->>'file_path',mime_type=v.payload->>'mime_type',size_bytes=(v.payload->>'size_bytes')::bigint,version_number=v.version_number,updated_at=now() where id=r.id;
 end if;
 update public.skill_versions set status=decision,reviewed_by=auth.uid(),reviewed_at=now(),review_note=note where id=v.id;
 insert into public.operation_audit_logs(actor_id,action,target_type,target_id,target_name,brand,details)
 values(auth.uid(),case when decision='published' then '发布新版本' else '退回新版本' end,'skill_resource',r.id,r.title,
 (select brand from public.partners where id=r.partner_id),jsonb_build_object('version',v.version_number,'note',note));
 insert into public.notifications(recipient_id,skill_resource_id,kind,title,body)
 values(public.dfws_skill_result_recipient(r),r.id,case when decision='published' then 'skill_published' else 'skill_rejected' end,
 case when decision='published' then '新版本已发布' else '新版本需要修改' end,
 format('《%s》版本 v%s：%s',r.title,v.version_number,case when decision='published' then '审核通过，已切换至新版本。' else coalesce(note,'请修改后重新提交；旧版仍可用。') end));
end $$;

create or replace function public.dfws_can_read_version_file(path text)
returns boolean language sql stable security definer set search_path=public as $$
 select exists(select 1 from public.skill_versions v join public.skill_resources r on r.id=v.resource_id
 where (public.dfws_owns_skill_resource(r) or r.uploaded_by=auth.uid() or public.dfws_can_manage_skill_resource(r))
 and (v.payload->>'file_path'=path or public.skill_resource_field(v.payload->>'description','成果展示附件路径')=path
 or v.previous_payload->>'file_path'=path or public.skill_resource_field(v.previous_payload->>'description','成果展示附件路径')=path));
$$;

create or replace function public.create_skill_status_notification()
returns trigger language plpgsql security definer set search_path=public as $$
begin
 if old.status is not distinct from new.status or new.status not in ('published','rejected') then return new; end if;
 insert into public.notifications(recipient_id,skill_resource_id,kind,title,body)
 values(public.dfws_skill_result_recipient(new),new.id,
 case when new.status='published' then 'skill_published' else 'skill_rejected' end,
 case when new.status='published' then '成果已发布并入账' else '成果需要修改' end,
 case when new.status='published' then format('你的成果《%s》已通过审核，已进入资产台账并在成果库发布，伙伴可下载使用。',new.title)
 else format('你的成果《%s》被退回修改。审核说明：%s',new.title,coalesce(nullif(new.review_note,''),'请补充或修改后重新提交。')) end);
 return new;
end $$;

commit;
