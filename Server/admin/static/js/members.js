/* OwnCord admin panel: Members (the member list, pending registrations, bans,
   recovery credentials and erasure). */

/* ═══ Users ═══ */

/* Registration modes (B4-1): the four values the server accepts. */
const REG_MODES=[['closed','Closed'],['invite','Invite-only'],['approval','Approval'],['open','Open']];
function regModeLabel(m){const f=REG_MODES.find(x=>x[0]===m);return f?f[1]:'Invite-only'}
function regModeOptions(cur){return REG_MODES.map(([v,l])=>'<option value="'+v+'"'+(cur===v?' selected':'')+'>'+l+'</option>').join('')}
async function decideRegistration(id,action,uname){
  if(action==='deny')return openDenyRegistration(id,uname);
  try{await api('POST','/registrations/'+id+'/approve');showToast('Registration approved');renderContent()}
  catch(e){showToast(e.message,'error')}
}

/* Denial is permanent: the row is anonymised and locked for good and the
   username released, so unlike Approve it asks first. The confirmation names
   the applicant, then confirmDenyRegistration sends the same request
   decideRegistration used to. */
function openDenyRegistration(id,uname){
  openModal('<div class="modal-header"><h3>Deny registration</h3><button class="modal-close" aria-label="Close dialog" data-action="closeModal">&times;</button></div>'
    +'<div class="modal-body"><p style="color:var(--text-muted)">Deny the registration of <strong style="color:var(--text-normal)">'+esc(uname)+'</strong>?</p>'
    +'<p style="color:var(--text-muted);margin-top:10px"><strong style="color:var(--text-danger)">This is permanent.</strong> The application is denied for good and the username is released — the person can apply again with a new username, and there is no way to approve this application afterwards.</p></div>'
    +'<div class="modal-footer"><button class="btn btn-ghost" data-action="closeModal">Cancel</button><button class="btn btn-danger" data-action="confirmDenyRegistration" data-args="'+actArgs(id)+'">Deny registration</button></div>');
}

async function confirmDenyRegistration(id){return once('denyRegistration',()=>runDenyRegistration(id))}
async function runDenyRegistration(id){
  try{await api('POST','/registrations/'+id+'/deny');closeModal();showToast('Registration denied');renderContent()}
  catch(e){showToast(e.message,'error')}
}
/* AO-4: the Members page. Three tabs (All, Pending, Banned); search, the role
   filter and the Banned tab are server-side (GET /users?q=&role_id=&banned=1),
   so they narrow every page rather than the fetched one. Each row has one
   visible Manage button and an overflow menu of the moderation actions. */
state.membersTab='all';state.membersQuery='';state.membersRole=0;state.pendingPage=1;
let membersRows={};let membersSearchTimer=null;let membersListSeq=0;
const MORE_ICON='<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>';
const MEMBER_TABS=[['all','All'],['pending','Pending'],['banned','Banned']];

/* Self-protection mirrors the server, which refuses every one of these
   actions on your own account and on anyone at or above your rank
   (ModerationService.requireOutranks). Hiding them is only the affordance;
   role_position comes from the users list. */
function memberGuard(u){
  const me=state.me||{};
  if(u.id===me.id)return'self';
  if(typeof u.role_position!=='number')return'';
  const mine=me.role_position||0;
  return u.role_position>mine?'above':u.role_position===mine?'peer':'';
}
const MEMBER_RANK_TEXT='Their role is at or above yours, so you cannot change their role or moderate them.';
const MEMBER_GUARD_TEXT={self:'This is your account. You cannot change your own role, or ban, force logout or erase yourself.',
  above:MEMBER_RANK_TEXT,peer:MEMBER_RANK_TEXT};
const MEMBER_GUARD_BADGE={self:'You',above:'Outranks you',peer:'Same rank'};

function usersQuery(){
  let q='';
  if(state.membersQuery)q+='&q='+encodeURIComponent(state.membersQuery);
  if(state.membersRole)q+='&role_id='+state.membersRole;
  if(state.membersTab==='banned')q+='&banned=1';
  return q;
}

async function membersRoleList(){
  if(can(PERM.MANAGE_ROLES)){try{const r=await api('GET','/roles');if(Array.isArray(r))state.roleList=r}catch(e){}}
  /* ponytail: without MANAGE_ROLES (GET /roles) the filter offers the seeded
     roles only; a custom role needs a roles read the moderator lacks. */
  return state.roleList&&state.roleList.length?state.roleList:ROLE_CHOICES;
}

