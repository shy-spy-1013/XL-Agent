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
:root{color-scheme:light}
body{
  min-height:100vh;display:flex;align-items:center;justify-content:center;
  padding:24px 16px;background:#f4f5f7;color:#18181b;
  font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",system-ui,sans-serif;
  -webkit-font-smoothing:antialiased;
}
main{width:100%;max-width:380px}
.card{
  width:100%;background:#ffffff;border:1px solid #e4e4e7;border-radius:18px;
  padding:32px 28px 28px;box-shadow:0 12px 32px rgba(24,24,27,.06);
}
.brand{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;letter-spacing:.08em;color:#71717a}
.brand .dot{width:8px;height:8px;border-radius:9999px;background:#111113}
h1{margin:18px 0 8px;font-size:22px;line-height:1.3;font-weight:650;letter-spacing:.01em}
.hint{margin:0 0 22px;font-size:13px;line-height:1.7;color:#71717a}
label{display:block;margin:0 0 8px;font-size:13px;font-weight:600;color:#3f3f46}
.field{position:relative;display:flex;align-items:center}
input{
  width:100%;height:46px;padding:0 68px 0 14px;border:1px solid #d4d4d8;border-radius:12px;
  background:#fafafa;font-size:15px;color:#18181b;outline:none;transition:border-color .15s,box-shadow .15s,background .15s;
}
input:focus{border-color:#111113;background:#fff;box-shadow:0 0 0 3px rgba(17,17,19,.08)}
input:disabled{opacity:.6}
.toggle{
  position:absolute;right:8px;top:50%;transform:translateY(-50%);
  height:32px;padding:0 10px;border:0;border-radius:8px;background:transparent;
  font-size:12px;font-weight:600;color:#52525b;cursor:pointer;
}
.toggle:hover{background:#f4f4f5;color:#18181b}
.toggle:focus-visible{outline:2px solid #111113;outline-offset:1px}
.error{
  margin:12px 0 0;padding:10px 12px;border-radius:10px;background:#fef2f2;border:1px solid #fecaca;
  font-size:13px;line-height:1.6;color:#b91c1c;overflow-wrap:anywhere;
}
button.primary{
  width:100%;height:46px;margin-top:20px;border:0;border-radius:12px;background:#111113;color:#fff;
  font-size:15px;font-weight:600;cursor:pointer;transition:background .15s,opacity .15s;
}
button.primary:hover{background:#000}
button.primary:focus-visible{outline:2px solid #111113;outline-offset:2px}
button.primary:disabled{cursor:progress;opacity:.65}
.foot{margin:18px 0 0;font-size:12px;line-height:1.6;color:#a1a1aa;text-align:center;overflow-wrap:anywhere}
@media (max-width:400px){
  body{padding:16px 12px}
  .card{padding:26px 20px 22px;border-radius:16px}
  h1{font-size:20px}
}
`

/** 渲染登录页 HTML。 */
export function renderLoginPage(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="color-scheme" content="light">
<title>晓灵 · 访问登录</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
<main>
  <section class="card">
    <div class="brand"><span class="dot" aria-hidden="true"></span><span>晓灵</span></div>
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
