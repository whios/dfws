/* global supabase */
(function () {
  // 文件协议没有可持久化的网页登录来源，不能承载 Supabase 的邮件登录回跳。
  if (window.location.protocol === 'file:') {
    window.location.replace('https://dfws.wendywang.club');
    return;
  }
  // Some embedded browsers expose getRandomValues but not randomUUID.
  function createUuid() {
    const api = globalThis.crypto;
    if (typeof api?.randomUUID === 'function') return api.randomUUID();
    if (typeof api?.getRandomValues !== 'function') {
      throw new Error('当前浏览器无法生成安全的文件编号，请使用新版 Edge 或 Chrome 通过 HTTPS 打开平台。');
    }
    const bytes = new Uint8Array(16);
    api.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
  }

  const config = window.DFWS_SUPABASE;
  const authRedirect = `${window.location.search}${window.location.hash}`;
  const isRecoveryRedirect = /(?:[?#&])type=recovery(?:[&#]|$)/.test(authRedirect);
  const isInviteRedirect = /(?:[?#&])type=invite(?:[&#]|$)/.test(authRedirect);
  // Supabase may finish verification with either type=invite/recovery or a PKCE code.
  // All password setup callbacks must enter the partner page, never the admin home.
  const isCodeRedirect = new URLSearchParams(window.location.search).has('code');
  const isPasswordSetupRedirect = isRecoveryRedirect || isInviteRedirect || isCodeRedirect;
  if (isPasswordSetupRedirect && !document.body.classList.contains('self-review-page')) {
    const partnerUrl = new URL('self-review.html', window.location.href);
    partnerUrl.search = window.location.search;
    partnerUrl.hash = window.location.hash;
    window.location.replace(partnerUrl.href);
    return;
  }
  // 邮件通常会在默认浏览器打开；implicit 让回跳浏览器可直接建立会话，避免 PKCE 跨浏览器丢失 verifier。
  const client = supabase.createClient(config.url, config.publishableKey, { auth: { flowType: 'implicit', detectSessionInUrl: true, persistSession: true } });
  const readOnly = false;
  const localPreview = ['localhost', '127.0.0.1'].includes(window.location.hostname);
  let profile = null;
  let remoteHasData = false;
  let syncTimer = null;
  const localRatingKey = 'dfws-skill-ratings-preview-v1';
  const localAccessKey = 'dfws-skill-access-preview-v1';
  const localEvaluationCampaignKey = 'dfws-skill-evaluation-campaigns-preview-v1';
  const localEvaluationResponseKey = 'dfws-skill-evaluation-responses-preview-v1';
  const isUuid = (id) => /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(id || '');
  const byPartner = (rows) => new Map(rows.map((row) => [`${row.owner_name}|${row.brand}`, row]));
  const staff = () => !readOnly && ['manager', 'brand_admin', 'ai_officer'].includes(profile?.role);
  const personnelAdmin = () => !readOnly && ['manager', 'ai_officer'].includes(profile?.role);
  const brandAdmin = () => profile?.role === 'brand_admin';
  // 视角仅决定页面入口，不改变会话角色、数据库权限或伙伴绑定。
  const managementAccess = () => profile?.account_status !== 'disabled' && ['manager', 'brand_admin', 'ai_officer', 'leader'].includes(profile?.role);
  const canSubmitOwnSkill = () => profile?.account_status !== 'disabled' && Boolean(profile?.partner_id) && ['partner', 'manager', 'brand_admin', 'ai_officer'].includes(profile?.role);
  const ownsSubmission = resource => Boolean(profile?.partner_id && profile.account_status !== 'disabled' && resource?.partner_id === profile.partner_id);
  function updateViewSwitch() {
    for (const id of ['switch-to-partner', 'switch-to-admin']) {
      const link = document.querySelector('#' + id);
      if (link) { link.hidden = !managementAccess(); link.classList.toggle('is-hidden', !managementAccess()); }
    }
  }

  // partner_id identifies the maintainer; uploaded_by preserves who submitted it.
  const ownsSkill = (resource) => Boolean(profile?.role === 'partner' && profile.account_status !== 'disabled' && profile.partner_id && resource?.partner_id === profile.partner_id);
  const managementBrand = () => profile?.management_brand || null;
  const requireWritable = () => {
    if (localPreview) throw new Error('本地审核版只读取云端数据，禁止修改或发送通知。');
    if (readOnly) throw new Error('当前系统为云端只读模式，禁止写入。');
  };
  const status = (text) => { const el = document.querySelector('#cloud-state'); if (el) el.textContent = localPreview ? '本地审核版 · 仅查看云端数据' : text; };
  const showLogin = (show) => document.querySelector('#auth-gate')?.classList.toggle('is-hidden', !show);
  const showPasswordReset = (show) => document.querySelector('#reset-gate')?.classList.toggle('is-hidden', !show);
  const roleLabel = (role) => ({ partner: '伙伴', manager: '负责人', brand_admin: '品牌管理员', ai_officer: 'AI 应用官', leader: '领导只读' })[role] || '待分配';
  const readLocalList = (key) => {
    try { const value = JSON.parse(localStorage.getItem(key) || '[]'); return Array.isArray(value) ? value : []; }
    catch { return []; }
  };
  const writeLocalList = (key, value) => localStorage.setItem(key, JSON.stringify(value));

  async function getProfile(user) {
    const { data, error } = await client.from('profiles').select('id, email, display_name, role, partner_id, account_status, partners(brand)').eq('id', user.id).single();
    if (error) throw error;
    if (data.account_status === 'disabled') {
      await client.auth.signOut();
      profile = null;
      showLogin(true);
      document.querySelector('#auth-message').textContent = '该账号已停用，请联系 AI 应用官或负责人。';
      status('账号已停用');
      return false;
    }
    const linkedPartner = Array.isArray(data.partners) ? data.partners[0] : data.partners;
    profile = { ...data, management_brand: linkedPartner?.brand || null };
    document.querySelector('[data-view="permissions"]')?.toggleAttribute('hidden', !personnelAdmin());
    const skillsNav = document.querySelector('[data-view="skills"]');
    if (skillsNav) skillsNav.textContent = data.role === 'leader' ? '成果进度总览' : '成果审核与发布';
    const accountState = document.querySelector('#account-state');
    if (accountState) accountState.textContent = `${data.display_name || data.email} · ${roleLabel(data.role)}`;
    updateViewSwitch();
    status('已连接云端');
    return true;
  }

  async function loadState() {
    const [partnersRes, assetsRes, risksRes, reviewsRes, resourcesRes, brandReviewProgress] = await Promise.all([
      client.from('partners').select('*').order('brand').order('owner_name'), client.from('assets').select('*, skill_resources(status)').order('created_at'),
      client.from('risks').select('*').order('due_date'), client.from('reviews').select('*'),
      client.from('skill_resources').select('id, partner_id, status, created_at, partners(owner_name, brand, department)').order('created_at', { ascending: false }),
      brandAdmin() ? listBrandReviewProgress().catch((error) => { console.error('Brand review progress unavailable', error); return []; }) : Promise.resolve([])
    ]);
    for (const result of [partnersRes, assetsRes, risksRes, reviewsRes, resourcesRes]) if (result.error) throw result.error;
    const hasBrandScope = brandAdmin();
    const scopedBrand = hasBrandScope ? managementBrand() : null;
    const scopedPartnersData = hasBrandScope ? partnersRes.data.filter((item) => item.brand === scopedBrand) : partnersRes.data;
    const scopedPartnerIds = new Set(scopedPartnersData.map((item) => item.id));
    const scopedAssets = hasBrandScope ? assetsRes.data.filter((item) => item.brand === scopedBrand) : assetsRes.data;
    const scopedRisks = hasBrandScope ? risksRes.data.filter((item) => item.brand === scopedBrand) : risksRes.data;
    const scopedReviews = hasBrandScope ? reviewsRes.data.filter((item) => scopedPartnerIds.has(item.partner_id)) : reviewsRes.data;
    const scopedResources = hasBrandScope ? resourcesRes.data.filter((item) => item.partners?.brand === scopedBrand) : resourcesRes.data;
    remoteHasData = scopedPartnersData.length > 0;
    if (!remoteHasData) return null;
    const partners = scopedPartnersData.map((p) => ({ id: p.id, owner: p.owner_name, brand: p.brand, department: p.department }));
    const reviews = {};
    scopedReviews.forEach((r) => { const partner = scopedPartnersData.find((p) => p.id === r.partner_id); if (partner) reviews[partner.owner_name] = { self: r.self_review, selfLevel: r.self_level, manager: r.manager_review, managerLevel: r.manager_level, officer: r.officer_review, officerLevel: r.officer_level }; });
    const publicationStatus = (status) => ({ pending: '待审核', published: '已发布', rejected: '退回修改', archived: '已下架' })[status] || '待审核';
    window.DfwsBrandReviewProgress = brandReviewProgress;
    return { partners, reviews, assets: scopedAssets.map((a) => ({ id: a.id, resourceId: a.skill_resource_id || null, name: a.name, type: a.asset_type, brand: a.brand, department: a.department, owner: a.owner_name, platform: a.platform, task: a.task, calls: a.calls, level: a.skill_resources?.status && a.verification_level === 'V0' ? 'V1' : a.verification_level, status: a.skill_resources?.status ? publicationStatus(a.skill_resources.status) : '补录资产', sourceStatus: a.skill_resources?.status || null, evidence: a.evidence_path, review: a.review_note, checks: a.checks || [] })), risks: scopedRisks.map((r) => ({ id: r.id, kind: r.kind, priority: r.priority, brand: r.brand, owner: r.owner_name, due: r.due_date, status: r.status, note: r.note })), submissions: scopedResources.map((r) => ({ id: r.id, partnerId: r.partner_id, status: r.status, createdAt: r.created_at, owner: r.partners?.owner_name || '未关联伙伴', brand: r.partners?.brand || '未填写品牌', department: r.partners?.department || '未填写部门' })) };
  }
  async function listBrandReviewProgress() {
    const { data: { session } } = await client.auth.getSession();
    if (!session?.access_token) throw new Error('登录状态已失效，请重新登录。');
    const response = await fetch('/api/staff/list-brand-review-progress', { headers: { Authorization: `Bearer ${session.access_token}` } });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || '品牌审核进度加载失败。');
    return result.brands || [];
  }

  async function writeState(state) {
    requireWritable();
    if (!staff()) throw new Error('当前账号没有编辑云端台账的权限。请联系 AI 应用官或品牌管理员开通。');
    const partnersResult = await client.from('partners').upsert(state.partners.map((p) => ({ owner_name: p.owner, brand: p.brand, department: p.department })), { onConflict: 'owner_name,brand,department' }).select();
    if (partnersResult.error) throw partnersResult.error;
    const savedPartners = await client.from('partners').select('*');
    if (savedPartners.error) throw savedPartners.error;
    const index = byPartner(savedPartners.data);
    const assetsResult = await client.from('assets').upsert(state.assets.map((a) => { const partner = index.get(`${a.owner}|${a.brand}`); return { ...(isUuid(a.id) ? { id: a.id } : {}), ...(isUuid(a.resourceId) ? { skill_resource_id: a.resourceId } : {}), partner_id: partner?.id || null, name: a.name, asset_type: a.type, brand: a.brand, department: a.department, owner_name: a.owner, platform: a.platform || null, task: a.task, calls: Number(a.calls) || 0, verification_level: a.level, verification_status: a.status, evidence_path: a.evidence || null, review_note: a.review || null, checks: a.checks || [] }; })).select();
    if (assetsResult.error) throw assetsResult.error;
    const risksResult = await client.from('risks').upsert(state.risks.map((r) => ({ ...(isUuid(r.id) ? { id: r.id } : {}), kind: r.kind, priority: r.priority, brand: r.brand, owner_name: r.owner, due_date: r.due, status: r.status, note: r.note }))).select();
    if (risksResult.error) throw risksResult.error;
    const reviewPayload = Object.entries(state.reviews || {}).map(([owner, r]) => { const p = state.partners.find((item) => item.owner === owner); const partner = p && index.get(`${p.owner}|${p.brand}`); return partner && { partner_id: partner.id, self_review: r.self || '', self_level: r.selfLevel || '未填写', manager_review: r.manager || '', manager_level: r.managerLevel || '未填写', officer_review: r.officer || '', officer_level: r.officerLevel || '待点评' }; }).filter(Boolean);
    if (reviewPayload.length) { const reviewsResult = await client.from('reviews').upsert(reviewPayload, { onConflict: 'partner_id' }); if (reviewsResult.error) throw reviewsResult.error; }
    remoteHasData = true;
    // 首次写入由数据库生成 UUID；回填内存状态，避免下一次保存重复插入。
    const refreshed = await loadState();
    if (refreshed) Object.assign(state, refreshed);
    status('云端已同步');
  }

  async function init() {
    const passwordInput = document.querySelector('#auth-password');
    const passwordToggle = document.querySelector('[data-password-toggle]');
    const renderPasswordToggle = () => {
      if (!passwordInput || !passwordToggle) return;
      const visible = passwordInput.type === 'text';
      passwordToggle.setAttribute('aria-label', visible ? '隐藏密码' : '显示密码');
      passwordToggle.title = visible ? '隐藏密码' : '显示密码';
      passwordToggle.innerHTML = `<i data-lucide="${visible ? 'eye-off' : 'eye'}" aria-hidden="true"></i>`;
      window.lucide?.createIcons({ attrs: { 'aria-hidden': 'true' } });
    };
    passwordToggle?.addEventListener('click', () => { passwordInput.type = passwordInput.type === 'password' ? 'text' : 'password'; renderPasswordToggle(); passwordInput.focus(); });
    renderPasswordToggle();
    document.querySelector('#reset-form')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const password = document.querySelector('#reset-password').value;
      const confirmation = document.querySelector('#reset-password-confirm').value;
      const message = document.querySelector('#reset-message');
      const submit = document.querySelector('#reset-submit');
      if (password !== confirmation) { message.textContent = '两次输入的密码不一致'; return; }
      submit.disabled = true;
      const { error } = await client.auth.updateUser({ password });
      submit.disabled = false;
      if (error) { message.textContent = error.message || '密码设置失败，请重新打开邮件链接。'; return; }
      await client.auth.signOut();
      window.history.replaceState({}, document.title, window.location.pathname);
      showPasswordReset(false); showLogin(true);
      document.querySelector('#auth-message').textContent = '密码已设置，请使用新密码登录。';
      status('请使用新密码登录');
    });
    document.querySelector('#auth-form')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const username = document.querySelector('#auth-username').value.trim().toLowerCase();
      const password = document.querySelector('#auth-password').value;
      // 已开通邮箱的伙伴可用拼音账号或邮箱登录；管理员测试账号仍沿用内部账号。
      const aliases = {
        wanghui: 'wanghui@dfws.internal', luzong: 'luzong@dfws.internal', wanghui01: 'wanghui01@dfwsgroup.com',
        sunliqiang: 'sunliqiang@dfwsgroup.com', wudan: 'wudan@dfwsgroup.com', wangqingqing: 'wangqingqing@dfwsgroup.com', limengcong: 'limengcong@dfwsgroup.com', qiujuan: 'qiujuan@dfwsgroup.com', zhangzhe: 'zhangzhe@dfwsgroup.com',
        user01: 'user01@dfws.internal', user02: 'user02@dfws.internal', user03: 'user03@dfws.internal'
      };
      // 公司邮箱按拼音命名时，可直接输入邮箱前缀；保留既有内部管理和测试账号映射。
      const email = aliases[username] || (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(username) ? username : (/^[a-z0-9._-]+$/.test(username) ? `${username}@dfwsgroup.com` : null));
      const submit = document.querySelector('#auth-submit');
      if (!email) { document.querySelector('#auth-message').textContent = '登录名或密码错误'; return; }
      submit.disabled = true;
      const { data, error } = await client.auth.signInWithPassword({ email, password });
      submit.disabled = false;
      if (error || !data.session) { document.querySelector('#auth-message').textContent = '登录名或密码错误'; return; }
      if (!(await getProfile(data.user))) return;
      const partnerPage = document.body.classList.contains('self-review-page');
      if (profile?.role === 'partner' && !partnerPage) { window.location.replace('self-review.html'); return; }
      if (profile?.role !== 'partner' && !managementAccess() && partnerPage) { window.location.replace('index.html'); return; }
      window.location.reload();
    });
    document.querySelector('#sign-out')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      const redirect = button.dataset.signOutRedirect;
      const label = button.textContent;
      button.disabled = true;
      button.textContent = '正在退出…';
      try {
        const { error } = await client.auth.signOut();
        if (error) throw error;
        if (redirect) window.location.replace(redirect);
        else window.location.reload();
      } catch (error) {
        button.disabled = false;
        button.textContent = label;
        window.alert('退出未完成，请检查网络后重试。');
        console.error('Sign out failed', error);
      }
    });
    const { data: { session } } = await client.auth.getSession();
    if (isPasswordSetupRedirect) {
      if (!session) {
        showLogin(false);
        showPasswordReset(false);
        document.querySelector('#auth-message').textContent = '链接已失效或无法验证，请联系 AI 应用官重新发送。';
        status('密码设置链接无效');
        return null;
      }
      showLogin(false);
      showPasswordReset(true);
      status('请设置新密码');
      return null;
    }
    if (!session) { showLogin(true); status('请登录后连接云端'); return null; }
    if (!(await getProfile(session.user))) return null;
    // 伙伴账号和管理端各自进入对应入口，避免越权浏览或误入错误页面。
    if (!document.body.classList.contains('self-review-page') && profile?.role === 'partner') {
      window.location.replace('self-review.html');
      return null;
    }
    if (document.body.classList.contains('self-review-page') && profile?.role !== 'partner' && !managementAccess()) {
      window.location.replace('index.html');
      return null;
    }
    showLogin(false); return loadState();
  }
  function queueSync(state) { if (localPreview || readOnly || !remoteHasData || !staff()) return; clearTimeout(syncTimer); syncTimer = setTimeout(() => writeState(state).catch((error) => { status('云端同步失败'); console.error(error); }), 600); }
  async function listProfiles() {
    if (!personnelAdmin()) throw new Error('仅 AI 应用官和负责人可以管理人员权限。');
    const { data: { session } } = await client.auth.getSession();
    if (!session?.access_token) throw new Error('登录状态已失效，请重新登录。');
    const response = await fetch('/api/staff/list-profiles', { headers: { Authorization: `Bearer ${session.access_token}` } });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || '人员账号加载失败。');
    return { profiles: result.profiles || [], partners: result.partners || [] };
  }
  // 成果审核只需要成果归属信息，不能复用包含账号和绑定关系的人员权限接口。
  async function listSkillPartners() {
    if (!staff()) throw new Error('当前账号没有查看成果归属信息的权限。');
    let query = client.from('partners').select('id, owner_name, brand, department').order('brand').order('owner_name');
    if (brandAdmin()) {
      const brand = managementBrand();
      if (!brand) return [];
      query = query.eq('brand', brand);
    }
    const { data, error } = await query;
    if (error) throw error;
    return data || [];
  }
  async function listOperationAuditLogs(page = 1) {
    if (!personnelAdmin()) throw new Error('仅 AI 应用官和负责人可以查看操作日志。');
    const { data: { session } } = await client.auth.getSession();
    if (!session?.access_token) throw new Error('登录状态已失效。');
    const response = await fetch(`/api/staff/list-operation-audit-logs?page=${encodeURIComponent(page)}`, { headers: { Authorization: `Bearer ${session.access_token}` } });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '日志读取失败。');
    return data;
  }
  async function updateProfile(id, values) {
    requireWritable();
    if (!personnelAdmin()) throw new Error('仅 AI 应用官和负责人可以管理人员权限。');
    if (['localhost', '127.0.0.1'].includes(window.location.hostname)) throw new Error('本地预览不保存人员权限，请使用正式管理端操作。');
    const { data: { session } } = await client.auth.getSession();
    if (!session?.access_token) throw new Error('登录状态已失效，请重新登录。');
    const response = await fetch('/api/staff/update-profile', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ profileId: id, role: values.role, partnerId: values.partner_id || null, newPartner: values.newPartner || null })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.profile?.id) throw new Error(result.error || '账号未更新，请刷新后重试。');
    return result.profile;
  }
  async function editPerson(id, values) {
    requireWritable();
    if (!personnelAdmin()) throw new Error('仅 AI 应用官和负责人可以编辑人员信息。');
    if (['localhost', '127.0.0.1'].includes(window.location.hostname)) throw new Error('本地预览不保存人员信息，请使用正式管理端操作。');
    if (!values || typeof values !== 'object' || typeof values.displayName !== 'string') throw new Error('请填写人员姓名。');
    const { data: { session } } = await client.auth.getSession();
    if (!session?.access_token) throw new Error('登录状态已失效，请重新登录。');
    const response = await fetch('/api/staff/edit-person', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ profileId: id, displayName: values.displayName, brand: values.brand || null })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || '人员信息未保存，请刷新后重试。');
    return result;
  }
  async function setAccountStatus(id, action) {
    requireWritable();
    if (!personnelAdmin()) throw new Error('仅 AI 应用官和负责人可以管理人员权限。');
    if (['localhost', '127.0.0.1'].includes(window.location.hostname)) throw new Error('本地预览不保存账户状态，请使用正式管理端操作。');
    if (!['disable', 'restore'].includes(action)) throw new Error('账户操作无效。');
    const { data: { session } } = await client.auth.getSession();
    if (!session?.access_token) throw new Error('登录状态已失效，请重新登录。');
    const response = await fetch('/api/staff/set-account-status', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ profileId: id, action })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || '账户状态更新失败。');
    return result;
  }
  async function deleteAsset(id) {
    requireWritable();
    if (!staff()) throw new Error('当前账号没有删除云端台账的权限。');
    if (!isUuid(id)) throw new Error('该资产尚未同步到云端，无法删除。');
    const { data, error } = await client.from('assets').delete().eq('id', id).select('id');
    if (error) throw error;
    if (!data?.length) throw new Error('未能删除该资产，请刷新后重试。');
  }
  async function refreshState() {
    if (!profile) throw new Error('登录状态已失效，请重新登录。');
    return loadState();
  }
  async function inviteMember(values) {
    requireWritable();
    if (!personnelAdmin()) throw new Error('仅 AI 应用官和负责人可以管理人员权限。');
    if (['localhost', '127.0.0.1'].includes(window.location.hostname)) {
      throw new Error('本地预览不发送邀请邮件，请使用 dfws.wendywang.club 的管理端操作。');
    }
    const { data: { session } } = await client.auth.getSession();
    if (!session?.access_token) throw new Error('登录状态已失效，请重新登录。');
    const response = await fetch('/api/staff/invite-member', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify(values)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || '新增人员失败');
    return result;
  }
  async function batchInviteMembers(records) {
    requireWritable();
    if (!personnelAdmin()) throw new Error('仅 AI 应用官和负责人可以管理人员权限。');
    if (['localhost', '127.0.0.1'].includes(window.location.hostname)) {
      throw new Error('本地预览不发送邀请邮件，请使用 dfws.wendywang.club 的管理端操作。');
    }
    if (!Array.isArray(records) || !records.length) throw new Error('没有可开通的人员。');
    const { data: { session } } = await client.auth.getSession();
    if (!session?.access_token) throw new Error('登录状态已失效，请重新登录。');
    const response = await fetch('/api/staff/batch-invite-members', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ records })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || '批量开通失败');
    return result;
  }
  async function organizationDirectory() {
    if (!personnelAdmin()) throw new Error('仅 AI 应用官和负责人可以管理人员权限。');
    const { data: { session } } = await client.auth.getSession();
    if (!session?.access_token) throw new Error('登录状态已失效，请重新登录。');
    const response = await fetch('/api/staff/organization-directory', { headers: { Authorization: `Bearer ${session.access_token}` } });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || '组织通讯录加载失败');
    return result;
  }
  async function saveOrganizationDirectory(values) {
    requireWritable();
    if (!personnelAdmin()) throw new Error('仅 AI 应用官和负责人可以管理人员权限。');
    const { data: { session } } = await client.auth.getSession();
    if (!session?.access_token) throw new Error('登录状态已失效，请重新登录。');
    const response = await fetch('/api/staff/organization-directory', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` }, body: JSON.stringify(values)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || '组织通讯录保存失败');
    return result;
  }
  async function inviteOrganizationMembers(personIds) {
    requireWritable();
    if (!personnelAdmin()) throw new Error('仅 AI 应用官和负责人可以管理人员权限。');
    if (['localhost', '127.0.0.1'].includes(window.location.hostname)) throw new Error('本地预览不发送邀请邮件，请使用正式管理端操作。');
    const { data: { session } } = await client.auth.getSession();
    if (!session?.access_token) throw new Error('登录状态已失效，请重新登录。');
    const response = await fetch('/api/staff/invite-organization-members', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` }, body: JSON.stringify({ personIds })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || '批量邀请失败');
    return result;
  }
  async function sendPasswordSetupEmail(profileId) {
    requireWritable();
    if (!personnelAdmin()) throw new Error('仅 AI 应用官和负责人可以管理人员权限。');
    if (['localhost', '127.0.0.1'].includes(window.location.hostname)) {
      throw new Error('本地预览不发送设置密码邮件，请使用 dfws.wendywang.club 的管理端操作。');
    }
    const { data: { session } } = await client.auth.getSession();
    if (!session?.access_token) throw new Error('登录状态已失效，请重新登录。');
    const response = await fetch('/api/staff/send-password-setup-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ profileId })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || '设置密码邮件发送失败');
    return result;
  }
  async function saveReview(owner, values) {
    requireWritable();
    const role = profile?.role;
    if (!['partner', 'manager', 'ai_officer'].includes(role)) throw new Error('当前角色没有点评权限。');
    const { data: partners, error: partnerError } = await client.from('partners').select('id').eq('owner_name', owner).limit(2);
    if (partnerError || partners.length !== 1) throw new Error('未找到唯一的伙伴记录，请联系 AI 应用官处理。');
    const partnerId = partners[0].id;
    if (role === 'partner' && profile.partner_id !== partnerId) throw new Error('伙伴账号只能填写本人自评。');
    const payload = { partner_id: partnerId };
    if (role === 'partner') Object.assign(payload, { self_review: values.self, self_level: values.selfLevel });
    if (role === 'manager') Object.assign(payload, { manager_review: values.manager, manager_level: values.managerLevel });
    if (role === 'ai_officer') Object.assign(payload, { officer_review: values.officer, officer_level: values.officerLevel });
    const { error } = await client.from('reviews').upsert(payload, { onConflict: 'partner_id' });
    if (error) throw error;
  }
  async function submitSelfReview(partner, values) {
    requireWritable();
    if (profile?.role !== 'partner' || profile.partner_id !== partner?.id) throw new Error('伙伴账号只能提交本人自评。');
    const { error: historyError } = await client.from('review_submissions').insert({ partner_id: partner.id, submitted_by: profile.id, self_level: values.selfLevel, self_review: values.self, evidence_path: values.evidence || null });
    if (historyError) throw historyError;
    await saveReview(partner.owner, values);
  }
  async function listReviewSubmissions() {
    const { data, error } = await client.from('review_submissions').select('id, partner_id, self_level, self_review, evidence_path, submitted_at, partners(owner_name, brand, department)').order('submitted_at', { ascending: false });
    if (error) throw error;
    return (data || []).map((item) => ({ id: item.id, partnerId: item.partner_id, selfLevel: item.self_level, selfReview: item.self_review, evidence: item.evidence_path, submittedAt: item.submitted_at, owner: item.partners?.owner_name, brand: item.partners?.brand, department: item.partners?.department }));
  }
  async function listNotifications() {
    if (!profile) throw new Error('请先登录后查看通知。');
    const { data, error } = await client.from('notifications').select('id, skill_resource_id, kind, title, body, is_read, created_at').order('created_at', { ascending: false });
    if (error) throw error;
    return data || [];
  }
  async function markAllNotificationsRead() {
    requireWritable();
    if (!profile) throw new Error('请先登录后处理通知。');
    const { error } = await client.from('notifications').update({ is_read: true })
      .eq('recipient_id', profile.id).eq('is_read', false).neq('kind', 'skill_evaluation');
    if (error) throw error;
  }
  async function markNotificationRead(id) {
    requireWritable();
    if (!profile) throw new Error('请先登录后处理通知。');
    const { error } = await client.from('notifications').update({ is_read: true }).eq('id', id).eq('recipient_id', profile.id).neq('kind', 'skill_evaluation');
    if (error) throw error;
  }
  async function listSkillResources(includeDownloads = false) {
    const { data: resources, error } = await client.from('skill_resources').select('*, partners(owner_name, brand, department)').order('created_at', { ascending: false });
    if (error) throw error;
    const scopedResources = resources || [];
    return { resources: scopedResources, downloads: [] };
  }
  async function listSkillDownloads() {
    if (!['manager', 'brand_admin', 'ai_officer', 'leader'].includes(profile?.role)) throw new Error('当前账号没有查看下载明细的权限。');
    const { data: { session } } = await client.auth.getSession();
    if (!session?.access_token) throw new Error('登录状态已失效，请重新登录。');
    const response = await fetch('/api/staff/list-skill-downloads', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` }, body: '{}'
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || '下载明细加载失败。');
    return result.downloads || [];
  }
  async function uploadSkill(partner, values, file) {
    requireWritable();
    if (!profile) throw new Error('请先登录后提交成果。');
    if (profile.account_status === 'disabled' || !['partner', 'manager', 'brand_admin', 'ai_officer'].includes(profile.role)) throw new Error('当前账号没有提交成果的权限。');
    if ((document.body.classList.contains('self-review-page') || profile.role === 'partner') && (!canSubmitOwnSkill() || partner?.id !== profile.partner_id)) throw new Error('伙伴端只能提交至账号绑定的本人档案，请先检查伙伴绑定。');
    if (!file) throw new Error('请选择要提交的 Skill 文件。');
    if (file.size > 200 * 1024 * 1024) throw new Error('单个文件最大支持 200MB。');
    const showcaseFile = values.showcaseFile;
    if (showcaseFile?.size > 200 * 1024 * 1024) throw new Error('成果展示附件最大支持 200MB。');
    if (!partner?.id) throw new Error('请选择对应的伙伴记录。');
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-100) || 'skill-file';
    const path = `${profile.id}/${createUuid()}-${safeName}`;
    const bucket = client.storage.from('skill-files');
    const { error: uploadError } = await bucket.upload(path, file, { cacheControl: '3600', upsert: false, contentType: file.type || 'application/octet-stream' });
    if (uploadError) throw uploadError;
    let showcasePath = '';
    if (showcaseFile) {
      const showcaseName = showcaseFile.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-100) || 'showcase-file';
      showcasePath = `${profile.id}/showcase-${createUuid()}-${showcaseName}`;
      const { error: showcaseError } = await bucket.upload(showcasePath, showcaseFile, { cacheControl: '3600', upsert: false, contentType: showcaseFile.type || 'application/octet-stream' });
      if (showcaseError) {
        await bucket.remove([path]);
        throw showcaseError;
      }
    }
    const description = [values.description || '', showcasePath ? `成果展示附件路径：${showcasePath}` : '', showcaseFile ? `成果展示附件名称：${showcaseFile.name}` : ''].filter(Boolean).join('\n\n');
    const { data, error } = await client.from('skill_resources').insert({
      partner_id: partner.id,
      uploaded_by: profile.id,
      title: values.title,
      description,
      visibility_scope: values.visibilityScope || 'all_partners',
      file_name: file.name,
      file_path: path,
      mime_type: file.type || null,
      size_bytes: file.size
    }).select().single();
    if (error) {
      await bucket.remove([path, showcasePath].filter(Boolean));
      throw error;
    }
    return data;
  }
  async function listSkillVersions() {
    const { data, error } = await client.from('skill_versions').select('*').order('submitted_at', { ascending: false });
    if (error) {
      if (error.code === '42P01' || error.code === 'PGRST205') return { available: false, versions: [] };
      throw error;
    }
    return { available: true, versions: data || [] };
  }
  async function reviewSkillVersion(id, decision, note) {
    requireWritable();
    if (!staff()) throw new Error('当前账号没有审核权限。');
    const { error } = await client.rpc('review_skill_version', { target_version: id, decision, note });
    if (error) throw error;
  }
  async function previewSkillVersion(version) {
    const { data, error } = await client.storage.from('skill-files').createSignedUrl(version.payload.file_path, 60, { download: version.payload.file_name });
    if (error) throw error;
    const link = document.createElement('a');
    link.href = data.signedUrl;
    link.download = version.payload.file_name;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }
  async function resubmitSkill(resource, values, file) {
    requireWritable();
    const newVersion = resource?.status === 'published';
    if (!ownsSkill(resource) || !['published','rejected'].includes(resource.status)) throw new Error('只能修改归属本人且被退回或已发布的成果。');
    if (newVersion && !String(values.changeNote || '').trim()) throw new Error('请填写本次更新说明。');
    if (file?.size > 200 * 1024 * 1024) throw new Error('单个文件最大支持 200MB。');
    if (values.showcaseFile?.size > 200 * 1024 * 1024) throw new Error('成果展示附件最大支持 200MB。');
    const bucket = client.storage.from('skill-files');
    const uploadedPaths = [];
    let filePath = resource.file_path;
    let fileName = resource.file_name;
    let mimeType = resource.mime_type;
    let sizeBytes = resource.size_bytes;
    try {
      if (file) {
        const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-100) || 'skill-file';
        filePath = `${profile.id}/${createUuid()}-${safeName}`;
        const { error } = await bucket.upload(filePath, file, { cacheControl: '3600', upsert: false, contentType: file.type || 'application/octet-stream' });
        if (error) throw error;
        uploadedPaths.push(filePath);
        fileName = file.name;
        mimeType = file.type || null;
        sizeBytes = file.size;
      }
      if (!filePath) throw new Error('请上传成果文件。');
      let showcasePath = descriptionValue(resource.description, '成果展示附件路径');
      let showcaseName = descriptionValue(resource.description, '成果展示附件名称');
      if (values.showcaseFile) {
        const safeName = values.showcaseFile.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-100) || 'showcase-file';
        showcasePath = `${profile.id}/showcase-${createUuid()}-${safeName}`;
        const { error } = await bucket.upload(showcasePath, values.showcaseFile, { cacheControl: '3600', upsert: false, contentType: values.showcaseFile.type || 'application/octet-stream' });
        if (error) throw error;
        uploadedPaths.push(showcasePath);
        showcaseName = values.showcaseFile.name;
      }
      const description = [values.description || '', showcasePath ? `成果展示附件路径：${showcasePath}` : '', showcaseName ? `成果展示附件名称：${showcaseName}` : ''].filter(Boolean).join('\n\n');
      if (newVersion) {
        const { data, error } = await client.rpc('submit_skill_version', {
          target_resource: resource.id, expected_version: resource.version_number || 1,
          changes: { title: values.title, description, visibility_scope: values.visibilityScope || 'all_partners', file_name: fileName, file_path: filePath, mime_type: mimeType, size_bytes: sizeBytes, tested: values.tested === true },
          update_note: values.changeNote.trim()
        });
        if (error) throw error;
        return data;
      }
      const { data, error } = await client.rpc('resubmit_returned_skill', {
        target_resource: resource.id,
        changes: { title: values.title, description, visibility_scope: values.visibilityScope || 'all_partners', file_name: fileName, file_path: filePath, mime_type: mimeType, size_bytes: sizeBytes, tested: values.tested === true }
      });
      if (error) throw error;
      return data;
    } catch (error) {
      if (uploadedPaths.length) await bucket.remove(uploadedPaths);
      throw error;
    }
  }
  async function downloadSkill(resource) {
    return downloadResourceFile(resource, resource.file_path, resource.file_name || 'skill-file');
  }
  async function recordSkillAccess(resource) {
    if (!profile) throw new Error('请先登录后记录使用。');
    if (localPreview) {
      const access = readLocalList(localAccessKey).filter((item) => !(item.resource_id === resource.id && item.opened_by === profile.id));
      access.push({ resource_id: resource.id, opened_by: profile.id, opened_at: new Date().toISOString() });
      writeLocalList(localAccessKey, access);
      return;
    }
    requireWritable();
    const { error } = await client.rpc('record_skill_resource_access', { resource_id: resource.id });
    if (error) throw error;
  }
  async function listSkillRatingSummaries(resources = []) {
    if (!profile) return [];
    if (localPreview) {
      const ratings = readLocalList(localRatingKey);
      const access = readLocalList(localAccessKey);
      return resources.map((resource) => {
        const rows = ratings.filter((item) => item.resource_id === resource.id);
        const own = rows.find((item) => item.rater_id === profile.id);
        const total = rows.reduce((sum, item) => sum + Number(item.rating || 0), 0);
        const accessed = access.some((item) => item.resource_id === resource.id && item.opened_by === profile.id);
        return { resource_id: resource.id, average_rating: rows.length ? total / rows.length : null, rating_count: rows.length, my_rating: own?.rating || null, can_rate: profile.role === 'partner' && resource.uploaded_by !== profile.id && accessed };
      });
    }
    const { data, error } = await client.rpc('skill_rating_summaries');
    if (error) throw error;
    return data || [];
  }
  async function rateSkill(resource, rating) {
    const value = Number(rating);
    if (!Number.isInteger(value) || value < 1 || value > 5) throw new Error('请选择 1 到 5 星。');
    if (!profile || profile.role !== 'partner') throw new Error('仅伙伴账号可以提交使用评分。');
    if (resource.uploaded_by === profile.id) throw new Error('不能评价自己提交的成果。');
    if (localPreview) {
      const access = readLocalList(localAccessKey);
      if (!access.some((item) => item.resource_id === resource.id && item.opened_by === profile.id)) throw new Error('请先打开操作步骤或下载文件后再评分。');
      const ratings = readLocalList(localRatingKey).filter((item) => !(item.resource_id === resource.id && item.rater_id === profile.id));
      ratings.push({ resource_id: resource.id, rater_id: profile.id, rating: value, updated_at: new Date().toISOString() });
      writeLocalList(localRatingKey, ratings);
      return;
    }
    requireWritable();
    const { error } = await client.rpc('upsert_skill_rating', { resource_id: resource.id, rating: value });
    if (error) throw error;
  }
  async function listSkillEvaluationCampaigns(resources = []) {
    if (!profile) return [];
    if (localPreview) {
      const campaigns = readLocalList(localEvaluationCampaignKey);
      const responses = readLocalList(localEvaluationResponseKey);
      return campaigns.filter((campaign) => {
        const resource = resources.find((item) => item.id === campaign.resource_id);
        return staff() || campaign.target_profile_ids.includes(profile.id) || resource?.uploaded_by === profile.id;
      }).map((campaign) => {
        const response = responses.find((item) => item.campaign_id === campaign.id && item.respondent_id === profile.id);
        const allResponses = responses.filter((item) => item.campaign_id === campaign.id);
        const resource = resources.find((item) => item.id === campaign.resource_id);
        return { ...campaign, resource_title: resource?.title || campaign.resource_title, target_count: campaign.target_profile_ids.length, response_count: allResponses.length, efficiency_count: allResponses.filter((item) => item.efficiency_improved).length, quality_count: allResponses.filter((item) => item.quality_improved).length, no_effect_count: allResponses.filter((item) => item.no_obvious_effect).length, response: response || null };
      });
    }
    const { data, error } = await client.rpc('skill_evaluation_campaign_summaries');
    if (error) throw error;
    return (data || []).map((item) => ({ ...item, response: item.my_efficiency_improved || item.my_quality_improved || item.my_no_obvious_effect ? { efficiency_improved: item.my_efficiency_improved, quality_improved: item.my_quality_improved, no_obvious_effect: item.my_no_obvious_effect } : null }));
  }
  async function createSkillEvaluationCampaign(resource, closesAt) {
    if (!staff()) throw new Error('仅 AI 应用官、负责人和品牌管理员可以发起效果评价。');
    if (!resource?.id || resource.status !== 'published') throw new Error('请选择已发布成果。');
    if (!closesAt) throw new Error('请选择评价截止日期。');
    if (localPreview) {
      const targets = [...new Set(readLocalList(localAccessKey).filter((item) => item.resource_id === resource.id && item.opened_by !== resource.uploaded_by).map((item) => item.opened_by))];
      if (!targets.length) throw new Error('该成果暂无已打开操作步骤的伙伴，暂时不能发起评价。');
      const campaigns = readLocalList(localEvaluationCampaignKey);
      const active = campaigns.find((item) => item.resource_id === resource.id && new Date(item.closes_at).getTime() >= Date.now());
      if (active) {
        active.target_profile_ids = [...new Set([...active.target_profile_ids, ...targets])];
        const answered = new Set(readLocalList(localEvaluationResponseKey).filter((item) => item.campaign_id === active.id).map((item) => item.respondent_id));
        const pendingCount = active.target_profile_ids.filter((id) => !answered.has(id)).length;
        if (!pendingCount) throw new Error('本轮评价的伙伴均已完成，无需再次提醒。');
        active.reminder_version = Number(active.reminder_version || 0) + 1;
        active.reminded_at = new Date().toISOString();
        writeLocalList(localEvaluationCampaignKey, campaigns);
        return { action: 'reminded', targetCount: pendingCount };
      }
      campaigns.unshift({ id: createUuid(), resource_id: resource.id, resource_title: resource.title, created_by: profile.id, closes_at: `${closesAt}T23:59:59+08:00`, created_at: new Date().toISOString(), target_profile_ids: targets, reminder_version: 0 });
      writeLocalList(localEvaluationCampaignKey, campaigns);
      return { action: 'created', targetCount: targets.length };
    }
    requireWritable();
    const { data, error } = await client.rpc('create_skill_evaluation_campaign', { resource_id: resource.id, closes_at: `${closesAt}T23:59:59+08:00` });
    if (error) throw error;
    return data;
  }
  async function submitSkillEvaluation(campaignId, values) {
    const payload = { efficiency: Boolean(values.efficiency), quality: Boolean(values.quality), noEffect: Boolean(values.noEffect) };
    if (!payload.efficiency && !payload.quality && !payload.noEffect) throw new Error('请至少选择一项使用效果。');
    if (payload.noEffect && (payload.efficiency || payload.quality)) throw new Error('“暂无明显效果”不能与提效或提质同时选择。');
    if (!profile || profile.role !== 'partner') throw new Error('仅伙伴账号可以提交效果评价。');
    if (localPreview) {
      const campaigns = readLocalList(localEvaluationCampaignKey);
      const campaign = campaigns.find((item) => item.id === campaignId && item.target_profile_ids.includes(profile.id));
      if (!campaign) throw new Error('未找到可填写的评价任务。');
      if (new Date(campaign.closes_at).getTime() < Date.now()) throw new Error('本次评价已截止。');
      const responses = readLocalList(localEvaluationResponseKey).filter((item) => !(item.campaign_id === campaignId && item.respondent_id === profile.id));
      responses.push({ campaign_id: campaignId, respondent_id: profile.id, efficiency_improved: payload.efficiency, quality_improved: payload.quality, no_obvious_effect: payload.noEffect, updated_at: new Date().toISOString() });
      writeLocalList(localEvaluationResponseKey, responses);
      return;
    }
    requireWritable();
    const { error } = await client.rpc('upsert_skill_evaluation_response', { campaign_id: campaignId, efficiency_improved: payload.efficiency, quality_improved: payload.quality, no_obvious_effect: payload.noEffect });
    if (error) throw error;
  }
  function descriptionValue(description, label) {
    return String(description || '').match(new RegExp(`(?:^|\\n\\n)${label}：([\\s\\S]*?)(?=\\n\\n[^：]+：|$)`))?.[1]?.trim() || '';
  }
  async function downloadShowcaseFile(resource) {
    const path = descriptionValue(resource.description, '成果展示附件路径');
    const name = descriptionValue(resource.description, '成果展示附件名称') || 'showcase-file';
    if (!path) throw new Error('该成果没有可下载的展示附件。');
    return downloadResourceFile(resource, path, name);
  }
  async function downloadResourceFile(resource, path, name) {
    requireWritable();
    const { data, error } = await client.storage.from('skill-files').createSignedUrl(path, 60, { download: name });
    if (error) throw error;
    const { error: logError } = await client.rpc('record_skill_download', { resource_id: resource.id });
    if (logError) throw logError;
    const link = document.createElement('a');
    link.href = data.signedUrl;
    link.download = name;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
  }
  async function sendReviewEmailIfNeeded(id, previousStatus, statusValue) {
    const sendsReviewEmail = previousStatus !== statusValue && ['published', 'rejected'].includes(statusValue);
    if (!sendsReviewEmail) return { email: 'not_needed' };
    try {
      const { data: { session } } = await client.auth.getSession();
      const response = await fetch('/api/staff/send-skill-review-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` },
        body: JSON.stringify({ resourceId: id, status: statusValue })
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) return { email: 'failed', message: body.error || '审核邮件发送失败' };
      return { email: body.delivered ? 'sent' : 'not_needed', message: body.message };
    } catch (mailError) {
      return { email: 'failed', message: mailError.message || '审核邮件发送失败' };
    }
  }
  async function reviewSkill(id, values) {
    requireWritable();
    if (!staff()) throw new Error('当前账号没有审核成果的权限。');
    const { data: before, error: beforeError } = await client.from('skill_resources').select('status').eq('id', id).single();
    if (beforeError) throw beforeError;
    const { error } = await client.from('skill_resources').update({ status: values.status, review_note: values.reviewNote || null, updated_at: new Date().toISOString() }).eq('id', id);
    if (error) throw error;
    return sendReviewEmailIfNeeded(id, before.status, values.status);
  }
  async function deleteSkillResource(id) {
    requireWritable();
    if (!staff()) throw new Error('当前账号没有删除成果的权限。');
    const { data: { session } } = await client.auth.getSession();
    const response = await fetch('/api/staff/delete-skill-resource', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` },
      body: JSON.stringify({ resourceId: id })
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || '成果删除失败');
    return body;
  }
  async function editSkill(id, values) {
    requireWritable();
    if (!staff()) throw new Error('当前账号没有编辑成果的权限。');
    const { data: before, error: beforeError } = await client.from('skill_resources').select('status').eq('id', id).single();
    if (beforeError) throw beforeError;
    const { error } = await client.from('skill_resources').update({ title: values.title, description: values.description, status: values.status, review_note: values.reviewNote || null, updated_at: new Date().toISOString() }).eq('id', id);
    if (error) throw error;
    return sendReviewEmailIfNeeded(id, before.status, values.status);
  }
  window.DfwsSkillOwnership = { owns: ownsSkill };
  window.DfwsVersions = { list: listSkillVersions, review: reviewSkillVersion, preview: previewSkillVersion };
  // 仅云端完全为空时允许执行一次初始迁移；后续会话一律以云端数据初始化。
  const canBootstrap = () => !localPreview && !readOnly && Boolean(profile) && staff() && !remoteHasData;
  window.DfwsCloud = { managementAccess, canSubmitOwnSkill, ownsSubmission, init, refreshState, writeState, queueSync, staff, personnelAdmin, brandAdmin, managementBrand, canBootstrap, listProfiles, listSkillPartners, listOperationAuditLogs, updateProfile, editPerson, setAccountStatus, deleteAsset, inviteMember, batchInviteMembers, organizationDirectory, saveOrganizationDirectory, inviteOrganizationMembers, sendPasswordSetupEmail, saveReview, submitSelfReview, listReviewSubmissions, listNotifications, markNotificationRead, markAllNotificationsRead, listSkillResources, listSkillDownloads, uploadSkill, resubmitSkill, downloadSkill, downloadShowcaseFile, recordSkillAccess, listSkillRatingSummaries, rateSkill, listSkillEvaluationCampaigns, createSkillEvaluationCampaign, submitSkillEvaluation, reviewSkill, deleteSkillResource, editSkill, get role() { return profile?.role; }, get profile() { return profile; }, readOnly, localPreview };
})();