async function renderUsers(){
  const seq=++membersListSeq;
  const pendingAllowed=can(PERM.MANAGE_SERVER);
  if(state.membersTab==='pending'&&!pendingAllowed)state.membersTab='all';
  /* Approval-mode applications wait on the Pending tab until someone with
     MANAGE_SERVER decides. The fetch also keeps the nav badge current. */
  let pending=[],pendingErr='';
  if(pendingAllowed){try{pending=await pendingPageRows()}catch(e){pendingErr=(e&&e.message)||'The list could not be loaded.'}}
  const tab=state.membersTab;
  let html='<div class="page-title">Members</div><div class="page-desc">Search, review and moderate the people on this server</div>';
  html+='<div class="member-tabs" role="tablist" aria-label="Member lists">'+MEMBER_TABS.filter(t=>t[0]!=='pending'||pendingAllowed).map(([id,label])=>{
    const sel=tab===id;
    const count=id==='pending'&&state.badges.pending?'<span class="tab-count">'+state.badges.pending+'</span>':'';
    return'<button class="member-tab" role="tab" id="membersTab-'+id+'" aria-selected="'+sel+'" aria-controls="membersPanel" tabindex="'+(sel?0:-1)+'" data-action="setMembersTab" data-args="'+actArgs(id)+'">'+label+count+'</button>';
  }).join('')+'</div>';
  html+='<div role="tabpanel" id="membersPanel" aria-labelledby="membersTab-'+tab+'">';
  if(tab==='pending')html+=pendingHtml(pending,pendingErr);
  else{
    const roles=await membersRoleList();
    html+='<div class="filter-bar members-filter" role="search">'
      +'<label class="sr-only" for="membersSearch">Search members</label>'
      +'<input class="filter-search" id="membersSearch" type="search" maxlength="64" autocomplete="off" spellcheck="false" placeholder="Search by username or nickname" value="'+esc(state.membersQuery)+'" data-input-action="searchMembers">'
      +'<label class="sr-only" for="membersRole">Filter by role</label>'
      +'<select class="filter-select" id="membersRole" data-change-action="filterMembersRole"><option value="0">All roles</option>'
      +roles.map(r=>'<option value="'+r.id+'"'+(state.membersRole===r.id?' selected':'')+'>'+esc(r.name)+'</option>').join('')+'</select></div>';
    const list=await membersListHtml(seq);
    html+='<p class="members-summary" id="membersSummary" role="status">'+esc(list.summary)+'</p><div id="membersList">'+list.html+'</div>';
  }
  html+='</div><div class="member-menu hidden" id="memberMenu" role="menu"></div>';
  return html;
}

/* The queue a page at a time, over-fetched by one row like the member list so
   the next button knows whether there is more. The first page also keeps the
   nav badge and the tab count current (noteBadgeSource). A page emptied by
   the decisions on it steps back one page. */
async function pendingPageRows(){
  const fetchPage=async()=>{const r=await api('GET','/registrations?limit='+(REGISTRATIONS_PAGE+1)+'&offset='+(state.pendingPage-1)*REGISTRATIONS_PAGE);return Array.isArray(r)?r:[]};
  let rows=await fetchPage();
  if(!rows.length&&state.pendingPage>1){state.pendingPage--;rows=await fetchPage()}
  return rows;
}

function pendingHtml(rows,err){
  if(err)return'<div class="section-card"><div class="section-card-body"><p style="color:var(--text-danger)">'+esc(err)+'</p><button class="btn btn-accent" data-action="renderContent">Retry</button></div></div>';
  const hasMore=rows.length>REGISTRATIONS_PAGE;const pending=rows.slice(0,REGISTRATIONS_PAGE);const page=state.pendingPage;
  if(!pending.length)return'<div class="section-card"><div class="section-card-body members-empty">No registrations are waiting for a decision.</div></div>';
  let html='<div class="section-card"><div class="section-card-body no-pad"><table class="tbl"><thead><tr><th scope="col">Applicant</th><th scope="col">Applied</th><th scope="col" class="col-actions">Decision</th></tr></thead><tbody>';
  pending.forEach(p=>{
    html+='<tr><td><strong>'+esc(p.username)+'</strong></td><td>'+fmtLocal(p.created_at)+'</td><td class="col-actions"><div class="act-group member-actions">'
      +'<button class="btn btn-outline member-btn" data-action="decideRegistration" data-args="'+actArgs(p.id,'approve')+'">Approve<span class="sr-only"> '+esc(p.username)+'</span></button>'
      +'<button class="btn btn-outline member-btn danger" data-action="decideRegistration" data-args="'+actArgs(p.id,'deny',p.username)+'">Deny<span class="sr-only"> '+esc(p.username)+'</span></button></div></td></tr>';
  });
  html+='</tbody></table></div></div>';
  if(page===1&&!hasMore)return html;
  return html+'<div class="pagination"><div class="pagination-info">Page '+page+'</div><div class="pagination-btns">'
    +'<button class="page-btn" '+(page<=1?'disabled':'')+' data-action="turnPendingPage" data-args="[-1]" aria-label="Previous page">&lt;</button>'
    +'<button class="page-btn active" aria-current="page">'+page+'</button>'
    +'<button class="page-btn" '+(hasMore?'':'disabled')+' data-action="turnPendingPage" data-args="[1]" aria-label="Next page">&gt;</button></div></div>';
}

/* The table and pager, without the toolbar, so a search keystroke can
   replace just this and keep focus in the search box. Rows are kept only
   while seq is still the latest request, so a late, superseded response
   cannot swap the rows the menus and Manage act on. */
