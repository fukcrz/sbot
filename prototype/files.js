(() => {
  const core = { 'USER.md': '用户画像', 'MEMORY.md': '长期记忆' };
  const entry = 'SKILL.md';
  let skillId;
  const selectedSkill = () => bot().defs.skills.find(s => s.id === skillId);
  const missing = '<div class="empty">内容已移除，请返回列表。</div>';

  Object.assign(window.panelTitles, {
    memory: '记忆', skills: 'Skill', skillFiles: 'Skill 详情', mcp: 'MCP'
  });

  function addButton(action, label) {
    return `<button class="secondary full" data-act="${action}">${icon('plus')} ${label}</button>`;
  }

  function fileRow(action, path, title, subtitle, glyph = 'file-text') {
    return `<button class="row" data-act="${action}" data-path="${esc(path)}">
      ${icon(glyph)}<span class="grow" style="overflow-wrap:anywhere">${esc(title)}${subtitle ? `<small>${esc(subtitle)}</small>` : ''}</span>
      ${icon('chevron-right')}</button>`;
  }

  // Directories are derived from relative paths; there are no empty directory records.
  function fileTree(paths, action) {
    const root = new Map();
    for (const path of paths) {
      const parts = path.split('/');
      const filename = parts.pop();
      let folder = root;
      for (const part of parts) {
        const key = part + '/';
        if (!folder.has(key)) folder.set(key, new Map());
        folder = folder.get(key);
      }
      folder.set(filename, path);
    }
    function rows(folder, depth) {
      return [...folder].map(([name, child]) => {
        if (typeof child === 'string') return fileRow(action, child, name);
        return `<details open><summary style="cursor:pointer;padding:10px 14px;overflow-wrap:anywhere">${esc(name.slice(0, -1))}</summary>
          <div style="padding-left:${depth < 4 ? 14 : 0}px">${rows(child, depth + 1)}</div></details>`;
      }).join('');
    }
    return `<div class="group">${rows(root, 0)}</div>`;
  }

  window.panels.memory = () => {
    const files = bot().memory;
    const fixed = Object.entries(core).map(([path, title]) => {
      const present = files.some(f => f.name === path);
      return fileRow('memory-file', path, title, present ? path : `${path} · 未创建`, path === 'USER.md' ? 'user-round' : 'brain');
    }).join('');
    const topics = files.map(f => f.name).filter(name => !Object.hasOwn(core, name));
    return `<div class="group">${fixed}</div>
      <div class="section">主题文件</div>
      ${topics.length ? fileTree(topics, 'memory-file') : '<div class="empty">还没有主题文件</div>'}
      ${addButton('memory-add', '添加主题文件')}`;
  };

  window.panels.skills = () => {
    const rows = bot().defs.skills.map(skill => {
      const key = `skills:${skill.id}`;
      const status = bot().overrides.includes(key) ? '本地覆盖' : bot().links.includes(key) ? '继承' : '';
      return `<button class="row" data-act="skill-open" data-id="${esc(skill.id)}">
        ${icon('puzzle')}<span class="grow" style="overflow-wrap:anywhere">${esc(skill.name)}
        <small>${esc(skill.description || `${Object.keys(skill.files).length} 个文件`)}</small></span>
        ${status ? `<span class="tag">${status}</span>` : ''}${icon('chevron-right')}</button>`;
    }).join('');
    return `${rows ? `<div class="group">${rows}</div>` : '<div class="empty">这个 Bot 还没有 Skill</div>'}
      ${addButton('skill-add', '添加 Skill')}`;
  };

  on('skill-open', button => {
    skillId = button.dataset.id;
    go('skillFiles');
  });

  window.panels.skillFiles = () => {
    const skill = selectedSkill();
    if (!skill) return missing;
    const paths = Object.keys(skill.files).filter(path => path !== entry);
    return `<div class="line"><div class="grow" style="overflow-wrap:anywhere"><strong>${esc(skill.name)}</strong>
      <small>${esc(skill.description)}</small></div><button class="secondary" data-act="skill-edit">编辑</button></div>
      <div class="group">${fileRow('skill-file', entry, entry, '使用说明')}</div>
      <div class="section">脚本与配套文件</div>
      ${paths.length ? fileTree(paths, 'skill-file') : '<div class="empty">还没有配套文件</div>'}
      ${addButton('skill-file-add', '添加文件')}
      <button class="quiet danger" data-act="skill-delete">删除 Skill</button>`;
  };

  function skillForm(skill) {
    const list = bot().defs.skills;
    modal(skill ? '编辑 Skill' : '添加 Skill', `
      <label class="field"><span>名称</span><input required name="skillName" value="${esc(skill?.name || '')}"></label>
      <label class="field"><span>描述</span><textarea name="description" style="height:72px">${esc(skill?.description || '')}</textarea></label>
      ${skill ? '' : '<label class="field"><span>SKILL.md</span><textarea required name="content" placeholder="何时使用、如何执行"></textarea></label>'}`,
    form => {
      const data = new FormData(form);
      const name = data.get('skillName').trim();
      const description = data.get('description').trim();
      if (!name) return warn('请输入名称');
      if (list.some(s => s !== skill && s.name.toLowerCase() === name.toLowerCase())) return warn('已有同名 Skill');
      if (!skill) {
        list.push({ id: uid(), name, description, files: { [entry]: data.get('content') } });
      } else if (skill.name !== name || skill.description !== description) {
        markOverride(`skills:${skill.id}`);
        Object.assign(skill, { name, description });
      }
    }, skill ? '保存' : '添加');
  }

  on('skill-add', () => skillForm());
  on('skill-edit', () => skillForm(selectedSkill()));
  on('skill-delete', () => {
    const skill = selectedSkill();
    const list = bot().defs.skills;
    confirmDelete('删除 Skill？', '将同时删除说明、脚本和配套文件。', () => {
      markOverride(`skills:${skill.id}`);
      list.splice(list.indexOf(skill), 1);
      back();
    });
  });

  function warn(message) {
    toast(message);
    return false;
  }

  function editFile(path, skill) {
    const memory = bot().memory;
    const record = !skill && memory.find(f => f.name === path);
    const exists = skill ? Object.hasOwn(skill.files, path) : !!record;
    const fixed = skill ? path === entry : Object.hasOwn(core, path);
    const content = exists ? (skill ? skill.files[path] : record.content) : '';
    const title = fixed ? (skill ? entry : core[path]) : exists ? '编辑文件' : skill ? '添加文件' : '添加主题文件';
    const canDelete = exists && !(skill && fixed);
    modal(title, `
      ${fixed ? (skill ? '' : `<span class="muted">${esc(path)}</span>`) : `
        <label class="field"><span>文件路径</span><input name="path" required value="${esc(path)}" placeholder="${skill ? 'scripts/main.js' : '项目/运行记录.md'}"></label>`}
      <label class="field"><span>内容</span><textarea class="editor" name="content" spellcheck="false">${esc(content)}</textarea></label>
      ${canDelete ? '<button type="button" class="quiet danger" id="deleteBotFile">删除文件</button>' : ''}`,
    form => {
      const data = new FormData(form);
      let next = fixed ? path : data.get('path').trim().replaceAll('\\', '/');
      if (next.split('/').some(p => !p.trim() || p === '.' || p === '..') || next.includes(':')) {
        return warn('请填写相对路径和文件名');
      }
      if (!skill && !/\.md$/i.test(next)) next += '.md';
      if (!fixed) {
        const names = skill ? Object.keys(skill.files) : memory.map(f => f.name);
        const key = next.toLowerCase();
        const reserved = skill ? [entry] : Object.keys(core);
        if ([...names.filter(n => n !== path), ...reserved].some(n => {
          const other = n.toLowerCase();
          return key === other || key.startsWith(other + '/') || other.startsWith(key + '/');
        })) return warn('文件路径冲突，请换个名称');
      }
      const text = data.get('content');
      if (exists && path === next && text === content) return;
      if (skill) {
        markOverride(`skills:${skill.id}`);
        if (path !== next) delete skill.files[path];
        skill.files = { ...skill.files, [next]: text };
      } else if (record) {
        Object.assign(record, { name: next, content: text });
      } else {
        memory.push({ id: uid(), name: next, content: text });
      }
    });
    if (canDelete) $('#deleteBotFile').onclick = () => {
      confirmDelete('删除文件？', skill ? '该文件将从 Skill 中移除。' : '该文件将从当前 Bot 的记忆中移除。', () => {
        if (skill) {
          markOverride(`skills:${skill.id}`);
          delete skill.files[path];
        } else memory.splice(memory.indexOf(record), 1);
      });
    };
  }

  on('memory-file', button => editFile(button.dataset.path));
  on('memory-add', () => editFile(''));
  on('skill-file', button => editFile(button.dataset.path, selectedSkill()));
  on('skill-file-add', () => editFile('', selectedSkill()));

  const mcpCommand = server => [server.command, ...(server.args || [])].join(' ');

  window.panels.mcp = () => {
    const rows = bot().defs.mcp.map(server => {
      const key = `mcp:${server.id}`;
      const status = bot().overrides.includes(key) ? '本地覆盖' : bot().links.includes(key) ? '继承' : '';
      return `<div class="row">
        ${icon('plug')}<span class="grow" style="overflow-wrap:anywhere">${esc(server.name)}
        <small>${esc(mcpCommand(server))}</small></span>
        ${server.enabled === false ? '<span class="tag">已停用</span>' : ''}${status ? `<span class="tag">${status}</span>` : ''}</div>`;
    }).join('');
    return rows ? `<div class="group">${rows}</div>` : '<div class="empty">这个 Bot 还没有 MCP</div>';
  };
})();
