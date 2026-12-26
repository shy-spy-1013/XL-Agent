
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch)
}

const STYLE = `
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
background:#f7f7f5;color:#1f2328;font:15px/1.6 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif;padding:16px}
.card{width:min(380px,100%);background:#fff;border:1px solid #e4e7ec;border-radius:14px;padding:28px}
h1{margin:0 0 4px;font-size:20px}p.s{margin:0 0 18px;color:#667085;font-size:13px}
label{display:block;font-size:13px;color:#667085;margin:12px 0 4px}
input{width:100%;padding:10px 11px;border:1px solid #e4e7ec;border-radius:8px;font-size:15px}
input:focus{outline:2px solid #fed7aa;border-color:#c2410c}
button{width:100%;margin-top:18px;border:0;border-radius:8px;padding:10px 14px;font-size:15px;cursor:pointer;background:#c2410c;color:#fff}
button:disabled{opacity:.5}
.err{display:none;margin-top:12px;padding:8px 10px;background:#fef3f2;color:#b42318;border-radius:8px;font-size:13px}
.logo{width:38px;height:38px;border-radius:11px;overflow:hidden;margin-bottom:14px;display:block;box-shadow:0 4px 12px -4px rgba(28,25,23,.25)}
.logo svg{width:100%;height:100%;display:block}
`

const LOGO_SVG = `<svg viewBox="0 0 64 64" fill="none" aria-hidden="true" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="xl-login-bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#2C2723"/><stop offset="100%" stop-color="#1C1917"/></linearGradient><linearGradient id="xl-login-amber" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#FBBF24"/><stop offset="100%" stop-color="#EA8A1A"/></linearGradient></defs><rect width="64" height="64" fill="url(#xl-login-bg)"/><path d="M 16 40.5 C 14 34 21 25.5 33 21.5 C 39.5 19.3 45.5 19 49 20.5" stroke="rgba(250,249,245,0.42)" stroke-width="3.4" stroke-linecap="round"/><path d="M 50.5 23.5 C 53.5 29.5 46 39 33 43.8 C 24 47.2 16 46 14 41.5" stroke="#FAF9F5" stroke-width="4.8" stroke-linecap="round"/><circle cx="31.5" cy="31.5" r="9.2" fill="url(#xl-login-amber)"/><circle cx="48.5" cy="19.5" r="3.4" fill="#FAF9F5"/></svg>`

function page(title: string, body: string, script = ''): string {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">
<link rel="icon" type="image/png" href="/icons/icon-192.png"><link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
<title>${escapeHtml(title)}</title><style>${STYLE}</style></head>
<body><main class="card">${body}</main>${script === '' ? '' : `<script>${script}</script>`}</body></html>`
}

/** 表单 → JSON POST；成功跳转 `redirect`，失败显示人话。 */
function formScript(action: string): string {
  return `
const form=document.querySelector('form'),err=document.getElementById('err'),btn=form.querySelector('button');
form.addEventListener('submit',async(e)=>{e.preventDefault();err.style.display='none';btn.disabled=true;
const data=Object.fromEntries(new FormData(form).entries());
try{const r=await fetch(${JSON.stringify(action)},{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data),credentials:'same-origin'});
const j=await r.json().catch(()=>({}));if(r.ok&&j.ok){const id=location.pathname==='/login'&&new URLSearchParams(location.search).get('previewFile');
location.assign(j.redirect==='/'&&id&&/^[a-zA-Z0-9_-]{1,128}$/.test(id)?'/?previewFile='+encodeURIComponent(id):j.redirect||'/');return}
err.textContent=j.message||'出了点问题，请稍后再试';err.style.display='block'}catch{err.textContent='网络不通，请稍后再试';err.style.display='block'}
btn.disabled=false});`
}

export function loginPage(input: { setupAvailable?: boolean } = {}): string {
  return page('登录晓灵', `<div class="logo">${LOGO_SVG}</div><h1>登录晓灵</h1><p class="s">用你的用户名和密码登录</p>
<form autocomplete="on"><label for="u">用户名</label><input id="u" name="username" autocomplete="username" required maxlength="20">
<label for="p">密码</label><input id="p" name="password" type="password" autocomplete="current-password" required maxlength="200">
<button type="submit" data-testid="friend-login-submit">登录</button><div class="err" id="err" role="alert" data-testid="friend-login-error"></div></form>
<p class="s" style="margin-top:14px">忘记密码？找邀请你的人发一个「重设密码链接」。</p>${input.setupAvailable === true
    ? '<p class="s"><a href="/setup" data-testid="login-setup-link" style="color:#c2410c">第一次使用？设置管理员账号</a></p>'
    : ''}`, formScript('/login'))
}

/** 管理员首次设账号：旧访问口令确认本人 → 设用户名与密码（至少 10 位）。 */
export function setupPage(): string {
  return page('设置管理员账号', `<div class="logo">${LOGO_SVG}</div><h1>设置你的管理员账号</h1>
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
  return page('改密码', `<div class="logo">${LOGO_SVG}</div><h1>改密码</h1>
<p class="s">改完后，其它设备上的登录会失效，需要用新密码重新登录。</p>
<form autocomplete="off">
<label for="c">当前密码</label><input id="c" name="current" type="password" autocomplete="current-password" required maxlength="200">
<label for="p">新密码（至少 ${String(input.minLength)} 位）</label><input id="p" name="password" type="password" autocomplete="new-password" required minlength="${String(input.minLength)}" maxlength="200">
<label for="p2">再输一次</label><input id="p2" name="password2" type="password" autocomplete="new-password" required minlength="${String(input.minLength)}" maxlength="200">
<button type="submit" data-testid="password-submit">保存</button><div class="err" id="err" role="alert" data-testid="password-error"></div></form>
<p class="s" style="margin-top:14px"><a href="/" style="color:#c2410c">← 返回晓灵</a></p>`, formScript('/account/password'))
}

export function invitePage(input: { label: string; token: string; username: string | null }): string {
  const fixed = input.username !== null
  return page('接受邀请', `<div class="logo">${LOGO_SVG}</div><h1>欢迎，${escapeHtml(input.label)}</h1>
<p class="s">${fixed ? '重新设置你的登录密码。' : '你被邀请使用晓灵——一个会记住你习惯的日常助手。设置登录信息后即可开始。'}</p>
<form autocomplete="off">
<label for="u">用户名（登录用${fixed ? '' : '，之后不能改；小写字母、数字、下划线 3–20 位'}）</label>
<input id="u" name="username" required maxlength="20" ${fixed ? `value="${escapeHtml(input.username!)}" readonly` : 'autocomplete="username"'}>
<label for="p">密码（至少 8 位）</label><input id="p" name="password" type="password" autocomplete="new-password" required minlength="8" maxlength="200">
<label for="p2">再输一次</label><input id="p2" name="password2" type="password" autocomplete="new-password" required minlength="8" maxlength="200">
<button type="submit" data-testid="friend-invite-submit">${fixed ? '保存并进入' : '设置并进入'}</button><div class="err" id="err" role="alert" data-testid="friend-invite-error"></div></form>
<p class="s" style="margin-top:14px">这条链接 7 天内有效，只能用一次。</p>`, formScript(`/invite/${encodeURIComponent(input.token)}`))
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
