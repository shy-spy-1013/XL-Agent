import { gatewayHead, gatewayStyle, themeControl } from './gateway-surface.ts'

export function adminPage(): string {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">
<title>朋友管理</title>${gatewayHead}<style>
${gatewayStyle}
main{max-width:1140px;margin:0 auto;padding:clamp(36px,7vh,96px) clamp(16px,4.5vw,58px) 40px}
main h1{margin-right:56px}
main h1+.s{font-size:14px;max-width:50em}
.bar{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin:36px 0 15px}
#summary{font-variant-numeric:tabular-nums;color:var(--ink);font-size:14px}
.btn.ghost{background:var(--paper);color:var(--ink);border-color:var(--line)}
.btn.danger{background:var(--alert);color:var(--error);border-color:var(--line)}
button[aria-busy=true]{opacity:.62;cursor:progress}
.btn.sm{min-height:34px;padding:6px 10px;font-size:13px;border-radius:10px}
.btn.ghost:hover:enabled{border-color:var(--ring);background:var(--faint);color:var(--warm)}
.panel{background:var(--card);border:1px solid var(--line);border-radius:21px;box-shadow:var(--shade);overflow:hidden}
table{width:100%;border-collapse:collapse;font-size:13px;font-variant-numeric:tabular-nums}
th,td{text-align:left;padding:16px 12px;border-bottom:1px solid var(--line)}
th{color:var(--muted);background:var(--faint);font-weight:500}
th:first-child,td:first-child{padding-left:21px}
th:last-child,td:last-child{padding-right:20px}
td:first-child{font-weight:600;font-size:15px;max-width:13em}
td:first-child .s{font-weight:400;font-size:12px}
td:last-child{width:32%}
tr:last-child td{border-bottom:0}
tbody tr:hover{background:var(--faint)}
.tag{display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:99px;font-size:12px;white-space:nowrap}
.tag:before{content:"";display:block;width:6px;height:6px;border-radius:50%;background:currentColor}
.ok{background:#ddf3e6;color:#166242}.warn{background:#fff1d6;color:#8d4603}.bad{background:var(--alert);color:var(--error)}.gray{background:var(--faint);color:var(--muted)}
[data-theme=dark] .ok{background:#18382b;color:#9edabb}[data-theme=dark] .warn{background:#432f19;color:#f9cb8d}
.acts{display:flex;gap:7px;flex-wrap:wrap;justify-content:flex-end}
.empty{padding:clamp(40px,9vh,88px) 22px;text-align:center;color:var(--muted);font-size:14px}
.modal{border:0;padding:0;background:none;color:inherit;max-width:calc(100vw - 32px);max-height:calc(100dvh - 32px);overflow:visible;margin:auto;width:460px}
.modal::backdrop{background:#100e0c59;backdrop-filter:blur(5px)}

body:has(.modal[open]){overflow:hidden}
.card{width:min(460px,100%);max-height:calc(100dvh - 32px);overflow:auto;overscroll-behavior:contain;background:var(--paper)}
#capTargetInfo{color:var(--warm);margin-bottom:6px;font-weight:600}
.link{font:13px/1.65 ui-monospace,monospace;background:var(--faint);border:1px dashed var(--edge);padding:14px;border-radius:12px;word-break:break-all;margin-top:15px;user-select:all}
.row{display:flex;gap:9px;justify-content:flex-end;margin-top:22px;flex-wrap:wrap}
.toast{position:fixed;bottom:max(24px,env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);background:var(--primary);color:var(--button-text);padding:11px 19px;border-radius:24px;font-size:14px;display:none;z-index:12;pointer-events:none;max-width:calc(100% - 28px);width:max-content;box-shadow:var(--shade)}
@media(prefers-reduced-motion:no-preference){
  /* 变换放在弹窗本身，子卡片的投影不会撑开滚动宽度。 */
  .modal[open]{animation:unfold .32s cubic-bezier(.2,.8,.22,1) backwards;transform-origin:50% 20%}
  .modal .card{animation:none}
  .toast{animation:island .36s cubic-bezier(.2,.98,.32,1.08) both}
  .panel{animation:reveal .25s ease-out backwards}
  @keyframes island{from{clip-path:inset(10% calc(50% - 16px) round 32px);opacity:.25}to{clip-path:inset(0 round 24px)}}
}
@media(max-width:960px){
  .panel:has(table){background:none;border:0;box-shadow:none;overflow:visible}
  table,tbody{display:block}
  thead{position:absolute;clip-path:inset(50%);height:1px;width:1px;overflow:hidden}
  tbody{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(min(100%,330px),1fr))}
  tbody tr{display:grid;grid-template-columns:minmax(0,1fr) auto;align-content:start;align-items:center;gap:10px 16px;padding:20px;background:var(--card);border:1px solid var(--line);box-shadow:0 8px 32px -20px #43220c26,0 5px 0 -3px var(--edge);border-radius:19px}
  tbody tr:hover{background:var(--card)}
  tr td,tr td:first-child,tr td:last-child{border:0;padding:0;max-width:none;width:auto}
  td:nth-child(2){justify-self:end;max-width:110px}
  td:nth-child(n+3){grid-column:1/-1}
  td:nth-child(n+3):not(:last-child){display:flex;justify-content:space-between;gap:14px;text-align:right}
  td:nth-child(n+3):not(:last-child):before{content:attr(data-label);color:var(--muted);flex:none}
  tr td:last-child{padding-top:12px;border-top:1px solid var(--line)}
  .acts{justify-content:flex-start}
  .btn.sm{min-height:40px;flex:auto}
}
@media(max-width:520px){
  main{padding-top:27px}
  .bar{margin:24px 0 16px}
  #inviteBtn{width:100%}
  .row button{flex:1;padding-inline:10px}
}

</style></head><body>${themeControl}<main>
<h1>朋友管理</h1><p class="s">只有你能看到。每位朋友有独立的数据，你看不到他们的对话内容，只看用量与状态。</p>
<div class="bar"><span class="s" style="margin:0" id="summary">正在读取…</span>
<button class="btn" id="inviteBtn" data-testid="admin-invite-open">＋ 邀请朋友</button></div>
<div class="panel" id="panel"><div class="empty">正在读取…</div></div>
<p class="err" id="loadErr" role="alert"></p>
</main>
<dialog class="modal" aria-labelledby="inviteTitle" id="inviteModal" data-testid="admin-invite-modal"><div class="card">
<h2 id="inviteTitle">邀请朋友</h2><p class="s">生成一条一次性链接，发给对方即可（微信 / 短信都行）。</p>
<div id="inviteForm"><label for="lab">称呼（只给你看）</label><input id="lab" maxlength="20" data-testid="admin-invite-label">
<label for="turns">每月对话轮数（朋友每发一条消息算一轮；留空 = 不限）</label><input id="turns" type="number" min="0" max="100000" step="1" value="100" data-testid="admin-invite-turns">
<label for="cap">每月金额上限（元，兜底防超支；留空 = 不限）</label><input id="cap" type="number" min="0" max="10000" step="1" value="20" data-testid="admin-invite-cap">
<p class="err" id="inviteErr" role="alert"></p>
<div class="row"><button class="btn ghost" data-close>取消</button><button class="btn" id="inviteCreate" data-testid="admin-invite-create">生成链接</button></div></div>
<div id="inviteResult" style="display:none"><div class="link" id="inviteLink" data-testid="admin-invite-link"></div>
<p class="s" style="margin-top:6px">7 天内有效 · 只能用一次</p>
<div class="row"><button class="btn ghost" data-close>关闭</button><button class="btn" id="copyLink">复制链接</button></div></div>
</div></dialog>
<dialog class="modal" aria-labelledby="capTitle" id="capModal"><div class="card"><h2 id="capTitle">调整每月额度</h2><p class="s" id="capTargetInfo" data-testid="admin-cap-target"></p><p class="s">立即生效。哪项先用完就先暂停；调高后朋友可马上继续使用。两项至少设一项。</p>
<label for="turnsVal">每月对话轮数（留空 = 不限）</label><input id="turnsVal" type="number" min="0" max="100000" step="1" data-testid="admin-turns-input">
<label for="capVal">每月金额上限（元，留空 = 不限）</label><input id="capVal" type="number" min="0" max="10000" step="1" data-testid="admin-cap-input">
<p class="err" id="capErr" role="alert"></p>
<div class="row"><button class="btn ghost" data-close>取消</button><button class="btn" id="capSave" data-testid="admin-cap-save">保存</button></div></div></dialog>
<dialog class="modal" aria-labelledby="delTitle" id="delModal" data-testid="admin-delete-modal"><div class="card"><h2 id="delTitle">删除朋友？</h2>
<p class="s" id="delText"></p>
<label for="delConfirm" id="delLabel">输入称呼确认</label><input id="delConfirm" data-testid="admin-delete-confirm">
<p class="err" id="delErr" role="alert"></p>
<div class="row"><button class="btn ghost" data-close>取消</button><button class="btn danger" id="delSave" data-testid="admin-delete-save">永久删除</button></div></div></dialog>
<div class="toast" id="toast" role="status"></div>
<script>
const $=(id)=>document.getElementById(id);let capTarget=null;let delTarget=null;
const STATUS={active:['正常','ok'],invited:['待接受邀请','warn'],disabled:['已停用','gray'],over:['额度用完','bad']};
async function api(path,body){const r=await fetch('/admin/api/'+path,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),credentials:'same-origin'});
const j=await r.json().catch(()=>({}));if(r.status===401){location.assign('/admin/login');throw new Error('未登录')}if(!r.ok||j.ok===false)throw new Error(j.message||'操作没有成功，请稍后再试');return j}
let toastTimer;
function toast(t){
  const el=$('toast');
  (document.querySelector('dialog[open]')||document.body).appendChild(el);
  el.textContent=t;el.style.display='block';
  clearTimeout(toastTimer);toastTimer=setTimeout(()=>{el.style.display='none'},2200)
}
function ago(ms){if(!ms)return '—';const d=Date.now()-ms;if(d<60e3)return '刚刚';if(d<3600e3)return Math.floor(d/60e3)+' 分钟前';if(d<86400e3)return Math.floor(d/3600e3)+' 小时前';return Math.floor(d/86400e3)+' 天前'}
function cell(text){const td=document.createElement('td');td.textContent=text;return td}
function button(text,testid,fn){const b=document.createElement('button');b.className='btn ghost sm';b.textContent=text;b.dataset.testid=testid;b.setAttribute('data-testid',testid);b.onclick=async()=>{
  if(b.getAttribute('aria-busy')==='true')return;
  b.setAttribute('aria-busy','true');
  try{await fn()}catch(e){toast(e.message)}finally{b.removeAttribute('aria-busy')}
};return b}
async function load(){try{const j=await api('friends');$('loadErr').textContent='';render(j)}catch(e){$('loadErr').textContent=e.message}}
function fmtCny(v){if(!Number.isFinite(v)||v<=0)return '¥0.00';if(v<0.01)return '< ¥0.01';return '¥'+v.toFixed(2)}
function render(j){const left=j.maxFriends-j.seats;$('summary').textContent='本月朋友合计 '+fmtCny(j.totalSpentCny)+' · 还可邀请 '+left+' 人（上限 '+j.maxFriends+'）';
$('inviteBtn').disabled=left<=0;$('inviteBtn').title=left<=0?'已满 '+j.maxFriends+' 人，先停用或撤回再邀请':'';
const panel=$('panel');
const previous=document.activeElement;
const oldRow=previous?.closest('[data-friend-id]');
panel.textContent='';
if(j.friends.length===0){const e=document.createElement('div');e.className='empty';e.setAttribute('data-testid','admin-empty');
e.innerHTML='还没有邀请朋友。<br>邀请后，对方会得到一个只属于自己的晓灵，用你的模型额度，数据和你完全分开。<br><br>';
const b=document.createElement('button');b.className='btn';b.textContent='＋ 邀请第一位朋友';b.onclick=openInvite;e.appendChild(b);panel.appendChild(e);return}
const t=document.createElement('table');t.innerHTML='<thead><tr><th>朋友</th><th>状态</th><th>本月轮数</th><th>本月金额</th><th>最近使用</th><th></th></tr></thead>';const tb=document.createElement('tbody');
for(const f of j.friends){const tr=document.createElement('tr');tr.setAttribute('data-testid','admin-friend-row');tr.dataset.label=f.label;tr.dataset.friendId=f.id;
const name=cell(f.label);if(f.username){const s=document.createElement('div');s.className='s';s.style.margin='0';s.textContent='@'+f.username;name.appendChild(s)}tr.appendChild(name);
const over=(f.capCny!==null&&f.spentCny>=f.capCny)||(f.capTurns!==null&&f.usedTurns>=f.capTurns);const key=f.status==='active'&&over?'over':f.status;const st=document.createElement('td');const tag=document.createElement('span');tag.className='tag '+STATUS[key][1];tag.textContent=STATUS[key][0];tag.setAttribute('data-testid','admin-friend-status');st.appendChild(tag);
if(f.engine==='failed'){const w=document.createElement('div');w.className='err';w.style.margin='2px 0 0';w.textContent='晓灵启动失败，会自动重试';st.appendChild(w)}tr.appendChild(st);
const turnsText=f.status==='invited'?'—':f.usedTurns+' / '+(f.capTurns===null?'不限':f.capTurns+' 轮');const moneyText=f.status==='invited'?'—':fmtCny(f.spentCny)+' / '+(f.capCny===null?'不限':'¥'+f.capCny);
const tc=cell(turnsText);tc.setAttribute('data-testid','admin-friend-turns');tr.appendChild(tc);tr.appendChild(cell(moneyText));tr.appendChild(cell(ago(f.lastSeenAt)));
const acts=document.createElement('td');const box=document.createElement('div');box.className='acts';
if(f.status==='invited'){box.append(button('重发链接','admin-reissue',async()=>{const r=await api('friends/'+f.id+'/reissue',{});showLink(r.inviteUrl)}),button('撤回','admin-revoke',async()=>{await api('friends/'+f.id+'/revoke',{});toast('已撤回邀请');load()}))}
else{box.append(button('改额度','admin-cap',async()=>{capTarget=f;$('capTargetInfo').textContent='对象：'+f.label+(f.username?' (@'+f.username+')':'');$('capVal').value=f.capCny===null?'':f.capCny;$('turnsVal').value=f.capTurns===null?'':f.capTurns;$('capErr').textContent='';$('capModal').showModal()}));
if(f.status==='active')box.append(button('重设密码链接','admin-reissue',async()=>{const r=await api('friends/'+f.id+'/reissue',{});showLink(r.inviteUrl)}),button('停用','admin-disable',async()=>{await api('friends/'+f.id+'/disable',{});toast('已停用');load()}));
else{box.append(button('恢复','admin-enable',async()=>{await api('friends/'+f.id+'/enable',{});toast('已恢复');load()}));
const del=button('删除','admin-delete',async()=>{delTarget=f;$('delTitle').textContent='删除'+f.label+'？';$('delText').textContent='会删除'+f.label+'的全部对话、记忆和文件。删除后先保留 7 天备份（找你可恢复），7 天后彻底清除、无法恢复。';$('delLabel').textContent='输入「'+f.label+'」确认';$('delConfirm').value='';$('delErr').textContent='';$('delModal').showModal()});del.className='btn danger sm';box.append(del)}}
acts.appendChild(box);tr.appendChild(acts);
Array.from(tr.cells).forEach((td,index)=>{td.dataset.label=t.tHead.rows[0].cells[index].textContent});
tb.appendChild(tr)}t.appendChild(tb);panel.appendChild(t);
if(oldRow){
  const row=Array.from(tb.rows).find(r=>r.dataset.friendId===oldRow.dataset.friendId);
  const match=row&&Array.from(row.querySelectorAll('button')).find(b=>b.dataset.testid===previous.dataset.testid);
  (match||row?.querySelector('button')||$('inviteBtn')).focus({preventScroll:true})
}}
function openInvite(){$('inviteForm').style.display='block';$('inviteResult').style.display='none';$('lab').value='';$('inviteErr').textContent='';$('inviteModal').showModal();$('lab').focus()}
function showLink(url){$('inviteForm').style.display='none';$('inviteResult').style.display='block';$('inviteLink').textContent=url;if(!$('inviteModal').open)$('inviteModal').showModal();$('copyLink').focus()}
$('inviteBtn').onclick=openInvite;
$('inviteCreate').onclick=async()=>{$('inviteErr').textContent='';try{const r=await api('invite',{label:$('lab').value,capCny:$('cap').value,capTurns:$('turns').value});showLink(r.inviteUrl);load()}catch(e){$('inviteErr').textContent=e.message}};
$('copyLink').onclick=async()=>{try{await navigator.clipboard.writeText($('inviteLink').textContent);toast('已复制')}catch{toast('复制失败，请手动选中复制')}};
$('capSave').onclick=async()=>{$('capErr').textContent='';try{await api('friends/'+capTarget.id+'/cap',{capCny:$('capVal').value,capTurns:$('turnsVal').value});$('capModal').close();toast('额度已更新');load()}catch(e){$('capErr').textContent=e.message}};
$('delSave').onclick=async()=>{$('delErr').textContent='';try{await api('friends/'+delTarget.id+'/delete',{confirm:$('delConfirm').value});$('delModal').close();toast('已删除（7 天内可找回）');load()}catch(e){$('delErr').textContent=e.message}};
document.querySelectorAll('[data-close]').forEach((b)=>b.onclick=()=>b.closest('.modal').close());

// 重读表格会移除唤起弹窗的按钮。弹窗关闭时再恢复轮询刷新。
load();setInterval(()=>{if(!document.querySelector('dialog[open]'))load()},30000);
</script></body></html>`
}
