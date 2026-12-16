(()=>{
const labels={soul:'身份',rules:'工作规则',models:'模型',workers:'Worker 配置'};Object.assign(panelTitles,labels);
for(const key of ['soul','rules']){
 panels[key]=()=>`<label class="field"><span>${key==='soul'?'SOUL':'AGENTS'}.md</span><textarea id="definition" class="editor">${esc(bot().defs[key])}</textarea></label><button class="primary" data-act="save-def" data-id="${key}">保存</button>`;
}
on('save-def',x=>{const k=x.dataset.id;if(bot().defs[k]!==$('#definition').value){markOverride(k);bot().defs[k]=$('#definition').value;refresh()}back()});
const think=[['off','关闭'],['low','低'],['medium','中'],['high','高']];
for(const kind of ['models','workers']){
 const isModel=kind==='models',title=isModel?'模型':'Worker 配置';
 panels[kind]=()=>{const list=bot().defs[kind];return (list.length?`<div class="group">${list.map((item,i)=>`<button class="row" data-act="edit-${kind}" data-id="${item.id}">${icon(isModel?'cpu':'layers')}<span class="grow">${esc(item.name)}<small>${esc(isModel?item.provider+' · '+item.model:item.description||bot().defs.models.find(m=>m.id===item.modelId)?.name||'跟随主模型')}</small></span>${(isModel?!i:item.isDefault)?`<span class="tag">${isModel?'主模型':'默认'}</span>`:''}${icon('chevron-right')}</button>`).join('')}</div>`:`<div class="empty">暂无${title}</div>`)+`<button class="secondary" data-act="edit-${kind}">${icon('plus')}添加${title}</button>`};
 on('edit-'+kind,x=>{const d=bot().defs,list=d[kind],item=list.find(i=>i.id===x.dataset.id),v=item||{};
 const current=isModel?item===list[0]:item?.isDefault;
 const modelFields=()=>input('提供商','provider',v.provider)+input('API 地址','url',v.url)+input('API Key','key',v.key,'password')+input('模型 ID','model',v.model);
 const workerFields=()=>input('描述','description',v.description)+select('模型','modelId',[['','跟随主模型'],...d.models.map(m=>[m.id,m.name])],v.modelId)+`<div class="section">工具</div><div class="line wrap">${['read','write','edit','bash','grep','find','ls'].map(t=>`<label class="check"><input type="checkbox" name="tools" value="${t}" ${v.tools?.includes(t)?'checked':''}>${t}</label>`).join('')}</div>`;
 modal((item?'编辑':'添加')+title,input('名称','name',v.name,'text',true)+(isModel?modelFields():workerFields())+select('思考等级','thinking',think,v.thinking||(isModel?'low':'medium'))+`<label class="check"><input type="checkbox" name="preferred" ${current||!list.length?'checked disabled':''}>${isModel?'作为主模型':'作为默认配置'}</label>`+(item?`<button class="quiet danger" id="removeConfig">删除${title}</button>`:''),form=>{
 const data=new FormData(form),preferred=current||!list.length||data.has('preferred');data.delete('preferred');const next={id:v.id||uid(),...Object.fromEntries(data)};
 if(!isModel){next.tools=data.getAll('tools');next.isDefault=!!preferred}
 if(item&&Object.keys(next).some(k=>JSON.stringify(next[k])!==JSON.stringify(v[k])))markOverride(kind+':'+item.id);
 if(preferred&&!current&&list.length){const prev=isModel?list[0]:list.find(i=>i.isDefault);if(prev){markOverride(kind+':'+prev.id);if(!isModel)prev.isDefault=false}markOverride(kind+':'+next.id)}
 if(item)list.splice(list.indexOf(item),1,next);else list.push(next);
 if(isModel&&preferred)list.unshift(...list.splice(list.indexOf(next),1));
 });
 if(item)$('#removeConfig').onclick=()=>confirmDelete('删除'+title+'？',`将移除「${item.name}」${isModel?'及其凭据，引用它的 Worker 将跟随主模型':''}。`,()=>{markOverride(kind+':'+item.id);list.splice(list.indexOf(item),1);if(isModel){for(const w of d.workers.filter(w=>w.modelId===item.id)){markOverride('workers:'+w.id);w.modelId=''}}else if(current&&list.length){markOverride('workers:'+list[0].id);list[0].isDefault=true}})
 })
}
})();
