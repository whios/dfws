import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';

const source = fs.readFileSync(new URL('../cloud.js', import.meta.url), 'utf8');
function element(value = '') {
  const classes = new Set(['is-hidden']);
  return { value, hidden: true, textContent: '', listeners: {},
    addEventListener(name, callback) { this.listeners[name] = callback; },
    toggleAttribute() {}, classList: { toggle(name, on) { on ? classes.add(name) : classes.delete(name); }, contains: name => classes.has(name) } };
}
async function fixture(role, partnerPage, { bound = true, disabled = false, session = true } = {}) {
  const profile = { id: 'account', role, partner_id: bound ? 'own-partner' : null, account_status: disabled ? 'disabled' : 'active' };
  const links = { '#switch-to-partner': element(), '#switch-to-admin': element(), '#auth-gate': element(), '#auth-message': element(), '#cloud-state': element(), '#auth-form': element(), '#auth-submit': element(), '#auth-username': element('example'), '#auth-password': element('fixture') };
  const writes = [], uploads = [], redirects = [];
  const client = {
    from(table) {
      let inserted;
      const query = { select: () => query, eq: () => query, order: () => query,
        insert(value) { inserted = value; writes.push({ table, value }); return query; },
        single: async () => ({ data: table === 'profiles' ? { ...profile } : inserted }),
        then(resolve, reject) { return Promise.resolve({ data: table === 'partners' ? [{ id: 'own-partner', owner_name: '本人', brand: '迈点', department: '部门' }] : [] }).then(resolve, reject); } };
      return query;
    },
    auth: { getSession: async () => ({ data: { session: session ? { user: { id: 'account' }, access_token: 'fixture' } : null } }),
      signInWithPassword: async () => ({ data: { session: {}, user: { id: 'account' } } }), signOut: async () => ({}) },
    storage: { from: () => ({ upload: async path => { uploads.push(path); return {}; }, remove: async () => ({}) }) }
  };
  const window = { DFWS_SUPABASE: { url: 'https://fixture.invalid', publishableKey: 'public' }, location: { protocol: 'https:', hostname: 'fixture.invalid', href: 'https://fixture.invalid/' + (partnerPage ? 'self-review.html' : 'index.html'), search: '', hash: '', replace: path => redirects.push(path), reload: () => redirects.push('reload') } };
  const document = { body: { classList: { contains: name => name === 'self-review-page' && partnerPage } }, querySelector: selector => links[selector] || null };
  vm.runInNewContext(source, { window, document, supabase: { createClient: () => client }, URL, URLSearchParams, crypto: webcrypto,
    fetch: async () => ({ ok: true, json: async () => ({ rows: [] }) }), console: { error() {} }, setTimeout, clearTimeout });
  await window.DfwsCloud.init();
  return { cloud: window.DfwsCloud, links, profile, redirects, writes, uploads };
}

for (const role of ['manager', 'brand_admin', 'ai_officer', 'leader']) {
  for (const partnerPage of [false, true]) {
    const f = await fixture(role, partnerPage);
    assert.equal(f.cloud.role, role);
    assert.equal(f.cloud.profile.partner_id, 'own-partner');
    assert.equal(f.cloud.managementAccess(), true);
    assert.equal(f.links[partnerPage ? '#switch-to-admin' : '#switch-to-partner'].hidden, false);
    assert.deepEqual(f.redirects, []); // 直接打开、刷新伙伴端都不再被强制跳回。
    assert.equal(f.writes.length, 0); // 切换不会改角色或绑定。
    assert.equal(f.cloud.canSubmitOwnSkill(), role !== 'leader');
    await f.links['#auth-form'].listeners.submit({ preventDefault() {} });
    assert.deepEqual(f.redirects, ['reload']); // 登录后保留用户所在页面。
  }
}
const partner = await fixture('partner', true);
assert.equal(partner.links['#switch-to-admin'].hidden, true);
assert.equal(partner.cloud.managementAccess(), false);
assert.equal(partner.cloud.ownsSubmission({ partner_id: 'own-partner' }), true);
assert.equal(partner.cloud.ownsSubmission({ partner_id: 'someone-else' }), false);
assert.deepEqual((await fixture('partner', false)).redirects, ['self-review.html']);
assert.equal((await fixture('ai_officer', true, { bound: false })).cloud.canSubmitOwnSkill(), false);
assert.equal((await fixture('ai_officer', true, { disabled: true })).cloud.managementAccess(), false);
assert.equal((await fixture('ai_officer', true, { session: false })).links['#switch-to-admin'].hidden, true);

const file = { name: 'skill.zip', size: 10, type: 'application/zip' };
const admin = await fixture('ai_officer', true);
await admin.cloud.uploadSkill({ id: 'own-partner' }, { title: '本人提交' }, file);
assert.equal(admin.writes.at(-1).value.partner_id, 'own-partner');
assert.equal(admin.writes.at(-1).value.uploaded_by, 'account');
assert.equal(admin.cloud.role, 'ai_officer');
await assert.rejects(admin.cloud.uploadSkill({ id: 'someone-else' }, {}, file), /本人档案/);
const leader = await fixture('leader', true);
await assert.rejects(leader.cloud.uploadSkill({ id: 'own-partner' }, {}, file), /没有提交成果/);
assert.equal(leader.uploads.length, 0);
const unbound = await fixture('ai_officer', true, { bound: false });
await assert.rejects(unbound.cloud.uploadSkill({ id: 'someone-else' }, {}, file), /本人档案/);
// 原管理端代提交路径仍可使用；伙伴无论入口都不能代提交。
await (await fixture('ai_officer', false)).cloud.uploadSkill({ id: 'someone-else' }, {}, file);
await assert.rejects(partner.cloud.uploadSkill({ id: 'someone-else' }, {}, file), /本人档案/);
console.log('PASS: bidirectional staff views, partner redirect, login/refresh, unchanged roles, bound self-upload, leader/unbound guards.');
