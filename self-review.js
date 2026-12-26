(() => {
  const cached = JSON.parse(localStorage.getItem('dfws-v1') || '{}');
  let partners = cached.partners?.length ? cached.partners : [];
  const $ = (selector) => document.querySelector(selector);
  let resourceSubmitInFlight = false;
  let activePartner = null;
  let resourceData = { resources: [], downloads: [], ratings: [] };
  let evaluationCampaigns = [];
  let libraryFilters = { query: '', brand: '', department: '', type: '', sort: 'recent' };
  let submissionDraftTimer = null;
  let resubmittingResource = null;
  let restoredResubmissionId = null;
  let versionState = { available: false, versions: [] };
  function syncVersionForm() {
    const active = resubmittingResource?.status === 'published';
    $('#skill-version-fields').hidden = !active;
    $('#skill-change-note').required = active;
    $('#self-review-form [type="submit"]').textContent = active ? '提交新版本审核' : resubmittingResource ? '保存修改并重新提交' : '提交成果审核';
    const blocked = active && (!versionState.available || versionState.versions.some(v => v.resource_id === resubmittingResource.id && v.status === 'pending'));
    $('#self-review-form [type="submit"]').disabled = Boolean(blocked);
    if (blocked) $('#form-message').textContent = '该成果已有版本待审核，或版本服务尚未启用。已保留草稿，请审核后再修改，或取消本次更新。';
  }

  function esc(value = '') { return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[char])); }
  function formatSize(bytes) { return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))}KB` : `${(bytes / 1024 / 1024).toFixed(1)}MB`; }
  function currentPartner() { return activePartner; }
  function setStatus(text) { $('#save-status').textContent = text; }
  function submissionDraftKey() {
    const userId = window.DfwsCloud?.profile?.id;
    return userId ? `dfws-skill-submission-draft:${userId}` : null;
  }
  function currentSubmissionDraft() {
    return {
      title: $('#skill-title').value,
      type: $('#skill-type').value,
      visibility: $('#skill-visibility').value,
      scenario: $('#skill-scenario').value,
      showcaseLinks: $('#skill-showcase-links').value,
      showcaseNote: $('#skill-showcase-note').value,
      effectTypes: [...document.querySelectorAll('input[name="skill-effect-type"]:checked')].map((input) => input.value),
      effectOther: $('#skill-effect-other').value,
      effectChange: $('#skill-effect-change').value,
      effectEvidence: $('#skill-effect-evidence').value,
      effectRating: $('#skill-effect-rating').value,
      effectNext: $('#skill-effect-next').value,
      steps: $('#skill-steps').value,
      input: $('#skill-input').value,
      output: $('#skill-output').value,
      evidence: $('#evidence-url').value,
      guideInEvidence: $('#skill-guide-in-evidence').checked,
      resubmissionId: resubmittingResource?.id || restoredResubmissionId,
      changeNote: $('#skill-change-note').value,
      updatedAt: new Date().toISOString()
    };
  }
  function saveSubmissionDraft() {
    const key = submissionDraftKey();
    if (!key) return;
    const draft = currentSubmissionDraft();
    const hasContent = Boolean(
      draft.title || draft.type !== 'Skill' || draft.visibility !== 'all_partners' || draft.scenario || draft.showcaseLinks || draft.showcaseNote
      || draft.effectTypes.length || draft.effectOther || draft.effectChange || draft.effectEvidence || draft.effectRating || draft.effectNext
      || draft.steps || draft.input || draft.output || draft.evidence || draft.guideInEvidence
    );
    if (!hasContent) { localStorage.removeItem(key); $('#submission-draft-status').textContent = ''; return; }
    localStorage.setItem(key, JSON.stringify(draft));
    $('#submission-draft-status').textContent = '草稿已保存到本机';
  }
  function scheduleSubmissionDraftSave() {
    clearTimeout(submissionDraftTimer);
    submissionDraftTimer = setTimeout(saveSubmissionDraft, 300);
  }
  function clearSubmissionDraft() {
    const key = submissionDraftKey();
    if (key) localStorage.removeItem(key);
    $('#submission-draft-status').textContent = '';
  }
  function restoreSubmissionDraft() {
    const key = submissionDraftKey();
    if (!key) return;
    let draft;
    try { draft = JSON.parse(localStorage.getItem(key) || 'null'); } catch { localStorage.removeItem(key); return; }
    if (!draft || typeof draft !== 'object') return;
    $('#skill-title').value = draft.title || '';
    if ([...$('#skill-type').options].some((option) => option.value === draft.type)) $('#skill-type').value = draft.type;
    if ([...$('#skill-visibility').options].some((option) => option.value === draft.visibility)) $('#skill-visibility').value = draft.visibility;
    $('#skill-scenario').value = draft.scenario || '';
    $('#skill-showcase-links').value = draft.showcaseLinks || '';
    $('#skill-showcase-note').value = draft.showcaseNote || '';
    document.querySelectorAll('input[name="skill-effect-type"]').forEach((input) => { input.checked = Array.isArray(draft.effectTypes) && draft.effectTypes.includes(input.value); });
    $('#skill-effect-other').value = draft.effectOther || '';
    $('#skill-effect-change').value = draft.effectChange || '';
    $('#skill-effect-evidence').value = draft.effectEvidence || '';
    $('#skill-effect-rating').value = draft.effectRating || '';
    $('#skill-effect-next').value = draft.effectNext || '';
    $('#skill-steps').value = draft.steps || '';
    $('#skill-input').value = draft.input || '';
    $('#skill-output').value = draft.output || '';
    $('#evidence-url').value = draft.evidence || '';
    $('#skill-guide-in-evidence').checked = Boolean(draft.guideInEvidence);
    restoredResubmissionId = typeof draft.resubmissionId === 'string' ? draft.resubmissionId : null;
    $('#skill-change-note').value = draft.changeNote || '';
    syncOtherEffectField();
    $('#skill-file-status').textContent = '草稿已恢复。请重新选择 Skill 文件包后再提交。';
    $('#skill-showcase-file-status').textContent = '草稿已恢复；如有展示附件，请重新选择文件';
    $('#submission-draft-status').textContent = '已恢复本机草稿；附件需重新选择';
  }
  function normalizeEvidence(value) {
    const raw = String(value || '').trim();
    // 从聊天分享文案中只保留第一个 http(s) 链接，避免“【WorkBuddy】hi”等前缀进入核验台账。
    const matched = raw.match(/https?:\/\/[^\s<>"'）】]+/i);
    return matched ? matched[0].replace(/[，。；、]+$/u, '') : raw;
  }
  function showcaseLinksView(value) {
    const links = String(value || '').split(/\n+/).map((line) => line.trim()).filter(Boolean).map((line) => {
      const url = line.match(/https?:\/\/[^\s<>"'）】]+/i)?.[0];
      if (!url) return '';
      const label = line.replace(url, '').replace(/[|｜：:－—-]+\s*$/, '').trim() || url;
      return `<a class="action-link" href="${esc(url)}" target="_blank" rel="noopener">${esc(label)}</a>`;
    }).filter(Boolean);
    return links.length ? `<div class="showcase-links">${links.join('')}</div>` : '<span>未填写</span>';
  }
  function reviewStatusLabel(status) {
    return ({ pending: '待审核', published: '已发布', rejected: '退回修改', archived: '已下架' })[status] || '待审核';
  }
  function visibilityLabel(scope, brand) {
    return scope === 'brand_only' ? `仅限${brand || '本品牌'}伙伴可见` : '全体伙伴可见';
  }
  function resourceType(resource) {
    return parseResourceDescription(resource.description).type || '未分类';
  }
  function resourceTime(resource) {
    const value = new Date(resource.created_at || 0).getTime();
    return Number.isFinite(value) ? value : 0;
  }
  function renderLibraryControls(allResources, filteredResources) {
    const brands = [...new Set(allResources.map((resource) => resource.partners?.brand).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
    const departments = [...new Set(allResources.filter((resource) => !libraryFilters.brand || resource.partners?.brand === libraryFilters.brand).map((resource) => resource.partners?.department).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
    if (libraryFilters.department && !departments.includes(libraryFilters.department)) libraryFilters.department = '';
    const types = [...new Set(allResources.map(resourceType).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
    const controls = $('#resource-library-controls');
    controls.innerHTML = `<input id="resource-search" type="search" value="${esc(libraryFilters.query)}" placeholder="搜索成果、场景、伙伴或文件名，按回车搜索" /><label>品牌<select id="resource-brand-filter"><option value="">全部品牌</option>${brands.map((brand) => `<option value="${esc(brand)}" ${libraryFilters.brand === brand ? 'selected' : ''}>${esc(brand)}</option>`).join('')}</select></label><label>部门<select id="resource-department-filter" ${departments.length ? '' : 'disabled'}><option value="">全部部门</option>${departments.map((department) => `<option value="${esc(department)}" ${libraryFilters.department === department ? 'selected' : ''}>${esc(department)}</option>`).join('')}</select></label><label>类别<select id="resource-type-filter"><option value="">全部类别</option>${types.map((type) => `<option value="${esc(type)}" ${libraryFilters.type === type ? 'selected' : ''}>${esc(type)}</option>`).join('')}</select></label><label>排序<select id="resource-sort"><option value="recent" ${libraryFilters.sort === 'recent' ? 'selected' : ''}>最近发布</option><option value="downloads" ${libraryFilters.sort === 'downloads' ? 'selected' : ''}>下载最多</option></select></label><span class="sub">当前显示 ${filteredResources.length} / ${allResources.length} 项</span>`;
    const applySearch = (event) => { libraryFilters.query = event.target.value; renderResources(resourceData); };
    $('#resource-search').addEventListener('change', applySearch);
    $('#resource-search').addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); applySearch(event); } });
    $('#resource-brand-filter').addEventListener('change', (event) => { libraryFilters.brand = event.target.value; libraryFilters.department = ''; renderResources(resourceData); });
    $('#resource-department-filter').addEventListener('change', (event) => { libraryFilters.department = event.target.value; renderResources(resourceData); });
    $('#resource-type-filter').addEventListener('change', (event) => { libraryFilters.type = event.target.value; renderResources(resourceData); });
    $('#resource-sort').addEventListener('change', (event) => { libraryFilters.sort = event.target.value; renderResources(resourceData); });
  }
  function renderLibraryRanking(resources) {
    const ranked = [...resources].sort((left, right) => Number(right.download_count || 0) - Number(left.download_count || 0) || resourceTime(right) - resourceTime(left)).slice(0, 5);
    $('#resource-library-ranking').innerHTML = ranked.length ? `<div class="library-ranking-head"><strong>下载热度</strong><span>下载代表获取文件，不等同于实际使用</span></div><ol>${ranked.map((resource, index) => `<li><span class="ranking-number">${index + 1}</span><span class="ranking-title">${esc(resource.title || '未命名成果')}<small>${esc(resource.partners?.owner_name || '未关联伙伴')} · ${esc(resourceType(resource))}</small></span><strong>${Number(resource.download_count || 0)} 次</strong></li>`).join('')}</ol>` : '';
  }
  function ratingLabel(value) {
    return ['', '不适用或无法复用', '需要大量调整', '基本可用', '好用，有明显帮助', '强烈推荐，可直接复用'][value] || '';
  }
  function ratingView(resource, summary) {
    const count = Number(summary?.rating_count || 0);
    const average = Number(summary?.average_rating || 0);
    const myRating = Number(summary?.my_rating || 0);
    const canRate = Boolean(summary?.can_rate);
    const score = count < 3 ? `已有 ${count} 人评分` : `${average.toFixed(1)} 分 · ${count} 人评分`;
    const hint = canRate ? '点击星星提交或更新你的使用评分' : resource.uploaded_by === window.DfwsCloud.profile?.id ? '这是你提交的成果，不能自行评分' : '打开操作步骤或下载文件后即可评分';
    return `<div class="resource-rating"><div><strong>伙伴评分</strong><span>${score}</span></div><div class="star-rating" aria-label="${esc(hint)}">${[1, 2, 3, 4, 5].map((value) => `<button type="button" class="star-button ${value <= myRating ? 'selected' : ''}" data-rate-skill="${resource.id}" data-rating="${value}" title="${ratingLabel(value)}" aria-label="${ratingLabel(value)}" ${canRate ? '' : 'disabled'}>★</button>`).join('')}</div><small>${esc(hint)}</small></div>`;
  }
  function showPartnerView(view) {
    document.querySelectorAll('[data-partner-panel]').forEach((panel) => panel.classList.toggle('active', panel.dataset.partnerPanel === view));
    document.querySelectorAll('[data-partner-view]').forEach((tab) => tab.classList.toggle('active', tab.dataset.partnerView === view));
  }
  function syncSubmissionSteps() {
    const blocks = [...document.querySelectorAll('.form-accordion')];
    const openIndex = blocks.findIndex((block) => block.open);
    document.querySelectorAll('.submission-steps span').forEach((step, index) => step.classList.toggle('active', index === (openIndex < 0 ? 0 : openIndex)));
  }
  function clearSubmissionValidation() {
    document.querySelectorAll('#self-review-form [aria-invalid="true"]').forEach((field) => field.removeAttribute('aria-invalid'));
    document.querySelectorAll('#self-review-form .form-validation-invalid').forEach((field) => field.classList.remove('form-validation-invalid'));
    const summary = $('#submission-validation');
    summary.hidden = true;
    summary.innerHTML = '';
  }
  function showSubmissionIssues(issues) {
    clearSubmissionValidation();
    const summary = $('#submission-validation');
    issues.forEach(({ field, group }) => {
      const target = group || field;
      target?.classList.add('form-validation-invalid');
      if (field) field.setAttribute('aria-invalid', 'true');
      const block = target?.closest('.form-accordion');
      if (block) block.open = true;
    });
    syncSubmissionSteps();
    summary.innerHTML = `<strong>还有 ${issues.length} 项需要完善</strong><ul>${issues.map((issue) => `<li>${esc(issue.message)}</li>`).join('')}</ul>`;
    summary.hidden = false;
    $('#form-message').textContent = '请根据上方提示补充信息后再提交。';
    setStatus('请补充提交信息');
    const first = issues[0]?.field || issues[0]?.group;
    requestAnimationFrame(() => {
      first?.focus?.({ preventScroll: true });
      summary.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }
  function renderSubmissions(data, campaigns = evaluationCampaigns) {
    const profile = window.DfwsCloud.profile;
    const ownResources = data.resources.filter((resource) => window.DfwsCloud.ownsSubmission(resource));
    const returned = ownResources.filter(returnedProposal);
    $('#submission-count').textContent = `${ownResources.length} 项提交`;
    $('#submission-returned-count').textContent = returned.length;
    $('#submission-returned-count').classList.toggle('is-hidden', returned.length === 0);
    const evaluationsByResource = new Map(campaigns.map((item) => [item.resource_id, item]));
    $('#submission-list').innerHTML = ownResources.length ? ownResources.map((resource) => {
      const returnedNote = resource.status === 'rejected' ? `<p class="submission-note"><strong>审核说明：</strong>${esc(resource.review_note || '请根据实际使用情况补充材料后重新提交。')}</p>` : '';
      const publishedNote = resource.status === 'published' ? `<p>审核已通过，当前已被下载 ${resource.download_count} 次。</p>` : '';
      const evaluation = evaluationsByResource.get(resource.id);
      const evaluationSummary = evaluation ? `<div class="submission-evaluation"><strong>伙伴应用效果评价</strong><span>已评价 ${evaluation.response_count} / ${evaluation.target_count} 人 · 提效 ${evaluation.efficiency_count} 人 · 提质 ${evaluation.quality_count} 人 · 暂无明显效果 ${evaluation.no_effect_count} 人</span></div>` : '';
      return `<article class="submission-card"><div><h3>${esc(resource.title)}</h3>${window.DfwsFileVersion.render(resource, versionState.versions, true)}<p>${esc(resource.file_name)} · 提交于 ${new Date(resource.created_at).toLocaleString('zh-CN', { hour12: false })}</p>${returnedNote}${publishedNote}${evaluationSummary}</div><div class="submission-side"><span class="submission-status ${esc(resource.status)}">${reviewStatusLabel(resource.status)}</span>${resource.status === 'rejected' && window.DfwsSkillOwnership.owns(resource) ? `<button class="button secondary" data-resubmit="${resource.id}">重新提交</button>` : ''}</div></article>`;
    }).join('') : '<p class="empty">暂无归属你的成果。本人提交或管理员代提交后，审核进度会显示在这里。</p>';
    for (const [index, card] of [...$('#submission-list').querySelectorAll('.submission-card')].entries()) {
      const resource = ownResources[index];
      card.dataset.ownId = resource.id;
      const versions = versionState.versions.filter(v => v.resource_id === resource.id);
      if (resource.status === 'published' && versionState.available && window.DfwsSkillOwnership.owns(resource)) {
        const pending = versions.some(v => v.status === 'pending');
        card.querySelector('.submission-side').insertAdjacentHTML('beforeend', `<button type="button" class="button secondary" data-resubmit="${resource.id}" ${pending ? 'disabled' : ''}>${pending ? '新版本待审核' : '提交新版本'}</button>`);
      }
      if (window.DfwsCloud.managementAccess() && ['published', 'rejected'].includes(resource.status)) card.querySelector('.submission-side').insertAdjacentHTML('beforeend', '<a class="back-link" href="index.html?from=partner">返回管理端编辑</a>');
      if (versions.length) card.querySelector('div').insertAdjacentHTML('beforeend', `<details><summary>版本记录（${versions.length}）</summary>${versions.map(v => `<p>v${Number(v.version_number)} · ${reviewStatusLabel(v.status)} · ${new Date(v.submitted_at).toLocaleDateString('zh-CN')}<br>${esc(v.change_note)}${v.review_note ? `<br>审核意见：${esc(v.review_note)}` : ''}</p>`).join('')}</details>`);
    }
  }
  function ensureEvaluationDialog() {
    if ($('#skill-evaluation-dialog')) return;
    document.body.insertAdjacentHTML('beforeend', `<dialog id="skill-evaluation-dialog" class="dialog"><form id="skill-evaluation-form"><header><h2>应用效果评价</h2></header><p class="sub" id="skill-evaluation-resource"></p><fieldset class="evaluation-options"><legend>本次使用后，你感受到哪些变化？</legend><label class="check-field"><input name="evaluation-effect" value="efficiency" type="checkbox" />提效：减少耗时、重复操作或等待时间</label><label class="check-field"><input name="evaluation-effect" value="quality" type="checkbox" />提质：减少返工或错误，提升完整性、一致性或结果质量</label><label class="check-field"><input id="evaluation-no-effect" name="evaluation-effect" value="none" type="checkbox" />暂无明显效果</label></fieldset><p class="sub" id="skill-evaluation-message"></p><footer><button type="submit" class="button primary">提交评价</button></footer></form></dialog>`);
    const dialog = $('#skill-evaluation-dialog');
    dialog.addEventListener('cancel', (event) => event.preventDefault());
    const noEffect = $('#evaluation-no-effect');
    const positives = [...document.querySelectorAll('input[name="evaluation-effect"]')].filter((input) => input !== noEffect);
    noEffect.addEventListener('change', () => { if (noEffect.checked) positives.forEach((input) => { input.checked = false; }); });
    positives.forEach((input) => input.addEventListener('change', () => { if (input.checked) noEffect.checked = false; }));
    $('#skill-evaluation-form').onsubmit = async (event) => {
      event.preventDefault();
      const campaign = evaluationCampaigns.find((item) => item.id === dialog.dataset.campaignId);
      if (!campaign) return;
      const submit = dialog.querySelector('[type="submit"]');
      try {
        submit.disabled = true;
        await window.DfwsCloud.submitSkillEvaluation(campaign.id, { efficiency: document.querySelector('input[value="efficiency"]').checked, quality: document.querySelector('input[value="quality"]').checked, noEffect: noEffect.checked });
        dialog.close();
        await loadNotifications();
      } catch (error) { $('#skill-evaluation-message').textContent = error.message || '评价未提交，请稍后重试。'; }
      finally { submit.disabled = false; }
    };
  }
  function openEvaluation(campaign) {
    if (!campaign || window.DfwsCloud.profile?.role !== 'partner') return;
    ensureEvaluationDialog();
    const dialog = $('#skill-evaluation-dialog');
    dialog.dataset.campaignId = campaign.id;
    $('#skill-evaluation-resource').textContent = `成果：${campaign.resource_title || '未命名成果'} · 截止 ${new Date(campaign.closes_at).toLocaleDateString('zh-CN')}`;
    document.querySelector('input[value="efficiency"]').checked = Boolean(campaign.response?.efficiency_improved);
    document.querySelector('input[value="quality"]').checked = Boolean(campaign.response?.quality_improved);
    $('#evaluation-no-effect').checked = Boolean(campaign.response?.no_obvious_effect);
    $('#skill-evaluation-message').textContent = campaign.response ? '已填写过评价，可在截止前更新。' : '';
    dialog.showModal();
  }
  let inboxFilter = 'all';
  let messages = [];
  let reading = false;
  function returnedProposal(resource) {
    if (!window.DfwsSkillOwnership.owns(resource)) return null;
    if (resource.status === 'rejected') return resource;
    const latest = versionState.versions.find(v => v.resource_id === resource.id);
    return resource.status === 'published' && latest?.status === 'rejected'
      && latest.version_number === Number(resource.version_number || 1) + 1 ? latest : null;
  }
  function needsEvaluation(item) {
    // Authors can see campaign summaries too. Only participants receive tasks.
    const resource = resourceData.resources.find(r => r.id === item.resource_id);
    return !item.response && new Date(item.closes_at).getTime() >= Date.now()
      && resource?.uploaded_by !== window.DfwsCloud.profile?.id;
  }
  function renderNotifications() {
    const campaigns = window.DfwsCloud.role === 'partner' ? evaluationCampaigns : [];
    const notifications = messages;
    const pending = campaigns.filter(needsEvaluation);
    const visibleNotifications = notifications.filter((item) => item.kind !== 'skill_evaluation');
    const unread = visibleNotifications.filter((item) => !item.is_read).length;
    const returned = resourceData.resources.filter(returnedProposal);
    const tasks = returned.length + pending.length;
    const count = tasks + visibleNotifications.filter(n => !n.is_read && !(n.kind === 'skill_rejected' && returned.some(r => r.id === n.skill_resource_id))).length;
    $('#notification-count').textContent = unread + ' 条未读，' + tasks + ' 项待处理';
    $('#notification-unread-count').textContent = count;
    $('#notification-unread-count').classList.toggle('is-hidden', count === 0);
    $('#mark-all-notifications-read').disabled = reading || !unread;
    const corrections = returned.map(r => {
      const item = returnedProposal(r);
      return `<article class="notification-item"><div><h3>${esc(r.title)}${item !== r ? ' V' + Number(item.version_number) : ''} 需修改</h3><p>${esc(item.review_note || '请修改后重新提交')}</p></div><button class="button secondary" data-fix="${esc(r.id)}">去修改</button></article>`;
    }).join('');
    const evaluationItems = pending.map((item) => `<article class="notification-item evaluation-notification unread"><div><h3>请评价近期使用成果</h3><p>${esc(item.resource_title || '未命名成果')} · 请在 ${new Date(item.closes_at).toLocaleDateString('zh-CN')} 前勾选本次使用是否提效、提质或暂无明显效果。</p></div><div class="notification-side"><button class="button secondary" data-open-evaluation="${item.id}">去评价</button></div></article>`).join('');
    const history = visibleNotifications.filter(n => inboxFilter !== 'unread' || !n.is_read).map(n => {
      const own = resourceData.resources.find(r => r.id === n.skill_resource_id && window.DfwsCloud.ownsSubmission(r));
      return `<article class="notification-item ${n.is_read ? '' : 'unread'}"><div><h3>${esc(n.title)}</h3><p>${esc(n.body)}</p></div>
        <div class="notification-side"><time>${new Date(n.created_at).toLocaleString('zh-CN',{hour12:false})}</time>
        ${own ? `<button class="action-link" data-view-own="${esc(own.id)}">查看提交</button>` : ''}
        ${n.is_read ? '' : `<button class="action-link" data-notification-read="${esc(n.id)}">标为已读</button>`}</div></article>`;
    }).join('');
    const todo = inboxFilter !== 'unread' && tasks ? '<h3 class="inbox-heading">待处理</h3>' + evaluationItems + corrections : '';
    $('#notification-list').innerHTML = (todo + (inboxFilter !== 'tasks' && history ? '<h3 class="inbox-heading">审核消息</h3>' + history : ''))
      || '<p class="empty">' + ({all:'暂无通知',unread:'暂无未读消息',tasks:'暂无待处理事项'})[inboxFilter] + '</p>';
  }
  function openNewEvaluationPrompt(campaigns) {
    const pending = campaigns.filter(needsEvaluation);
    if (!pending.length || window.DfwsCloud.profile?.role !== 'partner') return;
    // Evaluation is mandatory once assigned. A partner returning to the page
    // must see the unfinished task again, but an already-open dialog is not
    // reopened by the notification polling timer.
    if ($('#skill-evaluation-dialog')?.open) return;
    openEvaluation(pending[0]);
  }
  let requestId = 0;
  async function loadNotifications() {
    const request = ++requestId;
    try {
      const [notifications, campaigns] = await Promise.all([window.DfwsCloud.listNotifications(), window.DfwsCloud.listSkillEvaluationCampaigns(resourceData.resources).catch(() => evaluationCampaigns)]);
      if (request !== requestId) return;
      if (messages.length && notifications[0]?.id !== messages[0]?.id) {
        await loadResources();
        if (request !== requestId) return;
      }
      messages = notifications;
      evaluationCampaigns = campaigns;
      renderNotifications();
      renderSubmissions(resourceData, campaigns);
      openNewEvaluationPrompt(campaigns);
    }
    catch (error) {
      if (request !== requestId) return;
      $('#notification-count').textContent = '通知加载失败';
      $('#notification-list').innerHTML = `<p class="empty">${esc(error.message || '通知加载失败')}</p>`;
    }
  }
  function renderResources(data) {
    const visibleResources = data.resources.filter((resource) => resource.status === 'published' && (resource.visibility_scope !== 'brand_only' || resource.partners?.brand === currentPartner()?.brand));
    const ratingsByResource = new Map((data.ratings || []).map((item) => [item.resource_id, item]));
    const query = libraryFilters.query.trim().toLowerCase();
    const list = visibleResources.filter((resource) => {
      const text = `${resource.title || ''}${resource.file_name || ''}${resource.description || ''}${resource.partners?.owner_name || ''}${resource.partners?.brand || ''}`.toLowerCase();
      return (!query || text.includes(query)) && (!libraryFilters.brand || resource.partners?.brand === libraryFilters.brand) && (!libraryFilters.department || resource.partners?.department === libraryFilters.department) && (!libraryFilters.type || resourceType(resource) === libraryFilters.type);
    }).sort((left, right) => libraryFilters.sort === 'downloads' ? Number(right.download_count || 0) - Number(left.download_count || 0) || resourceTime(right) - resourceTime(left) : resourceTime(right) - resourceTime(left));
    $('#resource-count').textContent = `${visibleResources.length} 项可下载`;
    renderLibraryControls(visibleResources, list);
    renderLibraryRanking(list);
    $('#resource-list').innerHTML = list.length ? list.map((resource) => {
      const partner = resource.partners;
      const fields = parseResourceDescription(resource.description);
      if (!fields.scenario) fields.scenario = resource.description || '';
      const evidence = normalizeEvidence(fields.evidence || resource.description);
      const evidenceView = /^https?:\/\//i.test(evidence)
        ? `<a class="action-link" data-open-steps="${resource.id}" href="${esc(evidence)}" target="_blank" rel="noopener">打开操作步骤</a><span>${esc(evidence)}</span>`
        : `<span>${esc(evidence || '未填写')}</span>`;
      const displayLabel = (label) => ({ '个人效果评估': '应用效果自评', '使用前后变化': '应用前后对比' })[label] || label;
      const detail = (label, value) => `<div class="resource-detail"><strong>${displayLabel(label)}</strong><span>${esc(value || '未填写')}</span></div>`;
      const showcaseFile = fields.showcasePath ? `<button class="button secondary" data-download-showcase="${resource.id}">下载展示附件</button>` : '';
      const showcaseDetail = fields.showcaseLinks || fields.showcaseNote || fields.showcasePath ? `<div class="resource-detail resource-showcase"><strong>应用成果展示</strong>${showcaseLinksView(fields.showcaseLinks)}${fields.showcaseNote ? `<span>${esc(fields.showcaseNote)}</span>` : ''}${fields.showcasePath ? `<button class="action-link" data-download-showcase="${resource.id}">下载：${esc(fields.showcaseFileName || '展示附件')}</button>` : ''}</div>` : '';
      return `<article class="resource-card"><div class="resource-card-head"><div><div class="resource-card-title"><h3>${esc(resource.title)}</h3><span class="resource-type">${esc(fields.type || '未分类')}</span>${window.DfwsFileVersion.render(resource)}</div><span class="resource-meta">${esc(partner?.owner_name || '未关联伙伴')} · ${esc(partner?.brand || '未填写品牌')} · ${esc(resource.file_name)}</span><span class="visibility-tag ${resource.visibility_scope === 'brand_only' ? 'brand-only' : ''}">${esc(visibilityLabel(resource.visibility_scope, partner?.brand))}</span></div><div class="resource-download"><span class="sub">已下载 ${resource.download_count} 次</span><div class="resource-download-actions"><button class="button secondary" data-download="${resource.id}">下载文件</button>${showcaseFile}</div></div></div><p class="resource-card-summary">${esc(fields.scenario || '未填写适用场景')}</p><details class="resource-details"><summary>查看使用说明、应用效果与操作步骤</summary><div class="resource-detail-grid">${detail('成果类型', fields.type)}${detail('适用场景', fields.scenario)}${showcaseDetail}${detail('效果类型（伙伴自评）', fields.effectTypes)}${detail('其他效果说明', fields.effectOther)}${detail('个人效果评估', fields.effectRating)}${detail('使用前后变化', fields.effectChange)}${detail('测算依据', fields.effectEvidence)}${detail('后续优化方向', fields.effectNext)}${detail('使用前准备', fields.input)}${detail('使用结果', fields.output)}${detail('使用步骤', fields.steps)}${detail('使用限制与数据权限', fields.guardrails)}<div class="resource-detail resource-evidence"><strong>操作步骤链接</strong>${evidenceView}</div></div></details></article>`;
    }).join('') : '<p class="empty">当前筛选条件下没有可下载成果。</p>';
    document.querySelectorAll('.resource-details summary').forEach((summary) => { summary.textContent = '查看使用说明、应用效果与操作步骤'; });
    document.querySelectorAll('.resource-evidence strong').forEach((label) => { label.textContent = '操作步骤链接'; });
    $('#resource-list').onclick = async (event) => {
      const accessId = event.target.dataset.openSteps;
      if (accessId) {
        event.preventDefault();
        const resource = list.find((item) => item.id === accessId);
        const url = event.target.href;
        window.open(url, '_blank', 'noopener');
        try { await window.DfwsCloud.recordSkillAccess(resource); await loadResources(); }
        catch (error) { $('#form-message').textContent = error.message || '操作步骤已打开，但使用记录未保存。'; }
        return;
      }
      const ratingId = event.target.dataset.rateSkill;
      if (ratingId) {
        const resource = list.find((item) => item.id === ratingId);
        try { await window.DfwsCloud.rateSkill(resource, event.target.dataset.rating); await loadResources(); }
        catch (error) { $('#form-message').textContent = error.message || '评分未保存，请稍后重试。'; }
        return;
      }
      const id = event.target.dataset.download || event.target.dataset.downloadShowcase;
      if (!id) return;
      const resource = list.find((item) => item.id === id);
      try {
        event.target.disabled = true;
        event.target.textContent = '准备下载...';
        if (event.target.dataset.downloadShowcase) await window.DfwsCloud.downloadShowcaseFile(resource);
        else await window.DfwsCloud.downloadSkill(resource);
        event.target.textContent = '下载';
        event.target.disabled = false;
        renderResources(await window.DfwsCloud.listSkillResources());
      } catch (error) {
        event.target.disabled = false;
        event.target.textContent = '下载';
        $('#form-message').textContent = error.message || '下载失败，请稍后重试。';
      }
    };
  }
  async function loadResources() {
    try {
      const resources = await window.DfwsCloud.listSkillResources();
      versionState = await window.DfwsVersions.list();
      const ratings = await window.DfwsCloud.listSkillRatingSummaries(resources.resources).catch((error) => { console.warn('评分数据加载失败', error); return []; });
      resourceData = { ...resources, ratings };
      if (restoredResubmissionId) {
        const resource = resourceData.resources.find((item) => item.id === restoredResubmissionId && window.DfwsSkillOwnership.owns(item) && ['rejected','published'].includes(item.status));
        if (resource) {
          const latest = versionState.versions.find(v => v.resource_id === resource.id);
          resubmittingResource = resource.status === 'published' && latest?.status === 'rejected' && latest.version_number === Number(resource.version_number || 1) + 1 ? { ...resource, ...latest.payload } : resource;
          $('#self-review-form [type="submit"]').textContent = '保存修改并重新提交';
          $('#skill-file-status').textContent = resubmittingResource.file_name ? `已保留文件：${resubmittingResource.file_name}。不选新文件将继续使用此文件。` : '请重新选择 Skill 文件包。';
        }
        restoredResubmissionId = null;
        syncVersionForm();
      }
      evaluationCampaigns = await window.DfwsCloud.listSkillEvaluationCampaigns(resourceData.resources).catch(() => evaluationCampaigns);
      renderResources(resourceData);
      renderSubmissions(resourceData, evaluationCampaigns);
      renderNotifications();
    } catch (error) {
      $('#resource-list').innerHTML = `<p class="empty">${esc(error.message || '成果库加载失败')}</p>`;
      $('#submission-list').innerHTML = `<p class="empty">${esc(error.message || '我的提交加载失败')}</p>`;
    }
  }
  document.querySelectorAll('[data-partner-view]').forEach((tab) => tab.addEventListener('click', () => { showPartnerView(tab.dataset.partnerView); if (tab.dataset.partnerView === 'notifications') { $('#inbox-message').textContent = ''; loadResources().then(loadNotifications); } }));
  document.querySelectorAll('[data-inbox]').forEach(button => button.onclick = () => {
    inboxFilter = button.dataset.inbox;
    document.querySelectorAll('[data-inbox]').forEach(b => b.setAttribute('aria-pressed', String(b === button)));
    renderNotifications();
  });
  async function markRead(id) {
    if (reading) return;
    reading = true;
    $('#mark-all-notifications-read').disabled = true;
    try {
      if (id) await window.DfwsCloud.markNotificationRead(id);
      else await window.DfwsCloud.markAllNotificationsRead();
      $('#inbox-message').textContent = id ? '已标为已读' : '审核消息已标为已读，待处理事项仍保留。';
      await loadNotifications();
    } catch (error) {
      $('#inbox-message').textContent = '更新失败，请重试。' + error.message;
    } finally {
      reading = false;
      $('#mark-all-notifications-read').disabled = !messages.some(n => !n.is_read && n.kind !== 'skill_evaluation');
    }
  }
  $('#mark-all-notifications-read').onclick = () => markRead();
  $('#notification-list').addEventListener('click', async (event) => {
    const campaignId = event.target.dataset.openEvaluation;
    if (campaignId) { openEvaluation(evaluationCampaigns.find((item) => item.id === campaignId)); return; }
    const { notificationRead, fix, viewOwn } = event.target.dataset;
    if (notificationRead) return markRead(notificationRead);
    if (fix) return editSubmission(fix);
    if (viewOwn) {
      const card = [...document.querySelectorAll('.submission-card')].find(c => c.dataset.ownId === viewOwn);
      if (!card) return;
      showPartnerView('submissions');
      card.tabIndex = -1;
      card.focus();
      card.scrollIntoView({block:'center'});
    }
  });
  document.querySelectorAll('.form-accordion').forEach((block) => block.addEventListener('toggle', syncSubmissionSteps));
  const syncOtherEffectField = () => {
    const selected = $('#skill-effect-other-toggle').checked;
    $('#skill-effect-other-field').hidden = !selected;
    $('#skill-effect-other').required = selected;
    if (!selected) $('#skill-effect-other').value = '';
  };
  $('#skill-effect-other-toggle').addEventListener('change', syncOtherEffectField);
  document.querySelectorAll('#self-review-form input:not([type="file"]), #self-review-form textarea, #self-review-form select').forEach((field) => {
    const updateDraft = () => { field.removeAttribute('aria-invalid'); field.closest('.form-validation-invalid')?.classList.remove('form-validation-invalid'); scheduleSubmissionDraftSave(); };
    field.addEventListener('input', updateDraft);
    field.addEventListener('change', updateDraft);
  });
  $('#self-review-form').addEventListener('invalid', (event) => {
    const block = event.target.closest('.form-accordion');
    if (block) { block.open = true; syncSubmissionSteps(); }
  }, true);
  $('#submission-list').addEventListener('click', event => editSubmission(event.target.dataset.resubmit));
  function editSubmission(id) {
    if (resourceSubmitInFlight) return;
    if (!id) return;
    const resource = resourceData.resources.find((item) => item.id === id);
    if (!resource || !['rejected','published'].includes(resource.status) || !window.DfwsSkillOwnership.owns(resource)) return;
    if (resource.status === 'published' && (!versionState.available || versionState.versions.some(v => v.resource_id === resource.id && v.status === 'pending'))) return;
    const latest = versionState.versions.find(v => v.resource_id === id);
    if (resubmittingResource?.id === id) { showPartnerView('submit'); return; }
    const draft = currentSubmissionDraft();
    if ((draft.title || draft.scenario || draft.evidence || draft.effectTypes.length || $('#submission-draft-status').textContent || $('#skill-file').files.length || $('#skill-showcase-file').files.length)
      && !confirm('打开此成果将替换当前草稿和已选文件，是否继续？')) return;
    clearSubmissionValidation();
    const original = resource;
    // A returned proposal is editable; the released resource itself stays intact.
    const editing = resource.status === 'published' && latest?.status === 'rejected' && latest.version_number === Number(resource.version_number || 1) + 1 ? { ...resource, ...latest.payload } : resource;
    const fields = parseResourceDescription(editing.description);
    resubmittingResource = editing;
    showPartnerView('submit');
    $('#skill-title').value = editing.title || '';
    $('#skill-type').value = fields.type || 'Skill';
    $('#skill-visibility').value = editing.visibility_scope || 'all_partners';
    $('#skill-scenario').value = fields.scenario || '';
    $('#skill-showcase-links').value = fields.showcaseLinks || '';
    $('#skill-showcase-note').value = fields.showcaseNote || '';
    $('#skill-showcase-file').value = ''; $('#skill-showcase-file').dispatchEvent(new Event('upload-reset'));
    $('#skill-showcase-file-status').textContent = fields.showcaseFileName ? `原展示附件：${fields.showcaseFileName}；如需替换请重新选择文件` : '未选择展示附件';
    document.querySelectorAll('input[name="skill-effect-type"]').forEach((input) => { input.checked = (fields.effectTypes || '').split('、').includes(input.value); });
    $('#skill-effect-other').value = fields.effectOther || '';
    syncOtherEffectField();
    $('#skill-effect-change').value = fields.effectChange || '';
    $('#skill-effect-evidence').value = fields.effectEvidence || '';
    $('#skill-effect-rating').value = fields.effectRating || '';
    $('#skill-effect-next').value = fields.effectNext || '';
    $('#skill-steps').value = fields.steps || '';
    $('#skill-input').value = fields.input || '';
    $('#skill-output').value = fields.output || '';
    $('#evidence-url').value = fields.evidence || '';
    $('#skill-tested').checked = false;
    $('#skill-file').value = ''; $('#skill-file').dispatchEvent(new Event('upload-reset'));
    $('#skill-file-status').textContent = editing.file_name ? `已保留文件：${editing.file_name}。本次不选择新文件将继续使用此文件；如需替换，请重新选择。` : '请重新选择 Skill 文件包。';
    $('#form-message').textContent = '已带回原提交内容。请按审核说明修改，保存后将更新原成果并重新进入审核。';
    $('#self-review-form [type="submit"]').textContent = '保存修改并重新提交';
    $('#skill-change-note').value = editing !== original ? latest.change_note : '';
    if (resource.status === 'published') $('#form-message').textContent = '更新后请重新试用。新版本审核期间，旧版仍在成果库提供下载。';
    syncVersionForm();
    saveSubmissionDraft();
    $('#skill-title').focus();
  }
  $('#cancel-skill-version').addEventListener('click', () => {
    if (!confirm('取消后将清空本次更新表单，旧版本不受影响。确定取消？')) return;
    $('#self-review-form').reset();
    resubmittingResource = null;
    restoredResubmissionId = null;
    clearSubmissionDraft();
    syncOtherEffectField();
    syncVersionForm();
    $('#skill-showcase-file-status').textContent = '未选择展示附件';
    $('#skill-file-status').textContent = '请选择成果文件。';
  });
  $('#evidence-url').addEventListener('blur', (event) => { event.target.value = normalizeEvidence(event.target.value); saveSubmissionDraft(); });
  function buildResourceDescription(evidence) {
    return [
      `成果类型：${$('#skill-type').value}`,
      `适用场景：${$('#skill-scenario').value.trim()}`,
      $('#skill-showcase-links').value.trim() ? `成果展示链接：${$('#skill-showcase-links').value.trim()}` : '',
      $('#skill-showcase-note').value.trim() ? `成果展示说明：${$('#skill-showcase-note').value.trim()}` : '',
      `使用步骤：${$('#skill-steps').value.trim()}`,
      `输入要求与示例：${$('#skill-input').value.trim()}`,
      `预期输出与示例：${$('#skill-output').value.trim()}`,
      `效果类型：${[...document.querySelectorAll('input[name="skill-effect-type"]:checked')].map((input) => input.value).join('、')}`,
      `使用前后变化：${$('#skill-effect-change').value.trim()}`,
      $('#skill-effect-other').value.trim() ? `其他效果说明：${$('#skill-effect-other').value.trim()}` : '',
      $('#skill-effect-evidence').value.trim() ? `测算依据：${$('#skill-effect-evidence').value.trim()}` : '',
      `个人效果评估：${$('#skill-effect-rating').value}`,
      $('#skill-effect-next').value.trim() ? `后续优化方向：${$('#skill-effect-next').value.trim()}` : '',
      `核验证据：${evidence}`
    ].filter(Boolean).join('\n\n');
  }
  function parseResourceDescription(description) {
    const fields = {};
    const labels = {
      '成果类型': 'type',
      '适用场景': 'scenario',
      '成果展示链接': 'showcaseLinks',
      '成果展示说明': 'showcaseNote',
      '成果展示附件路径': 'showcasePath',
      '成果展示附件名称': 'showcaseFileName',
      '使用步骤': 'steps',
      '输入要求与示例': 'input',
      '预期输出与示例': 'output',
      '效果类型': 'effectTypes',
      '使用前后变化': 'effectChange',
      '其他效果说明': 'effectOther',
      '测算依据': 'effectEvidence',
      '个人效果评估': 'effectRating',
      '后续优化方向': 'effectNext',
      '使用限制与数据权限': 'guardrails',
      '核验证据': 'evidence'
    };
    const source = String(description || '').trim();
    source.split(/\n\n+/).forEach((part) => {
      const matched = part.match(/^([^：]+)：/);
      if (matched && labels[matched[1]]) fields[labels[matched[1]]] = part.slice(matched[0].length).trim();
    });
    return fields;
  }
  $('#self-review-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (resourceSubmitInFlight) return;
    const partner = currentPartner();
    const file = $('#skill-file').files[0];
    const showcaseFile = $('#skill-showcase-file').files[0];
    const title = $('#skill-title').value.trim();
    const scenario = $('#skill-scenario');
    const evidenceInput = $('#evidence-url');
    const tested = $('#skill-tested');
    const steps = $('#skill-steps');
    const guideInEvidence = $('#skill-guide-in-evidence');
    const effectTypes = [...document.querySelectorAll('input[name="skill-effect-type"]:checked')];
    const effectChange = $('#skill-effect-change');
    const effectRating = $('#skill-effect-rating');
    const effectOther = $('#skill-effect-other');
    const issues = [];
    if (!partner) issues.push({ message: '当前账号尚未绑定伙伴记录，请联系 AI 应用官处理。' });
    if (!title) issues.push({ message: '请填写“成果名称”。', field: $('#skill-title') });
    if (!scenario.value.trim()) issues.push({ message: '请填写“适用场景”，说明成果解决什么问题。', field: scenario });
    if (!effectTypes.length) issues.push({ message: '请至少选择一项“效果类型”：提效、提质或其他。', field: document.querySelector('input[name="skill-effect-type"]'), group: $('.effect-options') });
    if ($('#skill-effect-other-toggle').checked && !effectOther.value.trim()) issues.push({ message: '选择“其他”后，请填写“其他效果说明”。', field: effectOther });
    if (!effectChange.value.trim()) issues.push({ message: '请填写“应用前后对比”。', field: effectChange });
    if (!effectRating.value) issues.push({ message: '请选择“应用效果自评”。', field: effectRating });
    if (!evidenceInput.value.trim()) issues.push({ message: '请粘贴“AI 对话的详细操作步骤（链接）”。', field: evidenceInput });
    if (!file && !resubmittingResource?.file_path) issues.push({ message: '请上传要提交的 Skill 文件。', field: $('#skill-file') });
    if (!tested.checked) issues.push({ message: '请勾选“我已实际试用”的提交确认。', field: tested });
    if (resubmittingResource?.status === 'published' && !$('#skill-change-note').value.trim()) issues.push({ message: '请填写“本次更新说明”。', field: $('#skill-change-note') });
    if (!steps.value.trim() && !guideInEvidence.checked) issues.push({ message: '请填写“使用步骤”，或勾选“附件或 AI 对话中已包含完整操作步骤”。', field: guideInEvidence });
    if (issues.length) {
      // Persist the current form immediately: the user may submit before the
      // debounced field listener has had time to write the latest draft.
      saveSubmissionDraft();
      showSubmissionIssues(issues);
      return;
    }
    clearSubmissionValidation();
    const evidence = normalizeEvidence($('#evidence-url').value);
    $('#evidence-url').value = evidence;
    const submit = event.currentTarget.querySelector('[type="submit"]');
    try {
      resourceSubmitInFlight = true;
      submit.disabled = true;
      submit.setAttribute('aria-busy', 'true');
      const progress = document.createElement('progress');
      progress.className = 'upload-progress';
      progress.setAttribute('aria-label','正在提交');
      submit.before(progress);
      submit.textContent = '正在上传...';
      setStatus('成果上传中');
      const submittingVersion = resubmittingResource?.status === 'published';
      if (resubmittingResource) {
        await window.DfwsCloud.resubmitSkill(resubmittingResource, { title, description: buildResourceDescription(evidence), showcaseFile, visibilityScope: $('#skill-visibility').value, changeNote: $('#skill-change-note').value, tested: tested.checked }, file);
      } else {
        await window.DfwsCloud.uploadSkill(partner, { title, description: buildResourceDescription(evidence), showcaseFile, visibilityScope: $('#skill-visibility').value }, file);
      }
      $('#skill-title').value = '';
      $('#skill-visibility').value = 'all_partners';
      $('#skill-scenario').value = '';
      $('#skill-showcase-links').value = '';
      $('#skill-showcase-note').value = '';
      $('#skill-showcase-file').value = ''; $('#skill-showcase-file').dispatchEvent(new Event('upload-reset'));
      $('#skill-showcase-file-status').textContent = '未选择展示附件';
      document.querySelectorAll('input[name="skill-effect-type"]').forEach((input) => { input.checked = false; });
      syncOtherEffectField();
      $('#skill-effect-change').value = '';
      $('#skill-effect-evidence').value = '';
      $('#skill-effect-rating').value = '';
      $('#skill-effect-next').value = '';
      $('#skill-steps').value = '';
      $('#skill-input').value = '';
      $('#skill-output').value = '';
      $('#evidence-url').value = '';
      $('#skill-guide-in-evidence').checked = false;
      $('#skill-tested').checked = false;
      $('#skill-file').value = ''; $('#skill-file').dispatchEvent(new Event('upload-reset'));
      $('#skill-file-status').textContent = '成果已提交，等待审核';
      resubmittingResource = null;
      restoredResubmissionId = null;
      $('#skill-change-note').value = '';
      syncVersionForm();
      submit.textContent = '提交成果审核';
      clearSubmissionDraft();
      $('#form-message').textContent = submittingVersion ? '新版本已提交审核，旧版继续供下载；审核通过后自动切换。' : '成果已进入审核队列，审核通过后将出现在成果库中。';
      setStatus('成果已提交');
      await loadResources();
    } catch (error) {
      $('#form-message').textContent = (error.message || '成果上传失败') + '。请检查后再次点击提交。';
      setStatus('上传失败');
    } finally {
      resourceSubmitInFlight = false;
      submit.form.querySelector('.upload-progress')?.remove();
      submit.disabled = false;
      submit.removeAttribute('aria-busy');
      syncVersionForm();
    }
  });
  $('#switch-to-admin')?.addEventListener('click', event => {
    if (resourceSubmitInFlight) { event.preventDefault(); $('#form-message').textContent = '成果正在提交，请等待完成后再切换。'; return; }
    clearTimeout(submissionDraftTimer);
    if (window.DfwsCloud.canSubmitOwnSkill()) saveSubmissionDraft();
  });
  async function init() {
    try {
      const remote = await window.DfwsCloud.init();
      const profile = window.DfwsCloud.profile;
      if (remote) partners = remote.partners || [];
      if (profile) {
        // 管理账号切换视角后也只使用本人绑定，不提供选择其他伙伴的入口。
        activePartner = partners.find(partner => partner.id === profile.partner_id) || null;
        const canSubmit = window.DfwsCloud.canSubmitOwnSkill() && Boolean(activePartner);
        if (canSubmit) restoreSubmissionDraft();
        const hint = $('#partner-view-hint');
        const message = profile.role === 'leader' ? '当前账号为领导只读，可查看和下载成果，不能提交。'
          : !activePartner ? '当前账号尚未绑定本人伙伴档案，可以浏览成果；请先在人员权限中完成绑定后再提交。'
          : window.DfwsCloud.managementAccess() ? `伙伴端视角 · ${activePartner.owner} · ${activePartner.brand} · ${activePartner.department}。提交归属本人，账号角色保持不变。` : '';
        hint.textContent = message;
        hint.hidden = !message;
        hint.classList.toggle('is-hidden', !message);
        if (!canSubmit) $('#self-review-form').querySelectorAll('input,textarea,select,button').forEach(control => { control.disabled = true; });
        if (new URLSearchParams(window.location.search).get('view') === 'submit') showPartnerView('submit');
      }
      if (window.DfwsCloud.profile) {
        setStatus('云端已连接');
        await loadResources();
        await loadNotifications();
        setInterval(loadNotifications, 30000);
      }
    } catch (error) { setStatus('云端连接失败'); $('#form-message').textContent = error.message || '云端连接失败，请稍后重试。'; }
  }
  init();
})();
