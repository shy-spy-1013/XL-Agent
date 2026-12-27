import { gatewayHead, gatewayStyle, themeControl } from './gateway-surface.ts'


export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch)
}

const STYLE = `
${gatewayStyle}
body{display:grid;place-items:center;padding:76px 16px 60px;position:relative;isolation:isolate}
.sky{position:fixed;z-index:-1;inset:0;pointer-events:none;overflow:hidden;display:grid;place-items:center}
.sky:before,.sky:after{content:"";position:absolute;border-radius:50%;width:max(780px,86vw);height:max(340px,41vw);border:1px solid var(--line);transform:rotate(-21deg);
  background:radial-gradient(circle at 87% 16%,var(--stars) 3px,transparent 4px),radial-gradient(circle at 2% 64%,var(--stars) 5px,transparent 6px)}
.sky:after{transform:rotate(19deg);width:max(660px,77vw);height:max(260px,28vw);
  background:radial-gradient(circle at 96% 31%,var(--stars) 4px,transparent 5px),radial-gradient(circle at 25% 7%,var(--stars) 3px,transparent 4px)}
.card{width:min(416px,100%);min-width:0;padding:30px 36px 32px;text-align:center;position:relative}
.s{text-wrap:pretty}
h1+.s{font-size:14px}
form{text-align:left;margin-top:24px}
form + .s{margin-top:19px}
.s + .s{margin-top:8px}
form button{position:relative;width:100%;margin-top:23px;min-height:48px;overflow:hidden}
form button:disabled{cursor:progress}
form button:disabled:before{content:"";width:15px;height:15px;border:2px solid currentColor;border-left-color:transparent;border-radius:50%}
.mascot{display:block;width:176px;height:auto;margin:0 auto 12px;max-width:100%;overflow:visible}
.mascot .orb{filter:drop-shadow(0 6px 7px #3d241d30)}
.mascot .satellite{color:var(--stars)}
[data-theme=dark] .mascot .orb{filter:drop-shadow(0 0 12px #ffc27b33)}
.card:has(#p2) .mascot{width:126px}
.card:has(#p2) form{margin-top:15px}
.card:has(#p2) label{margin-top:10px}
.card:has(#p2){width:min(458px,100%)}
@media(prefers-reduced-motion:no-preference){
  .orb{animation:hover-in 1.15s cubic-bezier(.18,.73,.33,1) both}
  .eyelids{transform-origin:88px 45px;animation:blink 2.6s ease both}
  .satellite{animation:fuse 2.5s cubic-bezier(.4,0,.28,1.25) 2 alternate}
  .card:has([data-testid=friend-waking]) .orb{animation:breathe 1.6s ease-in-out infinite alternate}
  form button:disabled:before{animation:turn .8s linear infinite}
  form button:after{content:"";position:absolute;inset:0;pointer-events:none;background:linear-gradient(105deg,transparent 34%,var(--glint) 50%,transparent 66%);opacity:0}
  form button:enabled:is(:hover,:focus-visible):after{animation:sweep .8s ease-out}
  @keyframes turn{to{transform:rotate(360deg)}}
  @keyframes hover-in{0%{opacity:0;translate:0 9px}62%{translate:0 -3px}100%{opacity:1;translate:0 0}}
  @keyframes breathe{to{translate:0 -6px}}
  @keyframes blink{0%,58%,66%,100%{scale:1}62%{scale:1 .09}}
  @keyframes fuse{0%,16%{translate:0 0}60%,100%{translate:-20px 5px}}
  @keyframes sweep{from{opacity:0;translate:-90% 0}50%{opacity:.32}to{opacity:0;translate:90% 0}}
}
@media(max-width:520px){
  body{padding:68px 14px 40px}
  .card{padding:22px clamp(20px,6vw,30px) 26px}
  .mascot{width:153px}
  .card:has(#p2) .mascot{width:110px}
}
@media(max-height:700px){.mascot{width:115px}.card{padding-block:21px}form{margin-top:16px}body{padding-bottom:20px}}
`

