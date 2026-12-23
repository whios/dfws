import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const initSource = source.slice(source.indexOf('async function initApp(){'), source.indexOf("$('#import-cloud').onclick"));
const remote = { assets: [], risks: [], partners: [], reviews: {}, submissions: [] };
function fixture({ role = 'ai_officer', profile = {}, cacheFails = false } = {}) {
  const elements = Object.fromEntries(['#dashboard', '#cloud-state', '#import-cloud'].map(id => [id, { innerHTML: '', attributes: {}, setAttribute(name, value) { this.attributes[name] = value; } }]));
  let resolve, reject, slow;
  const connection = new Promise((a, b) => { resolve = a; reject = b; });
  let rendered = false, cleared = false;
  const cloud = { profile, role, init: () => connection, canBootstrap: () => false };
  const context = { window: { DfwsCloud: cloud }, $: id => elements[id], esc: value => value,
    setTimeout(callback) { slow = callback; return 1; }, clearTimeout() { cleared = true; },
    initForms() {}, show(view) { assert.equal(view, 'dashboard'); rendered = true; elements['#dashboard'].innerHTML = '已加载真实数据'; },
    localStorage: { setItem() { if (cacheFails) throw new Error('storage blocked'); } }, key: 'fixture',
    state: {}, selectedId: null, selectedReviewOwner: null, console: { error() {}, warn() {} } };
  vm.createContext(context); vm.runInContext(initSource, context);
  return { elements, context, resolve, reject, fireSlow: () => slow(), isRendered: () => rendered, isCleared: () => cleared };
}
const slow = fixture();
const pending = slow.context.initApp();
assert.match(slow.elements['#dashboard'].innerHTML, /正在加载管理端/);
assert.equal(slow.elements['#dashboard'].attributes['aria-busy'], 'true');
slow.fireSlow();
assert.match(slow.elements['#dashboard'].innerHTML, /连接时间较长/);
assert.match(slow.elements['#dashboard'].innerHTML, /重新加载/);
slow.resolve(remote); await pending;
assert.equal(slow.isRendered(), true);
assert.equal(slow.elements['#dashboard'].attributes['aria-busy'], 'false');
assert.equal(slow.isCleared(), true);

const failed = fixture(); const failure = failed.context.initApp();
failed.reject(new Error('network unavailable')); await failure;
assert.match(failed.elements['#dashboard'].innerHTML, /role="alert"/);
assert.match(failed.elements['#dashboard'].innerHTML, /重新加载/);
assert.equal(failed.isRendered(), false);
assert.equal(failed.isCleared(), true);

const blocked = fixture({ cacheFails: true }); const blockedLoad = blocked.context.initApp();
blocked.resolve(remote); await blockedLoad;
assert.equal(blocked.isRendered(), true);

for (const options of [{ profile: null }, { role: 'partner' }]) {
  const f = fixture(options); const load = f.context.initApp(); f.resolve(null); await load;
  assert.equal(f.isRendered(), false);
  assert.doesNotMatch(f.elements['#dashboard'].innerHTML, /已加载真实数据/);
}
const empty = fixture(); const emptyLoad = empty.context.initApp(); empty.resolve(null); await emptyLoad;
assert.match(empty.elements['#dashboard'].innerHTML, /role="alert"/);

// 数据读取结束前，HTML 本身就提供可见状态，脚本下载慢也不会只有空容器。
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
assert.match(html, /id="dashboard"[^>]*aria-busy="true">[\s\S]*?正在加载管理端/);
assert.match(html, /app\.js\?v=/);
console.log('PASS: immediate loading, slow retry, failed connection, unavailable cache, no stale dashboard on login/redirect.');
