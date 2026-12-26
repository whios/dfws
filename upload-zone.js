(() => {
  const inputs = document.querySelectorAll('#skill-file,#skill-showcase-file,#admin-skill-file,#admin-skill-showcase-file');
  if (!inputs.length) return;
  for (const type of ['dragover', 'drop']) document.addEventListener(type, event => {
    if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
  });
  inputs.forEach(input => {
    const label = input.closest('label');
    const status = document.getElementById(input.id + '-status');
    const zone = document.createElement('span');
    zone.className = 'upload-zone';
    zone.innerHTML = '<strong></strong><small></small>';
    input.before(zone);
    zone.append(input);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'action-link upload-remove';
    remove.textContent = '移除本次选择';
    const error = document.createElement('span');
    error.className = 'upload-error';
    error.setAttribute('role','alert');
    status.after(remove, error);
    let validFiles = null;
    function refresh() {
      const file = input.files[0];
      validFiles = file ? input.files : null;
      error.textContent = '';
      remove.hidden = !file;
      zone.querySelector('strong').textContent = file ? file.name : '拖入文件，或点击选择';
      zone.querySelector('small').textContent = file
        ? '已选择 · ' + (file.size < 1048576 ? Math.ceil(file.size/1024)+' KB' : (file.size/1048576).toFixed(1)+' MB') + ' · 点击或拖入替换'
        : (input.id.includes('showcase') ? 'PPT、PDF、图片、视频等' : 'ZIP、MD、JSON、文档等') + ' · 单个文件 ≤ 200 MB';
    }
    const blocked = () => input.matches(':disabled') || input.form.querySelector('[type=submit]')?.getAttribute('aria-busy') === 'true';
    function accept(files) {
      const file = files[0];
      const message = files.length !== 1 ? '每次请只选择一个文件。'
        : !input.accept.split(',').some(ext => file.name.toLowerCase().endsWith(ext)) ? '不支持该格式。可选格式：' + input.accept
        : !file.size ? '文件为空，请重新选择。'
        : file.size > 200 * 1024 * 1024 ? '文件超过 200 MB，请压缩后重试。' : '';
      if (message || blocked()) {
        if (validFiles) input.files = validFiles;
        else input.value = '';
        error.textContent = message;
        return;
      }
      input.files = files;
      input.removeAttribute('aria-invalid');
      input.classList.remove('form-validation-invalid');
      refresh();
    }
    input.onchange = () => accept(input.files);
    input.addEventListener('click', e => { if (blocked()) e.preventDefault(); });
    remove.onclick = () => { if (!blocked()) { input.value = ''; refresh(); } };
    zone.ondragover = e => { e.preventDefault(); if (!blocked()) zone.classList.add('over'); };
    zone.ondragleave = () => zone.classList.remove('over');
    zone.ondrop = e => {
      e.preventDefault();
      zone.classList.remove('over');
      if (blocked()) return;
      const transfer = new DataTransfer();
      for (const file of e.dataTransfer.files) transfer.items.add(file);
      accept(transfer.files);
    };
    input.form.addEventListener('reset', () => queueMicrotask(refresh));
    input.addEventListener('upload-reset', refresh);
    label.classList.add('upload-label');
    refresh();
  });
})();