async function membersListHtml(seq){
  const offset=(state.usersPage-1)*PAGE_SIZE;
  /* Fetch one row past the page: a page of exactly PAGE_SIZE rows is
     otherwise indistinguishable from "a full page and nothing after it", and
     the ">" button offered a phantom empty page at every exact multiple.
     Same shape as MessageService.GetMessages (limit+1, hasMore from the
     overflow); limit=51 is inside the server's 1..500 clamp. */
  let rows;
  try{rows=await api('GET','/users?limit='+(PAGE_SIZE+1)+'&offset='+offset+usersQuery())}
  catch(e){return{summary:'',html:'<p class="members-error">'+esc(e.message)+'</p>'}}
  const hasMore=rows.length>PAGE_SIZE;
  const users=rows.slice(0,PAGE_SIZE).map(u=>({...u,id:u.id||u.ID,username:u.Username||u.username||'',role_id:u.role_id||u.RoleID||4}));
  if(seq===membersListSeq){membersRows={};users.forEach(u=>{membersRows[u.id]=u})}
  const filtered=!!(state.membersQuery||state.membersRole);
  const banned=state.membersTab==='banned';
  const noun=banned?'banned member':'member';
  const summary=!users.length&&state.usersPage===1?(filtered?'No '+noun+'s match':banned?'Nobody is banned':'No members yet')
    :users.length+(hasMore?'+':'')+' '+noun+(users.length===1&&!hasMore?'':'s')+(filtered?' match':'')+(state.usersPage>1?' on page '+state.usersPage:'');
  const storage=can(PERM.MANAGE_SERVER);
  let html='<div class="section-card"><div class="section-card-body no-pad"><table class="tbl members-tbl"><thead><tr><th scope="col">Member</th><th scope="col" class="col-role">Role</th><th scope="col">Status</th>'+(storage?'<th scope="col" class="col-storage">Storage</th>':'')+'<th scope="col" class="col-actions"><span class="sr-only">Actions</span></th></tr></thead><tbody>';
  if(!users.length)html+='<tr><td colspan="'+(storage?5:4)+'" class="members-empty">'+esc(summary)+'</td></tr>';
  users.forEach(u=>{html+=memberRowHtml(u,storage)});
  html+='</tbody></table></div></div>';
  if(storage&&users.length)setTimeout(()=>loadMemberStorage(seq,users.map(u=>u.id)),0);
  html+='<div class="pagination"><div class="pagination-info">Page '+state.usersPage+'</div><div class="pagination-btns">';
  html+='<button class="page-btn" '+(state.usersPage<=1?'disabled':'')+' data-action="turnUsersPage" data-args="[-1]" aria-label="Previous page">&lt;</button>';
  html+='<button class="page-btn active" aria-current="page">'+state.usersPage+'</button>';
  html+='<button class="page-btn" '+(hasMore?'':'disabled')+' data-action="turnUsersPage" data-args="[1]" aria-label="Next page">&gt;</button>';
  html+='</div></div>';
  return{summary,html};
}

function memberStatusHtml(u){
  if(!effectiveBan(u)){
    const online=(u.Status||u.status)==='online';
    return'<span class="dot '+(online?'online':'offline')+'"></span>'+(online?'Online':'Offline');
  }
  // The ban reason is collected on ban and stored server-side; showing it
  // here is the only place an admin can read back why someone was banned.
  const reason=u.ban_reason||u.BanReason||'';const exp=u.ban_expires||u.BanExpires;
  return'<span class="badge badge-red">Banned</span>'+(exp?' <span class="member-sub">until '+fmtLocal(exp)+'</span>':'')
    +(reason?'<div class="member-sub">'+esc(reason)+'</div>':'');
}

/* The Storage column: what each member on the page has uploaded and their
   limit, filled in after the table is on screen so the list never waits on it.
   A member with no row has uploaded nothing and follows the server limit. */
let memberStorageRows={};let memberServerQuota=0;
async function loadMemberStorage(seq,ids){
  let r;
  try{r=await api('GET','/storage/members?ids='+ids.join(','))}catch(e){r=null}
  if(seq!==membersListSeq||state.section!=='users')return;
  memberStorageRows={};memberServerQuota=(r&&r.user_quota_bytes)||0;
  ((r&&r.members)||[]).forEach(m=>{memberStorageRows[m.user_id]=m});
  ids.forEach(id=>{const td=document.getElementById('mstore-'+id);if(td)td.innerHTML=r?memberStorageText(id):'<span class="member-sub">unavailable</span>'});
}
function memberLimitBytes(m){
  if(m&&m.quota_mb!==null&&m.quota_mb!==undefined)return m.quota_mb*1048576;
  return memberServerQuota;
}
function memberStorageText(id){
  const m=memberStorageRows[id];const used=(m&&m.bytes_used)||0;const limit=memberLimitBytes(m);
  const own=m&&m.quota_mb!==null&&m.quota_mb!==undefined;
  const of=limit?' of '+fmtBytes(limit):own?' · no limit':'';
  return esc(fmtBytes(used)+of)+(own?' <span class="badge badge-accent" title="This member has their own upload limit">own limit</span>':'');
}

/* Upload limit: the server-wide one, none, or the member's own in MB. */
function openUploadLimit(uid,uname){
  const m=memberStorageRows[uid];const own=m&&m.quota_mb!==null&&m.quota_mb!==undefined;
  const mode=!own?'default':m.quota_mb===0?'none':'custom';
  const opt=(v,label)=>'<label class="check-row"><input type="radio" name="uploadLimitMode" value="'+v+'"'+(mode===v?' checked':'')+'> '+label+'</label>';
  openModal('<div class="modal-header"><h3>Upload limit for '+esc(uname)+'</h3><button class="modal-close" aria-label="Close dialog" data-action="closeModal">&times;</button></div>'
    +'<div class="modal-body"><p style="color:var(--text-muted);margin-bottom:12px">Uploaded so far: '+esc(fmtBytes((m&&m.bytes_used)||0))+'. Files already uploaded stay; the limit applies to new uploads.</p>'
    +opt('default','Use the server limit ('+(memberServerQuota?esc(fmtBytes(memberServerQuota)):'none')+')')
    +opt('none','No limit for this member')
    +opt('custom','Own limit')
    +'<div class="form-group" style="margin-top:8px"><label class="form-label" for="uploadLimitMB">Own limit in MB</label><input class="form-input" id="uploadLimitMB" type="number" min="1" max="10000000" step="1" value="'+(mode==='custom'?m.quota_mb:'')+'"></div></div>'
    +'<div class="modal-footer"><button class="btn btn-ghost" data-action="closeModal">Cancel</button><button class="btn btn-accent" data-action="saveUploadLimit" data-args="'+actArgs(uid)+'">Save</button></div>');
}
async function saveUploadLimit(uid){
  const picked=/** @type {HTMLInputElement|null} */(document.querySelector('input[name="uploadLimitMode"]:checked'));
  const mode=picked?picked.value:'default';
  let quota=null;
  if(mode==='none')quota=0;
  else if(mode==='custom'){
    quota=parseInt(/** @type {HTMLInputElement} */(document.getElementById('uploadLimitMB')).value,10);
    if(!(quota>=1&&quota<=10000000)){showToast('Enter a limit between 1 and 10000000 MB','error');return}
  }
  try{
    const row=await api('PATCH','/users/'+uid+'/upload-limit',{quota_mb:quota});
    memberStorageRows[uid]=row;closeModal();showToast('Upload limit saved');
    const td=document.getElementById('mstore-'+uid);if(td)td.innerHTML=memberStorageText(uid);
  }catch(e){showToast(e.message,'error')}
}

