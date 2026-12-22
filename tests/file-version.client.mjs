import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const window = {};
vm.runInNewContext(fs.readFileSync(new URL('../file-version.js', import.meta.url), 'utf8'), { window });
const render = window.DfwsFileVersion.render;
const resource = { id: 'a', status: 'published', version_number: 1 };
const pending = { resource_id: 'a', version_number: 2, status: 'pending', submitted_at: '2026-12-22' };
assert.match(render({ id: 'old' }), /文件版本 V1/);
assert.match(render(resource, [pending], true), /V2 待审核（当前文件仍为 V1）/);
// 成果库只公布实际可下载版本，不把尚未发布的附件标为当前版本。
assert.doesNotMatch(render(resource, [pending]), /V2/);
assert.match(render(resource, [{ ...pending, status: 'rejected' }], true), /V2 已退回/);
assert.doesNotMatch(render({ ...resource, version_number: 2 }, [pending], true), /待审核|已退回/);
assert.match(render({ ...resource, version_number: 2 }, [pending], true), /文件版本 V2/);
assert.doesNotMatch(render(resource, [{ ...pending, resource_id: 'another' }], true), /V2/);
assert.doesNotMatch(render(resource, [{ ...pending, status: 'published' }], true), /待审核|已退回/);
assert.doesNotMatch(render(resource, [{ ...pending, status: 'rejected' }, pending], true), /已退回/);
assert.match(render({ ...resource, version_number: '<script>' }), /文件版本 未知/);
assert.doesNotMatch(render({ ...resource, version_number: '<script>' }), /<script>/);
for (const page of ['index.html', 'self-review.html']) {
  const html = fs.readFileSync(new URL(`../${page}`, import.meta.url), 'utf8');
  assert.ok(html.indexOf('file-version.js?') < html.indexOf('cloud.js?'));
}
console.log('File version display: initial, published, pending, rejected, isolation and invalid data passed.');
