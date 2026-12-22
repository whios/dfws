// 文件修订版本独立于资产台账的可用等级；成果库只展示当前可下载版本。
window.DfwsFileVersion = (() => {
  const number = value => {
    if (value == null || value === '') return 1; // 版本功能启用前的首次提交。
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  };
  function render(resource, versions = [], showReview = false) {
    const current = number(resource.version_number);
    const tags = [`<span class="file-version">文件版本 ${current ? `V${current}` : '未知'}</span>`];
    if (showReview && current) {
      const next = versions.filter(v => v.resource_id === resource.id && number(v.version_number) === current + 1);
      const pending = next.find(v => v.status === 'pending');
      const latest = [...next].sort((a, b) => (Date.parse(b.submitted_at) || 0) - (Date.parse(a.submitted_at) || 0))[0];
      if (pending) tags.push(`<span class="file-version file-version-review">V${current + 1} 待审核（当前文件仍为 V${current}）</span>`);
      else if (latest?.status === 'rejected') tags.push(`<span class="file-version file-version-review">V${current + 1} 已退回（当前文件仍为 V${current}）</span>`);
    }
    return `<span class="file-version-group">${tags.join('')}</span>`;
  }
  return { render };
})();
