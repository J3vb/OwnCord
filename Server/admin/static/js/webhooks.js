/* OwnCord admin panel: Webhooks. A webhook lets another program post into one
   text channel by sending a request to a secret URL. The list, create, edit,
   rotate and delete routes are under /admin/api/webhooks (MANAGE_SERVER); the
   picture is uploaded through the ordinary member upload route and named by its
   id. The token is in the answer of create and rotate only, so the URL is
   shown once and never read back. */

const WEBHOOK_NAME_MAX=32;
const WEBHOOK_PICTURE_TYPES=['image/png','image/jpeg','image/webp','image/gif'];

/* The first problem with a name or a picture, or '' when there is none. */
function webhookNameProblem(name){
  if(!name)return'Name is required';
  return Array.from(name).length>WEBHOOK_NAME_MAX?'Name must be at most '+WEBHOOK_NAME_MAX+' characters':'';
}
function webhookPictureProblem(file){
  if(!file)return'';
  return WEBHOOK_PICTURE_TYPES.indexOf(file.type)<0?'Picture must be a PNG, JPEG, WebP or GIF image':'';
}

/* The address a webhook takes posts at, from the path the server answered with. */
function webhookFullUrl(path){return window.location.origin+path}

/* Uploads the chosen picture and returns its id, or '' when none was chosen. */
async function uploadWebhookPicture(file){
  if(!file)return'';
  const fd=new FormData();
  fd.append('file',file);
  /* No explicit Content-Type: the browser must set the multipart boundary. */
  const res=await fetch('/api/v1/uploads',{method:'POST',headers:{'Authorization':'Bearer '+state.token},body:fd});
  if(res.status===401){handleSessionExpired();throw new Error('Your session expired — sign in again.')}
  const text=await res.text();
  let data=null;
  if(text){try{data=JSON.parse(text)}catch(e){data=null}}
  if(!res.ok||!data||!data.id)throw new Error((data&&(data.message||data.error))||text.trim()||'The picture could not be uploaded');
  return String(data.id);
}

/* An edited webhook whose channel is no longer offered (archived) keeps it as the selected choice, so a
   plain rename does not move the webhook into the first listed channel. */
function webhookChannelOptions(channels,selected,w){
  let html='';
  if(w&&!channels.some(function(c){return c.id===w.channel_id})){
    html+='<option value="'+esc(String(w.channel_id))+'" selected>#'+esc(w.channel_name||String(w.channel_id))+' (archived)</option>';
  }
  return html+channels.map(function(c){
    return'<option value="'+esc(String(c.id))+'"'+(c.id===selected?' selected':'')+'>#'+esc(c.name)+'</option>';
  }).join('');
}

/* The create and edit dialogs share their fields; edit also offers removing the picture. */
function webhookFormFields(channels,w){
  const sel=w?w.channel_id:(channels[0]?channels[0].id:0);
  let html='<label class="form-label" for="whName">Name</label><input type="text" id="whName" class="form-input" maxlength="'+WEBHOOK_NAME_MAX+'" value="'+esc(w?w.name:'')+'">';
  html+='<label class="form-label" for="whChannel" style="margin-top:12px">Channel</label><select id="whChannel" class="filter-select">'+webhookChannelOptions(channels,sel,w)+'</select>';
  html+='<label class="form-label" style="margin-top:12px">Picture (optional)</label>'+pickFile('whPicture','image/png,image/jpeg,image/webp,image/gif','Webhook picture');
  if(w&&w.avatar_id)html+='<label class="check-row" style="margin-top:8px"><input type="checkbox" id="whRemovePicture"> Remove the current picture</label>';
  html+='<label class="check-row" style="margin-top:12px"><input type="checkbox" id="whEveryone"'+(w&&w.allow_everyone?' checked':'')+'> Allow @everyone and @here</label>';
  html+='<p class="wiz-hint">Off by default: without it, @everyone and @here in a message are plain text.</p>';
  return html;
}

function webhookFormValues(){
  const nameBox=document.getElementById('whName');
  const chanBox=document.getElementById('whChannel');
  const picBox=document.getElementById('whPicture');
  const everyoneBox=document.getElementById('whEveryone');
  const removeBox=document.getElementById('whRemovePicture');
  return{
    name:(nameBox instanceof HTMLInputElement?nameBox.value:'').trim(),
    channelId:chanBox instanceof HTMLSelectElement?parseInt(chanBox.value,10)||0:0,
    file:picBox instanceof HTMLInputElement&&picBox.files?picBox.files[0]:null,
    everyone:everyoneBox instanceof HTMLInputElement&&everyoneBox.checked,
    removePicture:removeBox instanceof HTMLInputElement&&removeBox.checked
  };
}