const MASCOT = `<svg class="mascot" viewBox="0 0 176 92" fill="none" aria-hidden="true">
  <defs>
    <radialGradient id="night" cx=".64" cy=".69" r=".82">
      <stop stop-color="#1a1824"/><stop offset=".62" stop-color="#292137"/><stop offset=".87" stop-color="#655e75"/><stop offset="1" stop-color="#eeccb4"/>
    </radialGradient>
    <linearGradient id="rim" x1="0" y1="0" x2=".17" y2="1"><stop stop-color="#ada8f1"/><stop offset=".5" stop-color="#494061"/><stop offset="1" stop-color="#ffc274"/></linearGradient>
    <filter id="soft" x="-120%" y="-120%" width="340%" height="340%"><feGaussianBlur stdDeviation="3.5"/></filter>
    <filter id="fuse" x="-100%" y="-100%" width="320%" height="320%" color-interpolation-filters="sRGB">
      <feGaussianBlur stdDeviation="1.8"/><feColorMatrix values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -10"/>
    </filter>
  </defs>
  <g stroke="var(--stars)" stroke-opacity=".4">
    <ellipse cx="88" cy="46" rx="86" ry="25" transform="rotate(-16 88 46)"/>
    <ellipse cx="88" cy="46" rx="73" ry="22" transform="rotate(18 88 46)"/>
  </g>
  <circle cx="13" cy="76" r="2.6" fill="var(--stars)"/>
  <path d="M31 12q0 7 6 7-6 0-6 7 0-7-6-7 6 0 6-7Z" fill="var(--stars)"/>
  <g filter="url(#fuse)" fill="var(--stars)"><circle cx="141" cy="15" r="5"/><circle class="satellite" cx="160" cy="10" r="3.6"/></g>
  <g class="orb">
    <circle cx="88" cy="45" r="37" fill="url(#night)" stroke="url(#rim)" stroke-width="1.5"/>
    <g class="eyelids">
      <g fill="#ffd8b2" filter="url(#soft)"><circle cx="75" cy="45" r="9"/><circle cx="101" cy="45" r="9"/></g>
      <g fill="#fffaf1"><circle cx="75" cy="45" r="7.4"/><circle cx="101" cy="45" r="7.4"/></g>
    </g>
  </g>
</svg>`

function page(title: string, body: string, script = ''): string {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">
<link rel="icon" type="image/png" href="/icons/icon-192.png"><link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
<title>${escapeHtml(title)}</title>${gatewayHead}<style>${STYLE}</style></head>
<body>${themeControl}<div class="sky" aria-hidden="true"></div><main class="card">${MASCOT}${body}</main>${script === '' ? '' : `<script>${script}</script>`}</body></html>`
}

/** 表单 → JSON POST；成功跳转 `redirect`，失败显示人话。 */
function formScript(action: string): string {
  return `
const form=document.querySelector('form'),err=document.getElementById('err'),btn=form.querySelector('button');
form.addEventListener('submit',async(e)=>{e.preventDefault();if(btn.disabled)return;err.style.display='none';btn.disabled=true;btn.setAttribute('aria-busy','true');
const data=Object.fromEntries(new FormData(form).entries());
try{const r=await fetch(${JSON.stringify(action)},{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data),credentials:'same-origin'});
const j=await r.json().catch(()=>({}));if(r.ok&&j.ok){const id=location.pathname==='/login'&&new URLSearchParams(location.search).get('previewFile');
location.assign(j.redirect==='/'&&id&&/^[a-zA-Z0-9_-]{1,128}$/.test(id)?'/?previewFile='+encodeURIComponent(id):j.redirect||'/');return}
err.textContent=j.message||'出了点问题，请稍后再试';err.style.display='block'}catch{err.textContent='网络不通，请稍后再试';err.style.display='block'}
btn.disabled=false;btn.removeAttribute('aria-busy')});`
}

export function loginPage(input: { setupAvailable?: boolean } = {}): string {
  return page('登录晓灵', `<h1>登录晓灵</h1><p class="s">用你的用户名和密码登录</p>
<form autocomplete="on"><label for="u">用户名</label><input id="u" name="username" autocomplete="username" required maxlength="20">
<label for="p">密码</label><input id="p" name="password" type="password" autocomplete="current-password" required maxlength="200">
<button type="submit" data-testid="friend-login-submit">登录</button><div class="err" id="err" role="alert" data-testid="friend-login-error"></div></form>
<p class="s">忘记密码？找邀请你的人发一个「重设密码链接」。</p>${input.setupAvailable === true
    ? '<p class="s"><a href="/setup" data-testid="login-setup-link">第一次使用？设置管理员账号</a></p>'
    : ''}`, formScript('/login'))
}

/** 管理员首次设账号：旧访问口令确认本人 → 设用户名与密码（至少 10 位）。 */
export function setupPage(): string {
  return page('设置管理员账号', `<h1>设置你的管理员账号</h1>
