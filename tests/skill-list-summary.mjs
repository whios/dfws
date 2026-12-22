import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const context = { document: { querySelector: () => null } };
vm.createContext(context);
vm.runInContext(fs.readFileSync(new URL('../skills.js', import.meta.url), 'utf8'), context);
const resources = [
  ...Array.from({ length: 40 }, () => ({ status: 'published', description: '成果类型：Skill\n\n适用场景：测试', download_count: 2 })),
  ...Array.from({ length: 2 }, () => ({ status: 'published', description: '成果类型：工作流' })),
  ...Array.from({ length: 4 }, () => ({ status: 'rejected', description: '成果类型：Skill' })),
  { status: 'archived', description: '成果类型：Skill' }
];
const summary = context.skillListSummary(resources);
assert.equal(resources.length, 47);
assert.equal(summary.published, 42);
assert.equal(summary.skill, 40);
assert.equal(summary.workflow, 2);
assert.equal(summary.rejected, 4);
assert.equal(summary.archived, 1);
assert.equal(summary.downloads, 80);
// 人员调出后减少一项已发布 Skill，不能把退回或其他类型算成下载包。
assert.equal(context.skillListSummary(resources.slice(1)).skill, 39);
assert.equal(context.skillListSummary(resources.filter(r => r.status === 'rejected')).skill, 0);
assert.equal(context.skillListSummary([]).published, 0);
assert.equal(context.skillListSummary([{ status: 'published', description: '' }]).other, 1);
assert.equal(context.skillListNumber(0), '01');
assert.equal(context.skillListNumber(8), '09');
assert.equal(context.skillListNumber(99), '100');
console.log('PASS: 47 total vs 40 downloadable Skills, affiliation change to 39, filtered counts and numbering.');