function memberRowHtml(u,storage){
  const guard=memberGuard(u);const items=memberMenuItems(u);
  const name=esc(u.username);
  const more=items.length?'More actions for '+u.username:guard?MEMBER_GUARD_TEXT[guard]:'No other actions available for '+u.username;
  const role=memberChipsHtml(u,null);
  return'<tr><td><div class="member-cell">'+avatarHtml(u.username||'')+'<div><strong>'+name+'</strong>'+(guard?' <span class="badge '+(guard==='self'?'badge-accent':'badge-muted')+'" title="'+esc(MEMBER_GUARD_TEXT[guard])+'">'+MEMBER_GUARD_BADGE[guard]+'</span>':'')+(u.display_name?'<div class="member-sub member-nick">'+esc(u.display_name)+'</div>':'')+'<div class="member-role-inline">'+role+'</div></div></div></td>'
    +'<td class="col-role">'+role+'</td>'
    +'<td>'+memberStatusHtml(u)+'</td>'
    +(storage?'<td class="col-storage member-storage" id="mstore-'+u.id+'"><span class="member-sub">…</span></td>':'')
    +'<td class="col-actions"><div class="act-group member-actions">'
    +'<button class="btn btn-outline member-btn" data-action="openEditUser" data-args="'+actArgs(u.id,u.username,u.role_id)+'">Manage<span class="sr-only"> '+name+'</span></button>'
    +'<button class="act-btn member-more" aria-haspopup="menu" aria-expanded="false" aria-label="'+esc(more)+'" title="'+esc(more)+'"'+(items.length?'':' disabled')+' data-action="toggleMemberMenu" data-args="'+actArgs(u.id)+'">'+MORE_ICON+'</button>'
    +'</div></td></tr>';
}

/* Issue recovery credential: the owner for anyone, or an Issue Recovery holder
   for a member ranked strictly below them. The server enforces the same rank
   rule and refuses the owner as a target; this only decides whether the item is
   offered. */
function canIssueRecoveryTo(u){
  if(isOwner())return true;
  return holds(PERM.ISSUE_RECOVERY)&&typeof u.role_position==='number'&&u.role_position<((state.me&&state.me.role_position)||0);
}

/* The overflow menu's actions, gated like their routes. Erasure (B4-9) is the
   only irreversible action in the panel, so it sits last behind a separator
   rather than beside Force Logout — a slip aimed at a reversible item must not
   be able to reach it. Upload limit is not moderation, so it stays on your own
   row; every other item needs a member ranked below you. */
function memberMenuItems(u){
  const banned=effectiveBan(u);const items=[];
  if(can(PERM.MANAGE_SERVER))items.push(['openUploadLimit','Upload limit',I.upload,[u.id,u.username]]);
  const guard=memberGuard(u);
  if(guard)return guard==='self'?items:[];
  if(can(PERM.KICK_MEMBERS))items.push(['forceLogout','Force logout',I.disconnect,[u.id]]);
  if(canIssueRecoveryTo(u)&&!banned)items.push(['openIssueRecovery','Issue recovery credential',I.lock,[u.id,u.username]]);
  if(can(PERM.BAN_MEMBERS))items.push(banned?['unbanUser','Unban',I.check,[u.id]]:['openBanUser','Ban',I.ban,[u.id,u.username],'danger']);
  if(can(PERM.ERASE_ACCOUNTS))items.push(null,['openEraseUser','Erase account permanently',I.trash,[u.id,u.username],'danger']);
  while(items[0]===null)items.shift();
  return items;
}

let memberMenuBtn=null;
function closeMemberMenu(restoreFocus){
  const menu=document.getElementById('memberMenu');
  if(menu)menu.classList.add('hidden');
  if(memberMenuBtn){memberMenuBtn.setAttribute('aria-expanded','false');if(restoreFocus&&memberMenuBtn.isConnected)memberMenuBtn.focus()}
  memberMenuBtn=null;
}
function toggleMemberMenu(uid){
  const btn=this;const open=memberMenuBtn===btn;
  closeMemberMenu(false);
  const u=membersRows[uid];const menu=document.getElementById('memberMenu');
  if(open||!u||!menu||!(btn instanceof HTMLElement))return;
  menu.innerHTML=memberMenuItems(u).map(it=>it===null?'<div class="member-menu-sep" role="separator"></div>'
    :'<button class="user-menu-item'+(it[4]?' '+it[4]:'')+'" role="menuitem" tabindex="-1" data-action="'+it[0]+'" data-args="'+actArgs(...it[3])+'">'+it[2]+'<span>'+it[1]+'</span></button>').join('');
  menu.setAttribute('aria-label','Actions for '+u.username);
  menu.classList.remove('hidden');
  /* Fixed to the button, so the table's scroll wrapper cannot clip it; it
     opens upward when there is no room below. */
  const r=btn.getBoundingClientRect();const h=menu.offsetHeight,w=menu.offsetWidth;
  menu.style.top=Math.max(8,r.bottom+4+h>window.innerHeight?r.top-4-h:r.bottom+4)+'px';
  menu.style.left=Math.max(8,Math.min(r.right-w,window.innerWidth-w-8))+'px';
  memberMenuBtn=btn;btn.setAttribute('aria-expanded','true');
  const first=menu.querySelector('[role="menuitem"]');if(first instanceof HTMLElement)first.focus();
}
/* Choosing an item closes the menu before the delegated action runs (this
   listener is on the menu, the dispatcher on the document), with focus back
   on the menu button so a dialog it opens returns there. Arrows, Home and End
   move between items; Escape and Tab close it. */
