(()=>{
Object.assign(panelTitles,{inherit:'继承关系',transfer:'导入与导出'});
const LISTS=['models','workers','skills'];
window.markOverride=key=>{const b=bot();if(b?.parentId&&!b.overrides.includes(key))b.overrides.push(key)};
const clone=v=>structuredClone(v);
function byId(id){return allBots().find(b=>b.id===id)}
function descendants(b){const out=[];const walk=p=>allBots().filter(c=>c.parentId===p.id).forEach(c=>{out.push(c);walk(c)});walk(b);return out}
function syncOne(b,seen=new Set()){const p=byId(b.parentId);if(!p||seen.has(b.id))return;seen.add(b.id);syncOne(p,seen);
 for(const k of ['soul','rules'])if(!b.overrides.includes(k))b.defs[k]=p.defs[k];
 for(const kind of LISTS){const own=b.defs[kind],res=[];
  for(const item of p.defs[kind]){const key=kind+':'+item.id;if(!b.overrides.includes(key))res.push(clone(item));else{const mine=own.find(i=>i.id===item.id);if(mine)res.push(mine)}}
  for(const item of own)if(!p.defs[kind].some(i=>i.id===item.id))res.push(item);
  b.defs[kind]=res}}
window.syncInheritance=()=>{for(const b of allBots())if(b.parentId&&!byId(b.parentId))b.parentId='';for(const b of allBots())syncOne(b)};
function addBot(b){bots().push(b);selectBot(b.id);toast('已创建 '+b.name)}
window.newBotDialog=()=>{const list=bots();modal('新建 Bot',input('名称','name','','text',true)+select('方式','mode',[['blank','空白'],['copy','复制现有 Bot'],['inherit','继承现有 Bot']],'blank')+(list.length?select('来源','source',list.map(b=>[b.id,b.name]),bot()?.id||list[0].id):''),form=>{
 const {name,mode,source}=Object.fromEntries(new FormData(form)),src=list.find(b=>b.id===source),b=makeBot(name.trim());
 if(mode!=='blank'&&src){Object.assign(b,{color:src.color,shape:src.shape,role:src.role});if(mode==='copy'){b.defs=clone(src.defs);b.memory=clone(src.memory);b.routines=clone(src.routines);b.heartbeat=clone(src.heartbeat)}else b.parentId=src.id}
 addBot(b)},'创建');const src=$('#modalBody select[name=source]')?.closest('.field');if(src){const sync=()=>src.hidden=$('#modalBody select[name=mode]').value==='blank';$('#modalBody').oninput=sync;sync()}};
const names={soul:'身份',rules:'工作规则',models:'模型',workers:'Worker',skills:'Skill'};
function overrideLabel(b,key){const [kind,id]=key.split(':');if(!id)return names[kind];const item=b.defs[kind].find(i=>i.id===id);return names[kind]+' · '+(item?.name||'已删除')}
panels.inherit=()=>{const b=bot(),blocked=new Set([b.id,...descendants(b).map(x=>x.id)]);
 return select('继承自','parent',[['','独立'],...bots().filter(x=>!blocked.has(x.id)).map(x=>[x.id,x.name])],b.parentId)+`<button class="primary" data-act="save-inherit">保存</button>`+(b.parentId?`<div class="section">已覆盖</div>`+(b.overrides.length?`<div class="group">${b.overrides.map(k=>`<div class="row"><span class="grow">${esc(overrideLabel(b,k))}</span><button class="quiet" data-act="reset-override" data-id="${esc(k)}">恢复继承</button></div>`).join('')}</div>`:`<div class="empty">全部跟随上级</div>`):'')};
on('save-inherit',()=>{const b=bot(),v=$('#panelBody select[name=parent]').value;if(v!==b.parentId){b.parentId=v;b.overrides=[];if(v)for(const k of LISTS)b.defs[k]=[]}refresh();toast('已保存')});
on('reset-override',x=>{const b=bot(),k=x.dataset.id;b.overrides=b.overrides.filter(o=>o!==k);const [kind,id]=k.split(':');if(id)b.defs[kind]=b.defs[kind].filter(i=>i.id!==id);refresh()});
panels.transfer=()=>`<div class="group"><button class="row" data-act="export-bot">${icon('download')}<span class="grow">导出 ${esc(bot().name)}<small>不包含 API Key 和聊天记录</small></span></button><button class="row" data-act="import-bot">${icon('upload')}<span class="grow">导入 Bot<small>.json 文件</small></span></button></div><input hidden type="file" id="importFile" accept=".json,application/json">`;
on('export-bot',()=>{const b=bot(),data=clone({name:b.name,role:b.role,color:b.color,shape:b.shape,avatar:b.avatar,defs:b.defs,memory:b.memory,routines:b.routines,heartbeat:b.heartbeat});data.defs.models.forEach(m=>m.key='');const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));a.download=b.name+'.sbot.json';a.click();URL.revokeObjectURL(a.href)});
on('import-bot',()=>{const f=$('#importFile');f.value='';f.onchange=async()=>{try{const d=JSON.parse(await f.files[0].text()),b=makeBot(d.name||'导入的 Bot');for(const k of ['role','color','shape','avatar'])if(d[k])b[k]=d[k];Object.assign(b.defs,d.defs||{});for(const k of ['memory','routines'])if(Array.isArray(d[k]))b[k]=d[k];if(d.heartbeat)b.heartbeat=d.heartbeat;addBot(b)}catch{toast('文件格式不正确')}};f.click()});
on('delete-bot',()=>{const b=bot(),kids=allBots().filter(c=>c.parentId===b.id);confirmDelete('删除 Bot？',`将删除「${b.name}」及其记忆、Routine 和聊天记录${kids.length?`，${kids.map(k=>k.name).join('、')} 将改为独立`:''}。`,()=>{syncInheritance();for(const k of kids){k.parentId='';k.overrides=[]}const list=bots(),i=list.indexOf(b);list.splice(i,1);selectBot(list[Math.min(i,list.length-1)]?.id||'')})});
})();