<p class="s">只在第一次出现。先用旧的访问口令确认是你本人，再设用户名和密码；之后用新账号登录。</p>
<form autocomplete="off">
<label for="c">旧的访问口令</label><input id="c" name="passcode" type="password" autocomplete="current-password" required maxlength="200">
<label for="u">用户名（之后不能改；小写字母、数字、下划线 3–20 位）</label><input id="u" name="username" autocomplete="username" required maxlength="20">
<label for="p">密码（至少 10 位）</label><input id="p" name="password" type="password" autocomplete="new-password" required minlength="10" maxlength="200">
<label for="p2">再输一次</label><input id="p2" name="password2" type="password" autocomplete="new-password" required minlength="10" maxlength="200">
<button type="submit" data-testid="setup-submit">设好并进入</button><div class="err" id="err" role="alert" data-testid="setup-error"></div></form>`, formScript('/setup'))
}

/** 改密码（管理员与朋友共用）。 */
export function passwordPage(input: { minLength: number }): string {
  return page('改密码', `<h1>改密码</h1>
<p class="s">改完后，其它设备上的登录会失效，需要用新密码重新登录。</p>
<form autocomplete="off">
<label for="c">当前密码</label><input id="c" name="current" type="password" autocomplete="current-password" required maxlength="200">
<label for="p">新密码（至少 ${String(input.minLength)} 位）</label><input id="p" name="password" type="password" autocomplete="new-password" required minlength="${String(input.minLength)}" maxlength="200">
<label for="p2">再输一次</label><input id="p2" name="password2" type="password" autocomplete="new-password" required minlength="${String(input.minLength)}" maxlength="200">
<button type="submit" data-testid="password-submit">保存</button><div class="err" id="err" role="alert" data-testid="password-error"></div></form>
<p class="s"><a href="/">← 返回晓灵</a></p>`, formScript('/account/password'))
}

export function invitePage(input: { label: string; token: string; username: string | null }): string {
  const fixed = input.username !== null
  return page('接受邀请', `<h1>欢迎，${escapeHtml(input.label)}</h1>
<p class="s">${fixed ? '重新设置你的登录密码。' : '你被邀请使用晓灵——一个会记住你习惯的日常助手。设置登录信息后即可开始。'}</p>
<form autocomplete="off">
<label for="u">用户名（登录用${fixed ? '' : '，之后不能改；小写字母、数字、下划线 3–20 位'}）</label>
<input id="u" name="username" required maxlength="20" ${fixed ? `value="${escapeHtml(input.username!)}" readonly` : 'autocomplete="username"'}>
<label for="p">密码（至少 8 位）</label><input id="p" name="password" type="password" autocomplete="new-password" required minlength="8" maxlength="200">
<label for="p2">再输一次</label><input id="p2" name="password2" type="password" autocomplete="new-password" required minlength="8" maxlength="200">
<button type="submit" data-testid="friend-invite-submit">${fixed ? '保存并进入' : '设置并进入'}</button><div class="err" id="err" role="alert" data-testid="friend-invite-error"></div></form>
<p class="s">这条链接 7 天内有效，只能用一次。</p>`, formScript(`/invite/${encodeURIComponent(input.token)}`))
}

export function inviteInvalidPage(): string {
  return page('邀请链接已失效', `<h1 data-testid="friend-invite-invalid">这条邀请链接已失效</h1>
<p class="s">可能已经用过、超过 7 天，或被撤回了。请找邀请你的人重新发一条。</p>`)
}

export function disabledPage(): string {
  return page('账号已停用', `<h1 data-testid="friend-disabled">账号已停用</h1>
<p class="s">你的账号暂时停用了，数据仍然保留。如有疑问请联系邀请你的人。</p>`)
}

export function wakingPage(failed: boolean): string {
  return page('正在准备', failed
    ? `<h1>晓灵暂时没能启动</h1><p class="s">请稍后刷新重试；一直不行就告诉邀请你的人。</p>`
    : `<h1 data-testid="friend-waking">正在准备你的晓灵…</h1><p class="s">第一次进来需要几秒钟，页面会自动刷新。</p>`,
  failed ? '' : 'setTimeout(()=>location.reload(),2000)')
}

export function ownerLoginPage(): string {
  return page('朋友管理 · 主人登录', `<h1>朋友管理</h1><p class="s">输入你平时登录用的访问口令</p>
<form><label for="p">访问口令</label><input id="p" name="passcode" type="password" autocomplete="current-password" required maxlength="256">
<button type="submit" data-testid="owner-login-submit">进入</button><div class="err" id="err" role="alert"></div></form>`, formScript('/admin/login'))
}