document.addEventListener('click',e=>{
  const t=e.target instanceof Element?e.target:null;
  if(!memberMenuBtn||!t)return;
  if(t.closest('#memberMenu [role="menuitem"]'))closeMemberMenu(true);
  else if(!t.closest('#memberMenu')&&!memberMenuBtn.contains(t))closeMemberMenu(false);
},true);
document.addEventListener('keydown',e=>{
  const t=e.target instanceof Element?e.target:null;
  if(t&&memberMenuBtn&&t.closest('#memberMenu')){
    const items=[...document.querySelectorAll('#memberMenu [role="menuitem"]')];
    const i=items.indexOf(document.activeElement);
    const next={ArrowDown:i+1,ArrowUp:i-1,Home:0,End:items.length-1}[e.key];
    if(next!==undefined){e.preventDefault();const to=items[(next+items.length)%items.length];if(to instanceof HTMLElement)to.focus()}
    else if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closeMemberMenu(true)}
    else if(e.key==='Tab')closeMemberMenu(false);
    return;
  }
  /* Tabs: arrows (and Home/End) move and select, as the ARIA tabs pattern
     describes. */
  if(t&&t.matches('.member-tab')){
    const tabs=[...document.querySelectorAll('.member-tab')];const i=tabs.indexOf(t);
    const next={ArrowRight:i+1,ArrowLeft:i-1,Home:0,End:tabs.length-1}[e.key];
    if(next===undefined)return;
    e.preventDefault();const to=tabs[(next+tabs.length)%tabs.length];if(to instanceof HTMLElement)to.click();
  }
});
window.addEventListener('resize',()=>closeMemberMenu(false));
document.getElementById('content').addEventListener('scroll',()=>closeMemberMenu(false));

/* Re-render the page in place for a tab switch, keeping keyboard focus on the
   chosen tab. */
async function setMembersTab(tab){
  if(tab===state.membersTab&&document.getElementById('membersPanel'))return;
  state.membersTab=tab;state.usersPage=1;state.pendingPage=1;
  const html=await renderUsers();
  if(state.section!=='users'||state.membersTab!==tab)return;
  document.getElementById('content').innerHTML=html;
  document.getElementById('membersTab-'+tab)?.focus();
}

/* Only the list is replaced, so the search box keeps focus. A later request
   supersedes an earlier one still in flight. */
async function refreshMembersList(){
  const seq=++membersListSeq;
  const list=await membersListHtml(seq);
  const el=document.getElementById('membersList');
  if(seq!==membersListSeq||state.section!=='users'||!el)return;
  closeMemberMenu(false);
  el.innerHTML=list.html;
  document.getElementById('membersSummary').textContent=list.summary;
}
function searchMembers(){
  state.membersQuery=this.value.trim();state.usersPage=1;
  clearTimeout(membersSearchTimer);membersSearchTimer=setTimeout(refreshMembersList,250);
}
function filterMembersRole(){state.membersRole=parseInt(this.value,10)||0;state.usersPage=1;refreshMembersList()}

/* Seeded roles with their hierarchy positions — the fallback used only when the
   live list cannot be read. Role CRUD means the real set is whatever /roles
   returns, so assigning a custom role must not depend on this literal. */
const ROLE_CHOICES=[{id:1,name:'Owner',position:100},{id:2,name:'Admin',position:80},{id:3,name:'Moderator',position:60},{id:4,name:'Member',position:40}];

/* WP 6.3g: a member holds one or more roles, top role first (role_ids on the
   users list). Older responses without role_ids fall back to the one role_id.
   Names and colours come from the live role list, then the seeded map. */
function memberRoleIds(u){
  if(Array.isArray(u.role_ids)&&u.role_ids.length)return u.role_ids;
  return[u.role_id||u.RoleID||4];
}
function chipRoleName(rid,fallback){
  const r=roleFromCache(rid);
  if(r)return r.name;
  if(fallback)return fallback;
  return{1:'Owner',2:'Admin',3:'Moderator',4:'Member'}[rid]||('Role '+rid);
}
/* One chip per held role. removeFor is null for the read-only row chips;
   otherwise it is {uid, removable(rid), reason}, and a chip the actor may not
   remove is still shown, without a remove button, with the reason as its title. */
function roleChipHtml(rid,fallback,removeFor){
  const name=chipRoleName(rid,fallback);
  const can=removeFor&&removeFor.removable(rid);
  const title=removeFor&&!can&&removeFor.reason(rid)?' title="'+esc(removeFor.reason(rid))+'"':'';
  return'<span class="role-badge role-chip"'+title+'><span class="role-dot" style="background:'+esc(roleColor(rid))+'"></span><span class="role-chip-name">'+esc(name)+'</span>'
    +(can?'<button type="button" class="chip-remove" aria-label="Remove role '+esc(name)+'" data-action="removeMemberRole" data-args="'+actArgs(removeFor.uid,rid)+'">&times;</button>':'')+'</span>';
}
function memberChipsHtml(u,removeFor){
  const ids=memberRoleIds(u);
  return'<span class="role-chips">'+ids.map(rid=>roleChipHtml(rid,rid===(u.role_id||u.RoleID)?(u.role_name||u.RoleName):'',removeFor)).join('')+'</span>';
}

/* Manage: who the member is, and the role picker when the caller may change
   it. The picker needs every assignable role, not the four seeded ones; GET
   /roles requires MANAGE_ROLES, which is exactly what the picker needs, and a
   failure degrades to the seeded list rather than blocking the edit. Your own
   row and anyone at or above your rank get the reason instead of a picker. */
