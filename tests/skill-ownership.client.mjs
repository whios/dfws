import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';

const source = fs.readFileSync(new URL('../cloud.js', import.meta.url), 'utf8');
const profile = { id: 'owner', role: 'partner', partner_id: 'partner-owner', account_status: 'active' };
const calls = [];
const uploaded = [];
const removed = [];
const bucket = {
  upload: async (path) => { uploaded.push(path); return {}; },
  remove: async (paths) => { removed.push(...paths); return {}; }
};
let rpcError = null;
let click;
let finishSignOut;
let navigated;
let alerted = false;
const button = { dataset: { signOutRedirect: 'index.html' }, textContent: '退出', addEventListener: (_, callback) => { click = callback; } };
const client = {
  from(table) {
    const query = { insert: () => query, select: () => query, eq: () => query, order: () => query,
      single: async () => ({ data: { ...profile } }),
      then: (resolve, reject) => Promise.resolve({ data: [] }).then(resolve, reject) };
    return query;
  },
  auth: {
    getSession: async () => ({ data: { session: { user: { id: profile.id } } } }),
    signOut: () => new Promise((resolve) => { finishSignOut = resolve; })
  },
  storage: { from: () => bucket },
  rpc: async (name, args) => { calls.push({ name, args }); return { data: { id: args.target_resource }, error: rpcError }; }
};
const window = {
  DFWS_SUPABASE: { url: 'https://fixture.invalid', publishableKey: 'fixture' },
  location: { protocol: 'https:', hostname: 'fixture.invalid', search: '', hash: '',
    replace: (path) => { navigated = path; }, reload: () => { navigated = 'reload'; } },
  alert: () => { alerted = true; }
};
const document = { body: { classList: { contains: () => true } }, querySelector: (selector) => selector === '#sign-out' ? button : null };
const context = { window, document, supabase: { createClient: () => client }, URLSearchParams,
  console: { error() {} }, crypto: webcrypto, setTimeout, clearTimeout };
vm.runInNewContext(source, context);
await window.DfwsCloud.init();
const resource = { id: 'result', partner_id: 'partner-owner', uploaded_by: 'staff-proxy', status: 'rejected',
  file_path: 'staff-proxy/old.zip', file_name: 'old.zip', mime_type: 'application/zip', size_bytes: 100,
  description: '成果展示附件路径：staff-proxy/showcase.pdf\n\n成果展示附件名称：showcase.pdf' };
const values = { title: '改进版', description: '成果类型：Skill', visibilityScope: 'brand_only', tested: true, changeNote: '补充试用' };
assert.equal(window.DfwsSkillOwnership.owns(resource), true);
assert.equal(window.DfwsSkillOwnership.owns({ ...resource, partner_id: 'another-partner', uploaded_by: profile.id }), false);
assert.equal(window.DfwsSkillOwnership.owns({ ...resource, partner_id: null }), false);
await window.DfwsCloud.resubmitSkill(resource, values);
assert.equal(calls.at(-1).name, 'resubmit_returned_skill');
assert.equal(calls.at(-1).args.changes.file_path, 'staff-proxy/old.zip');
assert.match(calls.at(-1).args.changes.description, /staff-proxy\/showcase.pdf/);
assert.equal(calls.at(-1).args.changes.uploaded_by, undefined);
assert.equal(uploaded.length, 0);
await assert.rejects(window.DfwsCloud.resubmitSkill({ ...resource, partner_id: 'someone-else' }, values));
await window.DfwsCloud.resubmitSkill({ ...resource, status: 'published', version_number: 2 }, values);
assert.equal(calls.at(-1).name, 'submit_skill_version');
assert.equal(calls.at(-1).args.expected_version, 2);
// Simulate older browsers without modifying the host crypto object.
context.crypto = { getRandomValues: webcrypto.getRandomValues.bind(webcrypto) };
const attachment = { name: 'case.pdf', size: 12, type: 'application/pdf' };
const mainFile = { name: 'skill.zip', size: 17, type: 'application/zip' };
const withFiles = { ...values, showcaseFile: attachment };
await window.DfwsCloud.uploadSkill({ id: profile.partner_id }, withFiles, mainFile);
await window.DfwsCloud.resubmitSkill(resource, withFiles, mainFile);
await window.DfwsCloud.resubmitSkill({ ...resource, status: 'published', version_number: 1 }, withFiles, mainFile);
assert.equal(uploaded.length, 6);
const ids = uploaded.map(path => {
  const match = path.match(/^owner\/(?:showcase-)?([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})-(?:case.pdf|skill.zip)$/);
  assert.ok(match, path);
  return match[1];
});
assert.equal(new Set(ids).size, 6);
context.crypto = undefined;
await assert.rejects(window.DfwsCloud.uploadSkill({ id: profile.partner_id }, withFiles, mainFile), /当前浏览器/);
assert.equal(uploaded.length, 6);
context.crypto = webcrypto;
console.log('PASS: UUID fallback for main and showcase files, new submissions, returns and versions; unsupported browser guard.');
rpcError = new Error('模拟提交失败');
await assert.rejects(window.DfwsCloud.resubmitSkill(resource, values, { name: 'new.zip', size: 20, type: 'application/zip' }));
assert.equal(removed.length, 1);
assert.ok(removed[0].startsWith('owner/'));
assert.ok(!removed.includes(resource.file_path));

// Event.currentTarget becomes null after the synchronous event dispatch.
for (const mode of ['partner', 'admin', 'error']) {
  button.dataset = mode === 'partner' ? { signOutRedirect: 'index.html' } : {};
  navigated = undefined;
  const event = { currentTarget: button };
  const done = click(event);
  event.currentTarget = null;
  finishSignOut({ error: mode === 'error' ? new Error('offline') : null });
  await done;
  if (mode === 'error') { assert.equal(alerted, true); assert.equal(button.disabled, false); assert.equal(navigated, undefined); }
  else assert.equal(navigated, mode === 'partner' ? 'index.html' : 'reload');
}
console.log('PASS: delegated ownership, returned/version RPCs, file retention, failed-upload cleanup and async sign-out');
