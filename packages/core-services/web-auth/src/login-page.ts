import { createHash } from 'node:crypto'


export const ALLOWED_LOGIN_REDIRECT_HASHES = Object.freeze(['#/workbench', '#/assistant'] as const)

/** 仅允许白名单 hash 透传回首页，其余一律回 '/'，防止开放跳转。 */
export function resolveLoginRedirect(hash: string): string {
  return hash === '#/workbench' || hash === '#/assistant' ? `/${hash}` : '/'
}

const PAGE_SCRIPT = `
(function(){
  var form=document.getElementById('login-form');
  var input=document.getElementById('passcode');
  var toggle=document.getElementById('toggle');
  var submit=document.getElementById('submit');
  var error=document.getElementById('error');
  var busy=false;
  function resolveRedirect(hash){
    return hash==='#/workbench'||hash==='#/assistant'?'/'+hash:'/';
  }
  function showError(message){
    error.textContent=message;
    error.hidden=false;
  }
  function clearError(){
    error.textContent='';
    error.hidden=true;
  }
  function setBusy(value){
    busy=value;
    submit.disabled=value;
    input.disabled=value;
    submit.textContent=value?'正在登录…':'登录';
  }
  toggle.addEventListener('click',function(){
    var show=input.type==='password';
    input.type=show?'text':'password';
    toggle.textContent=show?'隐藏':'显示';
    toggle.setAttribute('aria-label',show?'隐藏口令':'显示口令');
    input.focus();
  });
  form.addEventListener('submit',function(event){
    event.preventDefault();
    if(busy)return;
    clearError();
    var passcode=input.value;
    if(!passcode){showError('请输入访问口令。');input.focus();return;}
    setBusy(true);
    fetch('/api/auth/login',{
      method:'POST',
      headers:{'content-type':'application/json','accept':'application/json'},
      credentials:'same-origin',
      body:JSON.stringify({passcode:passcode})
    }).then(function(response){
      return response.json().catch(function(){return {};}).then(function(body){
        if(response.ok&&body&&body.ok===true){
          window.location.replace(resolveRedirect(window.location.hash));
          return;
        }
        var message=body&&typeof body.message==='string'&&body.message?body.message:'登录没有成功，请稍后重试。';
        showError(message);
        setBusy(false);
        input.focus();
        input.select();
      });
    }).catch(function(){
      showError('网络连接中断了，请检查网络后重试。');
      setBusy(false);
      input.focus();
    });
  });
  try{input.focus();}catch(e){}
})();
`

/**
 * 内联脚本的精确 SHA-256（CSP 只放行这一段哈希，不再使用 `'unsafe-inline'`）。
 *
 * 哈希必须覆盖 `<script>` 与 `</script>` 之间的**原始文本**（含首尾换行），
 * 因此直接对 `PAGE_SCRIPT` 字节求 digest；改脚本时这里自动跟着变。
 */
const PAGE_SCRIPT_HASH = createHash('sha256').update(PAGE_SCRIPT, 'utf8').digest('base64')