async function openEditUser(uid,uname,currentRole){
  const u=membersRows[uid]||{id:uid,username:uname,role_id:currentRole};
  const guard=memberGuard(u);
  const head='<div class="modal-header"><h3>Manage '+esc(uname)+'</h3><button class="modal-close" aria-label="Close dialog" data-action="closeModal">&times;</button></div><div class="modal-body">'
    +'<div class="member-card">'+avatarHtml(uname||'')+'<div><div class="member-card-name">'+esc(uname)+'</div>'
    +'<div class="member-card-meta"><span class="role-badge"><span class="role-dot" style="background:'+esc(roleColor(currentRole))+'"></span>'+esc(roleName(currentRole,u.role_name))+'</span> '+memberStatusHtml(u)+'</div></div></div>';
  const done='<div class="modal-footer"><button class="btn btn-ghost" data-action="closeModalAndRefresh">Close</button></div>';
  const nick=memberNicknameHtml(u,uid,!guard&&can(PERM.MANAGE_NICKNAMES));
  if(guard){openModal(head+nick+'<p class="member-note">'+esc(MEMBER_GUARD_TEXT[guard])+'</p></div>'+done);return}
  if(!can(PERM.MANAGE_ROLES)){openModal(head+nick+'<p class="member-note">Changing roles needs the Manage Roles permission. The other actions are in the row’s ⋮ menu.</p></div>'+done);return}
  const myPos=(state.me&&state.me.role_position)||0;
  let roles;
  try{roles=await api('GET','/roles');state.roleList=roles||[]}
  catch(e){roles=ROLE_CHOICES}
  const held=memberRoleIds(u);
  const byId={};roles.forEach(r=>{byId[r.id]=r});
  /* The server refuses to add or remove a role positioned at or above the
     actor's own (and the last role of a member), so those are shown but not
     offered: a chip without its remove button, a role missing from the add list. */
  const assignable=rid=>!!byId[rid]&&byId[rid].position<myPos;
  const removeFor={uid:uid,
    removable:rid=>held.length>1&&assignable(rid),
    reason:rid=>held.length<=1?'':!assignable(rid)?'You cannot remove a role at or above your own rank.':''};
  const opts=roles.filter(r=>assignable(r.id)&&!held.includes(r.id))
    .map(r=>'<option value="'+r.id+'">'+esc(r.name)+'</option>').join('');
  const chipsHtml='<div class="form-group"><div class="form-label">Roles</div><div class="role-chips-edit" id="editRoleChips">'+memberChipsHtml(u,removeFor)+'</div>'
    +(held.length<=1?'<div class="rc-hint">A member must keep at least one role, so this one cannot be removed. Add another first.</div>':'')+'</div>';
  const add=opts
    ?'<div class="form-group"><label class="form-label" for="editRoleSelect">Add a role</label><div style="display:flex;gap:8px"><select class="form-input" id="editRoleSelect" style="appearance:auto">'+opts+'</select><button class="btn btn-accent" data-action="addMemberRole" data-args="'+actArgs(uid)+'">Add</button></div></div>'
    :'<p class="member-note">No other role is below your rank to add.</p>';
  /* The footer's Close refreshes the list behind the dialog, which now shows
     whatever chips changed. */
  openModal(head+nick+chipsHtml+add+'</div><div class="modal-footer"><button class="btn btn-ghost" data-action="closeModalAndRefresh">Close</button></div>');
}

/* WP 6.4d: the nickname (users.display_name) in the Manage drawer. The field is
   offered only when the actor holds MANAGE_NICKNAMES and strictly outranks the
   member (the same memberGuard as the role picker); otherwise the nickname is
   shown read-only. The route re-checks both, and its message is shown inline.
   The 32-rune cap counts code points, as the server does. */
const NICKNAME_MAX_RUNES=32;
function memberNicknameHtml(u,uid,editable){
  const cur=u.display_name||'';
  if(!editable)return'<div class="form-group"><div class="form-label">Nickname</div><div id="memberNickRo">'+(cur?esc(cur):'<span class="rc-hint">No nickname set</span>')+'</div></div>';
  return'<div class="form-group"><label class="form-label" for="memberNickInput">Nickname</label><div style="display:flex;gap:8px">'
    +'<input class="form-input" id="memberNickInput" type="text" autocomplete="off" value="'+esc(cur)+'" placeholder="'+esc(u.username||'')+'">'
    +'<button class="btn btn-accent" id="memberNickSave" data-action="saveMemberNickname" data-args="'+actArgs(uid)+'">Save</button>'
    +'<button class="btn btn-ghost" id="memberNickReset" data-action="resetMemberNickname" data-args="'+actArgs(uid)+'">Reset</button></div>'
    +'<div class="rc-hint" id="memberNickMsg" role="status" aria-live="polite"></div></div>';
}
/* PUT /api/v1/moderation/users/{id}/nickname: an ordinary member-API route, so
   it is called with the panel's token as invites.js does. */
