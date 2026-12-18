const uuid = /^[0-9a-f-]{36}$/i;
export default async function handler(request, response) {
  const reply = (status, body) => response.status(status).setHeader('Content-Type', 'application/json; charset=utf-8').send(JSON.stringify(body));
  if (request.method !== 'GET') return reply(405, { error: '仅支持读取日志。' });
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY || !process.env.SUPABASE_PUBLISHABLE_KEY) return reply(503, { error: '日志服务尚未配置。' });
  const headers = { apikey: process.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}` };
  async function read(path, extraHeaders = {}) {
    const r = await fetch(`${process.env.SUPABASE_URL}${path}`, { headers: { ...headers, ...extraHeaders } });
    const data = await r.json();
    if (!r.ok) throw new Error(data.message || data.msg || '日志读取失败');
    return { data, headers: r.headers };
  }
  try {
    const token = String(request.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!token) return reply(401, { error: '请先登录。' });
    const auth = await fetch(`${process.env.SUPABASE_URL}/auth/v1/user`, { headers: { apikey: process.env.SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${token}` } });
    if (!auth.ok) return reply(401, { error: '登录状态已失效。' });
    const user = await auth.json();
    const { data: actors } = await read(`/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}&select=role,account_status`);
    if (!['manager', 'ai_officer'].includes(actors[0]?.role) || actors[0]?.account_status === 'disabled') return reply(403, { error: '仅人员权限管理员可以查看操作日志。' });
    const url = new URL(request.url, 'http://localhost');
    const page = Number(url.searchParams.get('page') || 1);
    const pageSize = 50;
    if (!Number.isSafeInteger(page) || page < 1 || page > 1000000) return reply(400, { error: '页码无效。' });
    const result = await read(`/rest/v1/operation_audit_logs?select=*&order=created_at.desc,id.desc&offset=${(page - 1) * pageSize}&limit=${pageSize}`, { Prefer: 'count=exact' });
    const total = Number(result.headers.get('content-range')?.split('/')[1]);
    if (!Number.isSafeInteger(total) || total < 0) throw new Error('日志总条数读取失败。');
    const logs = result.data;
    const actorIds = [...new Set(logs.map(r => r.actor_id).filter(id => uuid.test(id || '')))];
    const resourceIds = [...new Set(logs.filter(r => r.target_type === 'skill_resource').map(r => r.target_id).filter(id => uuid.test(id || '')))];
    const [people, resources] = await Promise.all([
      actorIds.length ? read(`/rest/v1/profiles?id=in.(${actorIds.join(',')})&select=id,display_name,email`) : { data: [] },
      resourceIds.length ? read(`/rest/v1/skill_resources?id=in.(${resourceIds.join(',')})&select=id,partners(owner_name,brand,department)`) : { data: [] }
    ]);
    const peopleById = new Map(people.data.map(p => [p.id, p]));
    const resourcesById = new Map(resources.data.map(r => [r.id, r]));
    const rows = logs.map(log => {
      const actor = peopleById.get(log.actor_id);
      const linked = resourcesById.get(log.target_id)?.partners;
      const owner = Array.isArray(linked) ? linked[0] : linked;
      return { ...log, actor_name: actor?.display_name || actor?.email || log.details?.actor_name || '未记录操作人', actor_email: actor?.email || '', owner_name: owner?.owner_name || log.details?.owner_name || '', department: owner?.department || '' };
    });
    return reply(200, { rows, total, page, pageSize });
  } catch (error) { return reply(500, { error: error?.message || '日志读取失败。' }); }
}