/** 登录页统一的强制安全响应头（调用方在 `writeHead` 时展开）。 */
export const LOGIN_PAGE_HEADERS = Object.freeze({
  'cache-control': 'no-store, no-cache, must-revalidate',
  'pragma': 'no-cache',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'content-security-policy': [
    "default-src 'none'",
    `script-src 'sha256-${PAGE_SCRIPT_HASH}'`,
    "style-src 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
} as const)

const PAGE_STYLE = `
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;padding:0}
:root{
  color-scheme:light;--bg:#faf9f5;--surface:#fffefa;--field:#fff;--ink:#24211f;--muted:#6b625b;--border:#dbd5cf;
  --gold:#995412;--wash:#f9e5c9;--lilac:#e9e6fb;--error:#b42318;--alert:#fef3f2
}
:root:has(#night:checked){
  color-scheme:dark;--bg:#111112;--surface:#1c1b1a;--field:#242321;--ink:#f7f1ea;--muted:#c0b6ad;--border:#544d47;
  --gold:#ffcb88;--wash:#38271c;--lilac:#252139;--error:#ffb0a5;--alert:#411f20
}
body{
  min-height:100vh;min-height:100svh;display:grid;place-items:center;padding:68px 16px 42px;color:var(--ink);
  background:radial-gradient(ellipse 54% 65% at 37% 44%,var(--wash),transparent),radial-gradient(ellipse 55% 65% at 78% 28%,var(--lilac),transparent),var(--bg);
  font:15px/1.65 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",system-ui,sans-serif;
  -webkit-font-smoothing:antialiased;
}
main{width:100%;max-width:414px}
.card{
  width:100%;background:var(--surface);border:1px solid #93806835;border-radius:26px;
  padding:32px 34px;box-shadow:0 22px 75px -18px #3a271626;
}
.brand{display:flex;align-items:center;gap:11px;font-size:15px;font-weight:650;color:var(--ink)}
.brand svg{width:40px;height:40px;border-radius:14px;box-shadow:0 5px 12px -4px #20171240}
h1{margin:24px 0 7px;font-size:25px;line-height:1.34;font-weight:640;letter-spacing:-.025em}
.hint{margin:0 0 22px;font-size:14px;color:var(--muted)}
label{display:block;margin:0 0 7px;font-size:13px;font-weight:550}
.field{position:relative;display:flex;align-items:center}
#passcode{
  width:100%;height:48px;padding:0 68px 0 14px;border:1px solid var(--border);border-radius:12px;
  background:var(--field);font-size:16px;color:var(--ink);outline:none
}
#passcode:focus{border-color:var(--gold);box-shadow:0 0 0 4px var(--wash)}
input:disabled{opacity:.65}
button{font:inherit;font-weight:550;cursor:pointer;border:0}
.toggle{position:absolute;right:5px;height:38px;padding:0 12px;border-radius:9px;background:transparent;font-size:13px;color:var(--gold)}
.toggle:hover{background:var(--wash)}
button:focus-visible,.mode:focus-within{outline:2px solid var(--gold);outline-offset:2px}
.error{margin:13px 0 0;padding:10px 13px;border-radius:10px;background:var(--alert);font-size:13px;color:var(--error);overflow-wrap:anywhere}
button.primary{
  width:100%;min-height:47px;margin-top:22px;border-radius:13px;background:var(--ink);color:var(--surface);overflow:hidden;position:relative
}
button.primary:disabled{cursor:progress;opacity:.65}
.foot{margin:18px 0 0;font-size:13px;color:var(--muted);text-align:center;overflow-wrap:anywhere}
.mode{position:absolute;right:clamp(16px,3vw,46px);top:16px;display:none;place-items:center;cursor:pointer;border:1px solid #93806835;background:var(--surface);border-radius:50%;width:42px;height:42px}
@supports selector(:has(*)){.mode{display:grid}}
#night{position:absolute;inset:0;margin:0;width:100%;height:100%;opacity:0;cursor:pointer}
.mode svg{width:18px;height:18px;color:var(--muted)}
.sun,#night:checked + svg .moon{display:none}
#night:checked + svg .sun{display:block}
@media(max-width:400px){
  body{padding:72px 13px 24px}
  .card{padding:25px 21px;border-radius:20px}
  h1{font-size:22px}
}
@media(prefers-reduced-motion:no-preference){
  .card{animation:unfold .34s ease-out both}
  @keyframes unfold{from{transform:perspective(960px) rotateX(-6deg) translateY(8px);opacity:.25}}
  button{transition:scale .32s cubic-bezier(.2,1.62,.35,1),box-shadow .18s,opacity .2s}
  #passcode{transition:box-shadow .22s,border-color .22s}
  button:active:enabled{scale:.97 .94;transition-duration:65ms}
  .primary:hover:enabled{box-shadow:0 6px 16px -7px #36200f66}
  .primary:after{content:"";position:absolute;inset:0;background:linear-gradient(110deg,transparent 32%,#e9b97478 50%,transparent 68%);translate:-100% 0}
  .primary:enabled:is(:hover,:focus-visible):after{translate:100% 0;transition:translate .8s}
  .mode:focus-within:before,.mode:focus-within:after{visibility:visible}
  .mode:before,.mode:after{visibility:hidden;content:"";pointer-events:none;position:fixed;z-index:4;inset:0 50% 0 0;
    backdrop-filter:invert(96%) hue-rotate(180deg);animation:out-left .43s cubic-bezier(.4,0,.2,1) both}
  .mode:after{inset:0 0 0 50%;animation-name:out-right}
  .mode:has(:checked):before{animation-name:in-left}
  .mode:has(:checked):after{animation-name:in-right}
  @keyframes out-left{from{clip-path:inset(0)}to{clip-path:inset(0 100% 0 0)}}
  @keyframes in-left{from{clip-path:inset(0)}to{clip-path:inset(0 100% 0 0)}}
  @keyframes out-right{from{clip-path:inset(0)}to{clip-path:inset(0 0 0 100%)}}
  @keyframes in-right{from{clip-path:inset(0)}to{clip-path:inset(0 0 0 100%)}}
}
@media(forced-colors:active){button,.mode{border:1px solid ButtonText}#passcode:focus{outline:2px solid Highlight}}
`

/** 渲染登录页 HTML。 */
export function renderLoginPage(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="color-scheme" content="light dark">
<title>晓灵 · 访问登录</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
<label class="mode" title="切换当前页明暗">
  <input id="night" type="checkbox" role="switch" aria-label="当前页深色模式">
  <svg viewBox="0 0 24 24" aria-hidden="true" stroke="currentColor" fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
    <path class="moon" d="M20.7 13.5A9 9 0 0 1 10.7 3.1 9 9 0 1 0 20.7 13.5Z"/>
    <g class="sun"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1"/></g>
  </svg>
</label>
<main>
  <section class="card">
    <div class="brand">
      <svg viewBox="0 0 40 40" aria-hidden="true" fill="none">
        <rect width="40" height="40" fill="#26211f"/>
        <ellipse cx="20" cy="20" rx="13" ry="6" transform="rotate(-26 20 20)" stroke="#fcf4ea" stroke-width="1.8"/>
        <circle cx="20" cy="20" r="5.9" fill="#ffc477"/><circle cx="30" cy="12" r="2.1" fill="#fff"/>
      </svg>
      <span>晓灵</span>
    </div>
    <h1>访问登录</h1>
    <p class="hint">请输入访问口令。登录成功后，这台设备在 30 天内无需再次输入。</p>
    <form id="login-form" method="post" action="javascript:void(0)" novalidate>
      <label for="passcode">访问口令</label>
      <div class="field">
        <input id="passcode" name="passcode" type="password" inputmode="text" spellcheck="false"
               autocomplete="current-password" maxlength="256" required aria-describedby="error">
        <button id="toggle" class="toggle" type="button" aria-label="显示口令">显示</button>
      </div>
      <p id="error" class="error" role="alert" hidden></p>
      <button id="submit" class="primary" type="submit">登录</button>
      <noscript>
        <p class="error" role="alert">请启用 JavaScript 后登录。口令不会通过网址提交，也不应出现在浏览器历史或访问日志里。</p>
      </noscript>
    </form>
    <p class="foot">口令只用于本机访问，请勿转发给他人。</p>
  </section>
</main>
<script>${PAGE_SCRIPT}</script>
</body>
</html>`
}