async function memberNicknameApi(uid,name){
  const res=await fetch('/api/v1/moderation/users/'+uid+'/nickname',{method:'PUT',
    headers:{'Authorization':'Bearer '+state.token,'Content-Type':'application/json'},body:JSON.stringify({display_name:name})});
  if(res.status===401){handleSessionExpired();throw new Error('Your session expired — sign in again.')}
  const text=await res.text();
  let data=null;
  if(text){try{data=JSON.parse(text)}catch(e){data=null}}
  if(!res.ok)throw new Error((data&&(data.message||data.error))||text.trim()||res.statusText);
  return data;
}
function setNicknameMsg(text,isError){
  const el=document.getElementById('memberNickMsg');if(!el)return;
  el.textContent=text;el.style.color=isError?'var(--text-danger)':'';
}
async function changeMemberNickname(uid,reset){
  const input=/** @type {HTMLInputElement|null} */(document.getElementById('memberNickInput'));if(!input)return;
  let name=null;
  if(!reset){
    name=input.value.replace(/\s+/g,' ').trim();
    if([...name].length>NICKNAME_MAX_RUNES){setNicknameMsg('A nickname can be at most '+NICKNAME_MAX_RUNES+' characters.',true);return}
    if(name==='')name=null;
  }
  const btns=/** @type {HTMLButtonElement[]} */([...document.querySelectorAll('#memberNickSave,#memberNickReset')]);
  btns.forEach(b=>{b.disabled=true});
  setNicknameMsg('',false);
  let data;
  try{data=await memberNicknameApi(uid,name)}
  catch(e){btns.forEach(b=>{b.disabled=false});setNicknameMsg(e.message,true);return}
  btns.forEach(b=>{b.disabled=false});
  const shown=(data&&data.display_name)||'';
  const u=membersRows[uid];if(u)u.display_name=shown||null;
  input.value=shown;
  state.modalDirty=false;
  markModalStale();
  setNicknameMsg(shown?'Nickname saved':'Nickname reset',false);
}
function saveMemberNickname(uid){return changeMemberNickname(uid,false)}
function resetMemberNickname(uid){return changeMemberNickname(uid,true)}

/* Add or remove one role. The server is the authority (MANAGE_ROLES, outrank,
   below-own-rank, 409 LAST_ROLE): its message is shown as is on a refusal. */
async function changeMemberRole(uid,rid,add){
  /* Lock the dialog's buttons while the request is in flight so a second
     click cannot send it twice; a refusal re-enables them. */
  const btns=/** @type {HTMLButtonElement[]} */([...document.querySelectorAll('#modalInner [data-action="addMemberRole"],#modalInner [data-action="removeMemberRole"]')]);
  btns.forEach(b=>{b.disabled=true});
  try{await api(add?'PUT':'DELETE','/users/'+uid+'/roles/'+rid)}
  catch(e){btns.forEach(b=>{b.disabled=false});showToast(e.message,'error');return}
  const u=membersRows[uid];
  if(u){
    const cur=memberRoleIds(u).filter(x=>x!==rid);
    if(add){
      const pos=x=>{const r=roleFromCache(x);return r?r.position:-1};
      cur.push(rid);cur.sort((a,b)=>pos(b)-pos(a));
    }
    u.role_ids=cur;u.role_id=cur[0];u.role_name=(roleFromCache(cur[0])||{}).name||'';
  }
  showToast(add?'Role added':'Role removed');
  markModalStale();
  await openEditUser(uid,u?u.username:'',u?u.role_id:rid);
}
function addMemberRole(uid){
  const sel=/** @type {HTMLSelectElement|null} */(document.getElementById('editRoleSelect'));if(!sel||!sel.value)return;
  return changeMemberRole(uid,parseInt(sel.value,10),true);
}
function removeMemberRole(uid,rid){return changeMemberRole(uid,rid,false)}

/* Hours, as PATCH /users/{id} takes them (ban_duration_hours, at most a
   year); 0 is a permanent ban. */
const BAN_DURATIONS=[[0,'Permanent'],[1,'1 hour'],[24,'1 day'],[168,'7 days'],[720,'30 days']];
function openBanUser(uid,uname){
  openModal('<div class="modal-header"><h3>Ban User</h3><button class="modal-close" aria-label="Close dialog" data-action="closeModal">&times;</button></div><div class="modal-body"><p style="color:var(--text-muted);margin-bottom:16px">Ban <strong style="color:var(--text-normal)">'+esc(uname)+'</strong> from the server? They are signed out now and can\'t sign in until the ban ends. You can unban them later.</p>'
    +'<div class="form-group"><label class="form-label" for="banDuration">Duration</label><select class="form-input" id="banDuration" style="appearance:auto">'+BAN_DURATIONS.map(([h,l])=>'<option value="'+h+'">'+l+'</option>').join('')+'</select></div>'
    +'<div class="form-group"><label class="form-label" for="banReason">Reason</label><textarea class="form-input form-textarea" id="banReason" placeholder="Reason for ban..."></textarea></div></div><div class="modal-footer"><button class="btn btn-ghost" data-action="closeModal">Cancel</button><button class="btn btn-danger" data-action="confirmBan" data-args="'+actArgs(uid)+'">Ban User</button></div>');
}

function openIssueRecovery(uid,uname){
  openModal('<div class="modal-header"><h3>Issue Recovery Credential</h3><button class="modal-close" aria-label="Close dialog" data-action="closeModal">&times;</button></div><div class="modal-body"><p style="color:var(--text-muted);margin-bottom:12px">Give <strong style="color:var(--text-normal)">'+esc(uname)+'</strong> a one-time credential to get back in. Redeeming it sets a new password, signs out every device and skips two-factor. It works once and expires in 15 minutes. Make sure you know who you are talking to first.</p><div class="form-group"><label class="form-label" for="recoveryVerification">How did you verify them?</label><select class="form-input" id="recoveryVerification"><option value="in_person">In person</option><option value="voice_call">Voice call</option><option value="video_call">Video call</option><option value="trusted_contact">Through a trusted contact</option></select></div></div><div class="modal-footer"><button class="btn btn-ghost" data-action="closeModal">Cancel</button><button class="btn btn-primary" data-action="confirmIssueRecovery" data-args="'+actArgs(uid)+'">Issue credential</button></div>');
}

