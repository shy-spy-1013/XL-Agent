export function adminPage(): string {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">
<title>朋友管理</title><style>
*{box-sizing:border-box}body{margin:0;background:#f7f7f5;color:#1f2328;font:14px/1.6 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif}
main{max-width:980px;margin:0 auto;padding:28px 20px}
h1{margin:0 0 4px;font-size:22px}.s{color:#667085;font-size:13px;margin:0 0 16px}
.bar{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px}
.btn{border:0;border-radius:8px;padding:8px 14px;font-size:14px;cursor:pointer;background:#c2410c;color:#fff}
.btn.ghost{background:#fff;color:#1f2328;border:1px solid #e4e7ec}.btn.danger{background:#fff;color:#b42318;border:1px solid #fecdca}.btn.sm{padding:5px 10px;font-size:13px}
.btn:disabled{opacity:.45;cursor:not-allowed}
.panel{background:#fff;border:1px solid #e4e7ec;border-radius:12px;overflow:auto}
table{width:100%;border-collapse:collapse;font-size:13px;min-width:640px}th,td{text-align:left;padding:11px 12px;border-bottom:1px solid #eef0f3}
th{color:#667085;font-weight:500}tr:last-child td{border-bottom:0}
.tag{display:inline-block;padding:1px 8px;border-radius:99px;font-size:12px}
.ok{background:#ecfdf3;color:#067647}.warn{background:#fffaeb;color:#b54708}.bad{background:#fef3f2;color:#b42318}.gray{background:#f2f4f7;color:#667085}
.acts{display:flex;gap:6px;flex-wrap:wrap}
.empty{padding:44px 20px;text-align:center;color:#667085}
.modal{position:fixed;inset:0;background:#0006;display:none;align-items:center;justify-content:center;padding:16px;z-index:9}.modal.on{display:flex}
.card{width:min(440px,100%);background:#fff;border-radius:14px;padding:24px}.card h2{margin:0 0 4px;font-size:18px}
label{display:block;font-size:13px;color:#667085;margin:12px 0 4px}input{width:100%;padding:9px 11px;border:1px solid #e4e7ec;border-radius:8px;font-size:14px}
.link{font-family:ui-monospace,monospace;font-size:12px;background:#f6f6f4;border:1px dashed #d0d5dd;padding:8px;border-radius:8px;word-break:break-all;margin-top:12px}
.row{display:flex;gap:8px;justify-content:flex-end;margin-top:16px}
.err{margin-top:10px;color:#b42318;font-size:13px}.toast{position:fixed;bottom:18px;left:50%;transform:translateX(-50%);background:#111827;color:#fff;padding:8px 14px;border-radius:8px;font-size:13px;display:none}
</style></head><body><main>
<h1>朋友管理</h1><p class="s">只有你能看到。每位朋友有独立的数据，你看不到他们的对话内容，只看用量与状态。</p>
<div class="bar"><span class="s" style="margin:0" id="summary">正在读取…</span>
<button class="btn" id="inviteBtn" data-testid="admin-invite-open">＋ 邀请朋友</button></div>
<div class="panel" id="panel"><div class="empty">正在读取…</div></div>
<p class="err" id="loadErr" role="alert"></p>
</main>
<div class="modal" id="inviteModal" data-testid="admin-invite-modal"><div class="card">
<h2>邀请朋友</h2><p class="s">生成一条一次性链接，发给对方即可（微信 / 短信都行）。</p>
<div id="inviteForm"><label for="lab">称呼（只给你看）</label><input id="lab" maxlength="20" data-testid="admin-invite-label">
<label for="turns">每月对话轮数（朋友每发一条消息算一轮；留空 = 不限）</label><input id="turns" type="number" min="0" max="100000" step="1" value="100" data-testid="admin-invite-turns">
<label for="cap">每月金额上限（元，兜底防超支；留空 = 不限）</label><input id="cap" type="number" min="0" max="10000" step="1" value="20" data-testid="admin-invite-cap">
<p class="err" id="inviteErr" role="alert"></p>
<div class="row"><button class="btn ghost" data-close>取消</button><button class="btn" id="inviteCreate" data-testid="admin-invite-create">生成链接</button></div></div>
<div id="inviteResult" style="display:none"><div class="link" id="inviteLink" data-testid="admin-invite-link"></div>
<p class="s" style="margin-top:6px">7 天内有效 · 只能用一次</p>
<div class="row"><button class="btn ghost" data-close>关闭</button><button class="btn" id="copyLink">复制链接</button></div></div>
</div></div>
<div class="modal" id="capModal"><div class="card"><h2>调整每月额度</h2><p class="s">立即生效。哪项先用完就先暂停；调高后朋友可马上继续使用。两项至少设一项。</p>
<label for="turnsVal">每月对话轮数（留空 = 不限）</label><input id="turnsVal" type="number" min="0" max="100000" step="1" data-testid="admin-turns-input">
<label for="capVal">每月金额上限（元，留空 = 不限）</label><input id="capVal" type="number" min="0" max="10000" step="1" data-testid="admin-cap-input">
<p class="err" id="capErr" role="alert"></p>
<div class="row"><button class="btn ghost" data-close>取消</button><button class="btn" id="capSave" data-testid="admin-cap-save">保存</button></div></div></div>
<div class="modal" id="delModal" data-testid="admin-delete-modal"><div class="card"><h2 id="delTitle">删除朋友？</h2>
<p class="s" id="delText"></p>
<label for="delConfirm" id="delLabel">输入称呼确认</label><input id="delConfirm" data-testid="admin-delete-confirm">
<p class="err" id="delErr" role="alert"></p>
<div class="row"><button class="btn ghost" data-close>取消</button><button class="btn danger" id="delSave" data-testid="admin-delete-save">永久删除</button></div></div></div>
<div class="toast" id="toast" role="status"></div>
<script>
const $=(id)=>document.getElementById(id);let capTarget=null;let delTarget=null;
const STATUS={active:['正常','ok'],invited:['待接受邀请','warn'],disabled:['已停用','gray'],over:['额度用完','bad']};
async function api(path,body){const r=await fetch('/admin/api/'+path,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),credentials:'same-origin'});
const j=await r.json().catch(()=>({}));if(r.status===401){location.assign('/admin/login');throw new Error('未登录')}if(!r.ok||j.ok===false)throw new Error(j.message||'操作没有成功，请稍后再试');return j}
function toast(t){const el=$('toast');el.textContent=t;el.style.display='block';setTimeout(()=>{el.style.display='none'},2200)}
function ago(ms){if(!ms)return '—';const d=Date.now()-ms;if(d<60e3)return '刚刚';if(d<3600e3)return Math.floor(d/60e3)+' 分钟前';if(d<86400e3)return Math.floor(d/3600e3)+' 小时前';return Math.floor(d/86400e3)+' 天前'}
function cell(text){const td=document.createElement('td');td.textContent=text;return td}
function button(text,testid,fn){const b=document.createElement('button');b.className='btn ghost sm';b.textContent=text;b.dataset.testid=testid;b.setAttribute('data-testid',testid);b.onclick=async()=>{b.disabled=true;try{await fn()}catch(e){toast(e.message)}b.disabled=false};return b}
async function load(){try{const j=await api('friends');render(j)}catch(e){$('loadErr').textContent=e.message}}
function render(j){const left=j.maxFriends-j.seats;$('summary').textContent='本月朋友合计 ¥'+j.totalSpentCny.toFixed(2)+' · 还可邀请 '+left+' 人（上限 '+j.maxFriends+'）';
$('inviteBtn').disabled=left<=0;$('inviteBtn').title=left<=0?'已满 '+j.maxFriends+' 人，先停用或撤回再邀请':'';
const panel=$('panel');panel.textContent='';
if(j.friends.length===0){const e=document.createElement('div');e.className='empty';e.setAttribute('data-testid','admin-empty');
e.innerHTML='还没有邀请朋友。<br>邀请后，对方会得到一个只属于自己的晓灵，用你的模型额度，数据和你完全分开。<br><br>';
const b=document.createElement('button');b.className='btn';b.textContent='＋ 邀请第一位朋友';b.onclick=openInvite;e.appendChild(b);panel.appendChild(e);return}
const t=document.createElement('table');t.innerHTML='<thead><tr><th>朋友</th><th>状态</th><th>本月轮数</th><th>本月金额</th><th>最近使用</th><th></th></tr></thead>';const tb=document.createElement('tbody');
for(const f of j.friends){const tr=document.createElement('tr');tr.setAttribute('data-testid','admin-friend-row');tr.dataset.label=f.label;
const name=cell(f.label);if(f.username){const s=document.createElement('div');s.className='s';s.style.margin='0';s.textContent='@'+f.username;name.appendChild(s)}tr.appendChild(name);
const over=(f.capCny!==null&&f.spentCny>=f.capCny)||(f.capTurns!==null&&f.usedTurns>=f.capTurns);const key=f.status==='active'&&over?'over':f.status;const st=document.createElement('td');const tag=document.createElement('span');tag.className='tag '+STATUS[key][1];tag.textContent=STATUS[key][0];tag.setAttribute('data-testid','admin-friend-status');st.appendChild(tag);
if(f.engine==='failed'){const w=document.createElement('div');w.className='err';w.style.margin='2px 0 0';w.textContent='晓灵启动失败，会自动重试';st.appendChild(w)}tr.appendChild(st);
const turnsText=f.status==='invited'?'—':f.usedTurns+' / '+(f.capTurns===null?'不限':f.capTurns+' 轮');const moneyText=f.status==='invited'?'—':'¥'+f.spentCny.toFixed(2)+' / '+(f.capCny===null?'不限':'¥'+f.capCny);
const tc=cell(turnsText);tc.setAttribute('data-testid','admin-friend-turns');tr.appendChild(tc);tr.appendChild(cell(moneyText));tr.appendChild(cell(ago(f.lastSeenAt)));
const acts=document.createElement('td');const box=document.createElement('div');box.className='acts';
if(f.status==='invited'){box.append(button('重发链接','admin-reissue',async()=>{const r=await api('friends/'+f.id+'/reissue',{});showLink(r.inviteUrl)}),button('撤回','admin-revoke',async()=>{await api('friends/'+f.id+'/revoke',{});toast('已撤回邀请');load()}))}
else{box.append(button('改额度','admin-cap',async()=>{capTarget=f;$('capVal').value=f.capCny===null?'':f.capCny;$('turnsVal').value=f.capTurns===null?'':f.capTurns;$('capErr').textContent='';$('capModal').classList.add('on')}));
if(f.status==='active')box.append(button('重设密码链接','admin-reissue',async()=>{const r=await api('friends/'+f.id+'/reissue',{});showLink(r.inviteUrl)}),button('停用','admin-disable',async()=>{await api('friends/'+f.id+'/disable',{});toast('已停用');load()}));
else{box.append(button('恢复','admin-enable',async()=>{await api('friends/'+f.id+'/enable',{});toast('已恢复');load()}));
const del=button('删除','admin-delete',async()=>{delTarget=f;$('delTitle').textContent='删除'+f.label+'？';$('delText').textContent='会删除'+f.label+'的全部对话、记忆和文件。删除后先保留 7 天备份（找你可恢复），7 天后彻底清除、无法恢复。';$('delLabel').textContent='输入「'+f.label+'」确认';$('delConfirm').value='';$('delErr').textContent='';$('delModal').classList.add('on')});del.className='btn danger sm';box.append(del)}}
acts.appendChild(box);tr.appendChild(acts);tb.appendChild(tr)}t.appendChild(tb);panel.appendChild(t)}
function openInvite(){$('inviteForm').style.display='block';$('inviteResult').style.display='none';$('lab').value='';$('inviteErr').textContent='';$('inviteModal').classList.add('on');$('lab').focus()}
function showLink(url){$('inviteForm').style.display='none';$('inviteResult').style.display='block';$('inviteLink').textContent=url;$('inviteModal').classList.add('on')}
$('inviteBtn').onclick=openInvite;
$('inviteCreate').onclick=async()=>{$('inviteErr').textContent='';try{const r=await api('invite',{label:$('lab').value,capCny:$('cap').value,capTurns:$('turns').value});showLink(r.inviteUrl);load()}catch(e){$('inviteErr').textContent=e.message}};
$('copyLink').onclick=async()=>{try{await navigator.clipboard.writeText($('inviteLink').textContent);toast('已复制')}catch{toast('复制失败，请手动选中复制')}};
$('capSave').onclick=async()=>{$('capErr').textContent='';try{await api('friends/'+capTarget.id+'/cap',{capCny:$('capVal').value,capTurns:$('turnsVal').value});$('capModal').classList.remove('on');toast('额度已更新');load()}catch(e){$('capErr').textContent=e.message}};
$('delSave').onclick=async()=>{$('delErr').textContent='';try{await api('friends/'+delTarget.id+'/delete',{confirm:$('delConfirm').value});$('delModal').classList.remove('on');toast('已删除（7 天内可找回）');load()}catch(e){$('delErr').textContent=e.message}};
document.querySelectorAll('[data-close]').forEach((b)=>b.onclick=()=>b.closest('.modal').classList.remove('on'));
document.addEventListener('keydown',(e)=>{if(e.key==='Escape')document.querySelectorAll('.modal.on').forEach((m)=>m.classList.remove('on'))});
load();setInterval(load,30000);
</script></body></html>`
}