async function renderWebhooks(){
  let data;
  try{data=await api('GET','/webhooks')}catch(e){return'<div class="page-title">Webhooks</div><p style="color:var(--text-danger)">'+esc(e.message)+'</p>'}
  const list=data&&Array.isArray(data.webhooks)?data.webhooks:[];
  state.webhookChannels=data&&Array.isArray(data.channels)?data.channels:[];
  state.webhookList=list;
  let html='<div class="page-title">Webhooks</div><div class="page-desc">Let other programs post into a channel by sending a request to a secret address</div>';
  html+='<div style="margin-bottom:16px"><button class="btn btn-accent" data-action="openCreateWebhook">'+I.plus+' Create webhook</button></div>';
  if(!list.length)return html+'<section class="section-card" aria-labelledby="webhook-list-h"><div class="section-card-header"><h3 id="webhook-list-h">Webhooks</h3></div><div class="empty-line">'+I.plugins+'<span>No webhooks yet. Create one above.</span></div></section>';
  html+='<div class="section-card"><div class="section-card-header"><h3>Webhooks ('+list.length+')</h3><button class="btn btn-ghost" data-action="renderContent">'+I.refresh+' Refresh</button></div><div class="section-card-body no-pad">';
  html+='<table class="tbl"><thead><tr><th scope="col">Name</th><th scope="col">Channel</th><th scope="col">Last used</th><th scope="col" class="col-actions"><span class="sr-only">Actions</span></th></tr></thead><tbody>';
  list.forEach(function(w){
    html+='<tr><td>'+esc(w.name)+(w.allow_everyone?' <span class="badge badge-muted" title="May use @everyone and @here">@everyone</span>':'')+'</td>';
    html+='<td>#'+esc(w.channel_name)+'</td>';
    html+='<td>'+(w.last_used_at?fmtLocal(w.last_used_at):'<span style="color:var(--text-muted)">never</span>')+'</td>';
    html+='<td><div class="act-group" style="justify-content:flex-end">';
    html+='<button class="act-btn" title="Edit" aria-label="Edit" data-action="openEditWebhook" data-args="'+actArgs(w.id)+'">'+I.edit+'</button>';
    html+='<button class="act-btn" title="Rotate token" aria-label="Rotate token" data-action="confirmRotateWebhook" data-args="'+actArgs(w.id,w.name)+'">'+I.refresh+'</button>';
    html+='<button class="act-btn danger" title="Delete" aria-label="Delete" data-action="confirmDeleteWebhook" data-args="'+actArgs(w.id,w.name)+'">'+I.trash+'</button>';
    html+='</div></td></tr>';
  });
  html+='</tbody></table></div></div>';
  return html;
}

function openCreateWebhook(){
  const channels=state.webhookChannels||[];
  openModal('<div class="modal-header"><h3>Create webhook</h3><button class="modal-close" aria-label="Close dialog" data-action="closeModal">&times;</button></div><div class="modal-body">'
    +webhookFormFields(channels,null)+(channels.length?'':'<p class="wiz-hint">There is no text channel to post into yet. Create one first.</p>')
    +'</div><div class="modal-footer"><button class="btn btn-ghost" data-action="closeModal">Cancel</button><button class="btn btn-accent" data-action="createWebhook">Create</button></div>');
}

async function createWebhook(){return once('createWebhook',runCreateWebhook)}
async function runCreateWebhook(){
  const v=webhookFormValues();
  const problem=webhookNameProblem(v.name)||webhookPictureProblem(v.file)||(v.channelId?'':'Choose a channel');
  if(problem){showToast(problem,'error');return}
  try{
    const avatarId=await uploadWebhookPicture(v.file);
    const d=await api('POST','/webhooks',{channel_id:v.channelId,name:v.name,avatar_id:avatarId,allow_everyone:v.everyone});
    showWebhookSecretModal('Webhook created',d.webhook.name,d.url_path);
  }catch(e){showToast(e.message,'error')}
}