async function confirmIssueRecovery(uid){return once('issueRecovery',()=>runIssueRecovery(uid))}
async function runIssueRecovery(uid){
  const vsel=document.getElementById('recoveryVerification');
  const verification=vsel instanceof HTMLSelectElement?vsel.value:'';
  try{
    const r=await api('POST','/users/'+uid+'/recovery-credential',{verification});
    const until=r.expires_at?new Date(r.expires_at).toLocaleTimeString():'15 minutes from now';
    openModal('<div class="modal-header"><h3>Recovery Credential</h3><button class="modal-close" aria-label="Close dialog" data-action="closeModal">&times;</button></div><div class="modal-body"><p style="color:var(--text-muted);margin-bottom:12px">Hand this to <strong style="color:var(--text-normal)">'+esc(r.username)+'</strong> over the channel you verified them on. It is shown once and expires at '+esc(until)+'.</p><code style="display:block;font-size:18px;letter-spacing:1px;padding:12px;background:var(--bg-tertiary);border-radius:6px;user-select:all;text-align:center">'+esc(r.credential)+'</code><p style="color:var(--text-muted);font-size:12px;margin-top:10px">They enter it with their username and a new password in the client\u2019s account-recovery form (POST /api/v1/auth/recover). Issuing another one replaces this credential.</p></div><div class="modal-footer"><button class="btn btn-primary" data-action="closeModal">Done</button></div>');
  }catch(e){showToast(e.message,'error')}
}

async function confirmBan(uid){return once('banUser',()=>runBan(uid))}
async function runBan(uid){
  const rbox=document.getElementById('banReason');
  const reason=rbox instanceof HTMLTextAreaElement?rbox.value:'';
  const sel=document.getElementById('banDuration');
  const hours=sel instanceof HTMLSelectElement?parseInt(sel.value,10)||0:0;
  const body=hours>0?{banned:true,ban_reason:reason,ban_duration_hours:hours}:{banned:true,ban_reason:reason};
  try{await api('PATCH','/users/'+uid,body);closeModal();showToast('User banned');renderContent()}catch(e){showToast(e.message,'error')}
}

async function unbanUser(uid){
  try{await api('PATCH','/users/'+uid,{banned:false});showToast('User unbanned');renderContent()}catch(e){showToast(e.message,'error')}
}

/* Account erasure (B4-9) hard-deletes the account and everything
   attributable to it — this is not the anonymising ban path it replaces, and
   no backup taken afterwards brings any of it back. The confirmation names
   what goes and asks for the username to be typed, so the action cannot be
   completed by clicking through. */
function openEraseUser(uid,uname){
  openModal('<div class="modal-header"><h3>Erase Account</h3><button class="modal-close" aria-label="Close dialog" data-action="closeModal">&times;</button></div>'
    +'<div class="modal-body">'
    +'<p style="color:var(--text-muted)">Permanently erase <strong style="color:var(--text-normal)">'+esc(uname)+'</strong>. <strong style="color:var(--text-danger)">This cannot be undone</strong> — nothing erased here can be recovered afterwards.</p>'
    +'<p style="color:var(--text-muted);margin-top:10px">Deleted for good: the account, every message and direct message it sent, its uploads and avatar, its reactions, read state, sessions, API tokens, two-factor secrets and recovery codes, and the invites it created.</p>'
    +'<p style="color:var(--text-muted);font-size:12px;margin-top:8px">Kept: its audit-log entries, with the account no longer named, and any custom emoji it uploaded, reassigned to another admin.</p>'
    +'<div class="form-group" style="margin-top:16px"><label class="form-label" for="eraseConfirm">Type <strong style="color:var(--text-normal)">'+esc(uname)+'</strong> to confirm</label><input class="form-input" id="eraseConfirm" autocomplete="off" autocapitalize="off" spellcheck="false"></div>'
    +'</div>'
    +'<div class="modal-footer"><button class="btn btn-ghost" data-action="closeModal">Cancel</button><button class="btn btn-danger" data-action="confirmEraseUser" data-args="'+actArgs(uid,uname)+'">Erase permanently</button></div>');
}

async function confirmEraseUser(uid,uname){return once('eraseUser',()=>runEraseUser(uid,uname))}
async function runEraseUser(uid,uname){
  const cbox=document.getElementById('eraseConfirm');
  const typed=cbox instanceof HTMLInputElement?cbox.value.trim():'';
  if(typed!==uname){showToast('Type the username exactly to confirm','error');return}
  try{await api('DELETE','/users/'+uid);closeModal();showToast('Account erased permanently');renderContent()}catch(e){showToast(e.message,'error')}
}

async function forceLogout(uid){
  openModal('<div class="modal-header"><h3>Force Logout</h3><button class="modal-close" aria-label="Close dialog" data-action="closeModal">&times;</button></div><div class="modal-body"><p style="color:var(--text-muted)">Terminate all sessions for this user? They can sign back in immediately &mdash; this is not a removal.</p></div><div class="modal-footer"><button class="btn btn-ghost" data-action="closeModal">Cancel</button><button class="btn btn-danger" data-action="confirmForceLogout" data-args="'+actArgs(uid)+'">Force Logout</button></div>');
}

async function confirmForceLogout(uid){
  try{await api('DELETE','/users/'+uid+'/sessions');closeModal();showToast('Forced logout: all sessions terminated');renderContent()}catch(e){showToast(e.message,'error')}
}

Object.assign(ACTIONS,{confirmBan,confirmDenyRegistration,confirmEraseUser,confirmForceLogout,confirmIssueRecovery,decideRegistration,
  forceLogout,openBanUser,openEditUser,openEraseUser,openIssueRecovery,addMemberRole,removeMemberRole,saveMemberNickname,resetMemberNickname,unbanUser,
  setMembersTab,toggleMemberMenu,searchMembers,filterMembersRole,openUploadLimit,saveUploadLimit,
  turnUsersPage(delta){state.usersPage+=delta;renderContent()},
  turnPendingPage(delta){state.pendingPage=Math.max(1,state.pendingPage+delta);renderContent()}});
