const clock=()=>new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});
function renderChat(){const b=bot();document.body.classList.toggle('noBot',!b);$('#who').hidden=!b;
 if(!b){$('#messages').innerHTML=`<div class="empty stack"><span>还没有 Bot</span><div><button class="primary" data-act="new">${icon('plus')}新建 Bot</button></div></div>`;return}
 $('#who').innerHTML=avatarHTML(b)+`<span class="cut">${esc(b.name)}</span>`;$('#prompt').placeholder=`给 ${b.name} 发消息`;
 const list=b.messages;$('#messages').innerHTML=list.length?`<div class="stamp">${list[0].time.includes(':')?'今天 ':''}${esc(list[0].time)}</div>`+list.map((m,i)=>`<article data-index="${i}" class="${m.out?'out':''}" title="${esc(m.time)}">
 ${m.text?`<div class="bubble">${esc(m.text)}</div>`:''}
 ${m.images?`<div class="gallery">${m.images.map((url,j)=>`<button data-act="zoom" data-id="${j}"><img src="${esc(url)}" alt="图片 ${j+1}"></button>`).join('')}</div>`:''}
 ${(m.files||[]).map(f=>`<a class="row file" href="${esc(f.url)}" download="${esc(f.name)}">${icon('file-text')}<span class="grow">${esc(f.name)}</span>${icon('download')}</a>`).join('')}
 ${m.question?`<div class="question">${esc(m.question)}${m.answered?'':`<div class="line wrap">${m.choices.map(c=>`<button class="secondary choice" data-act="choice">${esc(c)}</button>`).join('')}</div>`}</div>`:''}
 ${m.liked?'<button data-act="react" class="tag">👍</button>':''}<div class="tools">${m.text?`<button class="ib" title="复制" data-act="copy">${icon('copy')}</button>`:''}<button class="ib" title="赞" data-act="react">${icon('thumbs-up')}</button></div></article>`).join(''):'<div class="empty">还没有消息，发条消息吧</div>';icons()}
const message=x=>bot().messages[x.closest('article').dataset.index];
on('react',x=>{const m=message(x);m.liked=!m.liked;renderChat()});on('copy',async x=>{try{await navigator.clipboard.writeText(message(x).text);toast('已复制')}catch{toast('复制失败，请手动选择文字')}});
let photos=[],position=0;function step(n){position=(position+n+photos.length)%photos.length;$('#viewer img').src=$('#viewer a').href=photos[position];$('#counter').textContent=`${position+1} / ${photos.length}`;$('#viewer').querySelectorAll(':scope > button').forEach(x=>x.hidden=photos.length===1)}
on('zoom',x=>{photos=message(x).images;position=+x.dataset.id;step(0);$('#viewer').showModal()});on('prev',()=>step(-1));on('next',()=>step(1));
const promptBox=$('#prompt');function fit(){promptBox.style.height='auto';promptBox.style.height=promptBox.scrollHeight+'px';$('#send').disabled=!promptBox.value.trim()}
promptBox.oninput=()=>{fit();bot().draft=promptBox.value};promptBox.onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&(document.body.dataset.send!=='ctrl'||e.ctrlKey||e.metaKey)){e.preventDefault();send()}};
function send(choice){const b=bot(),text=choice||promptBox.value.trim();if(!text)return;
 if(!choice){b.draft=promptBox.value='';fit()}
 b.messages.push({out:true,text,time:clock()});renderList();renderChat();$('#log').scrollTop=$('#log').scrollHeight;
 const reply=choice?`好，按「${choice}」来。我会把交通和休息时间也算进去。`:'收到，我会按你刚才说的继续。';const m={text:'',time:clock()};
 setTimeout(()=>{b.messages.push(m);const t=setInterval(()=>{m.text=reply.slice(0,m.text.length+2);if(b===bot()){const log=$('#log'),follow=log.scrollHeight-log.clientHeight-log.scrollTop<60;renderChat();if(follow)log.scrollTop=log.scrollHeight}else b.unread=true;if(m.text===reply){clearInterval(t);renderList()}},55)},350)}
on('send',()=>send());on('choice',x=>{message(x).answered=true;send(x.textContent)});
function searchChat(){modal('搜索对话','<input type="search" id="query" placeholder="关键词或文件名"><div id="hits" class="group"></div>');const q=$('#query');q.focus();q.oninput=()=>{$('#hits').innerHTML=bot().messages.map((m,i)=>{const txt=[m.text,m.question,...(m.files||[]).map(f=>f.name)].filter(Boolean).join(' ');return txt.toLowerCase().includes(q.value.trim().toLowerCase())?`<button class="row" data-act="jump" data-id="${i}"><span class="grow cut">${esc(txt||'[图片]')}</span><small>${esc(m.time)}</small></button>`:''}).join('')||'<div class="empty">没有匹配消息，换个关键词</div>';icons()};q.oninput()}
on('search',searchChat);on('jump',x=>{closeModal();const a=$(`article[data-index="${x.dataset.id}"]`);a.scrollIntoView({block:'center'});a.animate([{background:'#afa1ff52'},{background:'transparent'}],1500)});
function attach(files){if(!files.length)return;modal('发送给 '+bot().name,files.map(f=>`<div class="line">${icon('file')}${esc(f.name)}</div>`).join(''),()=>{const m={out:true,time:clock(),files:[]};for(const f of files){const url=URL.createObjectURL(f);if(f.type.startsWith('image/'))(m.images??=[]).push(url);else m.files.push({name:f.name,url})}bot().messages.push(m);requestAnimationFrame(()=>$('#log').scrollTop=$('#log').scrollHeight)},'发送')}
for(const act of ['attach','image'])on(act,()=>{const file=$('#attachments');file.accept=act==='image'?'image/*':'';file.value='';file.click()});$('#attachments').onchange=e=>attach([...e.target.files]);promptBox.onpaste=e=>{if(e.clipboardData.files.length){e.preventDefault();attach([...e.clipboardData.files])}};