/* The address carries the secret token. It is shown here once and the server keeps only a hash. */
function showWebhookSecretModal(title,name,urlPath){
  const url=webhookFullUrl(urlPath);
  openModal('<div class="modal-header"><h3>'+esc(title)+'</h3><button class="modal-close" aria-label="Close dialog" data-action="closeModalAndRefresh">&times;</button></div>'
    +'<div class="modal-body"><p style="color:var(--text-muted)">Copy the address for <strong style="color:var(--text-normal)">'+esc(name)+'</strong> now. It is shown only once and cannot be recovered. Anyone who has it can post in the channel, so keep it secret. If it leaks, rotate the token.</p>'
    +'<div class="code-copy"><code>'+esc(url)+'</code><button class="btn btn-ghost" data-action="copyWebhookUrl" data-args="'+actArgs(url)+'">Copy</button></div></div>'
    +'<div class="modal-footer"><button class="btn btn-accent" data-action="closeModalAndRefresh">Done</button></div>');
}
function copyWebhookUrl(url){navigator.clipboard.writeText(url).then(()=>showToast('Copied!','info')).catch(()=>showToast('Copy failed — select the address and copy it manually','warning'))}

function openEditWebhook(id){
  const w=(state.webhookList||[]).find(function(x){return x.id===id});
  if(!w){showToast('That webhook is gone — refresh the list','error');return}
  openModal('<div class="modal-header"><h3>Edit webhook</h3><button class="modal-close" aria-label="Close dialog" data-action="closeModal">&times;</button></div><div class="modal-body">'
    +webhookFormFields(state.webhookChannels||[],w)
    +'</div><div class="modal-footer"><button class="btn btn-ghost" data-action="closeModal">Cancel</button><button class="btn btn-accent" data-action="saveWebhook" data-args="'+actArgs(id)+'">Save</button></div>');
}

async function saveWebhook(id){return once('saveWebhook',function(){return runSaveWebhook(id)})}
async function runSaveWebhook(id){
  const v=webhookFormValues();
  const problem=webhookNameProblem(v.name)||webhookPictureProblem(v.file)||(v.channelId?'':'Choose a channel');
  if(problem){showToast(problem,'error');return}
  try{
    const current=(state.webhookList||[]).find(function(x){return x.id===id});
    const body={name:v.name,allow_everyone:v.everyone};
    if(!current||current.channel_id!==v.channelId)body.channel_id=v.channelId;
    if(v.file)body.avatar_id=await uploadWebhookPicture(v.file);
    else if(v.removePicture)body.avatar_id='';
    await api('PATCH','/webhooks/'+id,body);
    closeModal();
    showToast('Webhook updated');
    renderContent();
  }catch(e){showToast(e.message,'error')}
}

function confirmRotateWebhook(id,name){
  openModal('<div class="modal-header"><h3>Rotate token</h3><button class="modal-close" aria-label="Close dialog" data-action="closeModal">&times;</button></div><div class="modal-body"><p style="color:var(--text-muted)">Give <strong style="color:var(--text-normal)">'+esc(name)+'</strong> a new token? The current address stops working at once, so update whatever posts to it.</p></div><div class="modal-footer"><button class="btn btn-ghost" data-action="closeModal">Cancel</button><button class="btn btn-danger" data-action="rotateWebhook" data-args="'+actArgs(id,name)+'">Rotate</button></div>');
}
async function rotateWebhook(id,name){return once('rotateWebhook',function(){return runRotateWebhook(id,name)})}
async function runRotateWebhook(id,name){
  try{
    const d=await api('POST','/webhooks/'+id+'/rotate');
    showWebhookSecretModal('Token rotated',name,d.url_path);
  }catch(e){showToast(e.message,'error')}
}

function confirmDeleteWebhook(id,name){
  openModal('<div class="modal-header"><h3>Delete webhook</h3><button class="modal-close" aria-label="Close dialog" data-action="closeModal">&times;</button></div><div class="modal-body"><p style="color:var(--text-muted)">Delete <strong style="color:var(--text-normal)">'+esc(name)+'</strong>? Its address stops working at once. Messages it already posted stay in the channel. This cannot be undone.</p></div><div class="modal-footer"><button class="btn btn-ghost" data-action="closeModal">Cancel</button><button class="btn btn-danger" data-action="deleteWebhook" data-args="'+actArgs(id)+'">Delete</button></div>');
}
async function deleteWebhook(id){return once('deleteWebhook',function(){return runDeleteWebhook(id)})}
async function runDeleteWebhook(id){
  try{
    await api('DELETE','/webhooks/'+id);
    closeModal();
    showToast('Webhook deleted');
    renderContent();
  }catch(e){showToast(e.message,'error')}
}

Object.assign(ACTIONS,{confirmDeleteWebhook,confirmRotateWebhook,copyWebhookUrl,createWebhook,deleteWebhook,openCreateWebhook,openEditWebhook,rotateWebhook,saveWebhook});
