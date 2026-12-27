/** 网关不依赖应用包，也不向外请求字体、图片或脚本。与主界面共享外观偏好。 */
export const gatewayHead = `<script>
(() => {
  const root=document.documentElement, key='personal.assistant.theme';
  try{if(localStorage.getItem(key)==='dark')root.dataset.theme='dark'}catch{}
  document.addEventListener('DOMContentLoaded',()=>{
    const btn=document.getElementById('switch-theme');
    const name=()=>{btn.title=root.dataset.theme==='dark'?'切至温润米白':'切至深邃暗黑';btn.setAttribute('aria-label',btn.title)};
    name();
    btn.onclick=()=>{
      root.dataset.theme=root.dataset.theme==='dark'?'light':'dark';
      name();
      try{localStorage.setItem(key,root.dataset.theme)}catch{}
      if(matchMedia('(prefers-reduced-motion: reduce)').matches)return;
      document.querySelector('.theme-reflection')?.remove();
      const mirror=document.createElement('i');
      mirror.setAttribute('aria-hidden','true');
      mirror.className='theme-reflection';
      document.body.append(mirror);
      setTimeout(()=>mirror.remove(),540);
    };
  });
})();
</script>`

export const themeControl = `<button type="button" id="switch-theme" aria-label="切换主题">
<svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" stroke-width="1.75" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
<path class="moon" d="M20.9 13.3A9 9 0 0 1 10.7 3.1 9 9 0 1 0 20.9 13.3Z"/>
<g class="sun"><circle cx="12" cy="12" r="4"/><path d="M12 1.5v2m0 17v2M1.5 12h2m17 0h2M4.5 4.5 6 6m12 12 1.5 1.5M4.5 19.5 6 18m12-12 1.5-1.5"/></g>
</svg></button>`

export const gatewayStyle = `
*{box-sizing:border-box}
:root{
  color-scheme:light;
  --bg:#faf9f5;--ink:#24211f;--muted:#6c6257;--warm:#965010;--faint:#f7f3ec;
  --paper:#fffefa;--card:#fffefbef;--line:#2823111e;--field:#fff;--edge:#dcd6ce;
  --primary:#282420;--button-text:#fffefa;--ring:#e8a74e;--glint:#f3c980;
  --error:#a22f24;--alert:#fdf0eb;--soft:#e7c67b4f;--violet:#dddaf97a;
  --stars:#c9923b;--shade:0 26px 75px -26px #75421738,0 3px 10px -4px #512b150c;
}
:root[data-theme=dark]{
  color-scheme:dark;
  --bg:#111112;--ink:#f8f3ed;--muted:#c0b6ad;--warm:#ffcb88;--faint:#292725;
  --paper:#1e1d1c;--card:#1d1c1af2;--line:#fff6e31f;--field:#242321;--edge:#514a44;
  --primary:#f6f0e8;--button-text:#271e17;--ring:#edb878;--glint:#c88531;
  --error:#ffaea5;--alert:#421f20;--soft:#b071283f;--violet:#8373da26;
  --stars:#e5b468;--shade:0 30px 90px -20px #0009;
}
body{margin:0;min-height:100vh;min-height:100svh;color:var(--ink);font:15px/1.65 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;
  background:radial-gradient(ellipse 60% 65% at 36% 47%,var(--soft),transparent),radial-gradient(ellipse 50% 70% at 76% 30%,var(--violet),transparent),var(--bg);
  -webkit-font-smoothing:antialiased;overflow-wrap:anywhere}
button,input{font:inherit;color:inherit}
button{display:inline-flex;align-items:center;justify-content:center;gap:8px;cursor:pointer;border:1px solid transparent;border-radius:13px;font-weight:550;
  background:var(--primary);color:var(--button-text);min-height:42px;padding:8px 16px;-webkit-tap-highlight-color:transparent}
button:disabled{cursor:not-allowed;opacity:.62}
button:focus-visible,a:focus-visible{outline:2px solid var(--warm);outline-offset:3px}
button:hover:enabled{filter:brightness(1.14);box-shadow:0 4px 12px -5px #321b1044}
a{color:var(--warm);text-decoration:underline;text-underline-offset:4px}
label{display:block;color:var(--ink);font-size:13px;font-weight:540;margin:16px 0 6px}
input{width:100%;min-width:0;min-height:46px;padding:9px 13px;font-size:16px;background:var(--field);border:1px solid var(--edge);border-radius:12px}
input:focus{outline:none;border-color:var(--warm);box-shadow:0 0 0 4px var(--soft)}
input:read-only{background:var(--faint);color:var(--muted)}
#switch-theme{background:var(--card);border:1px solid var(--line);color:var(--muted);width:42px;padding:0;border-radius:50%;position:absolute;top:22px;right:clamp(16px,3vw,46px);z-index:2}
.sun,[data-theme=dark] .moon{display:none}
[data-theme=dark] .sun{display:block}
h1,h2{line-height:1.38;margin:0 0 6px;font-weight:640;letter-spacing:-.025em;text-wrap:balance}
h1{font-size:26px}h2{font-size:20px}
.s,.err{color:var(--muted);font-size:13px;margin:0}
.err{color:var(--error)}
.err:not(:empty){padding:9px 12px;background:var(--alert);border-radius:10px;margin:13px 0 0}
.card{background:var(--card);border:1px solid var(--line);box-shadow:var(--shade);border-radius:28px;padding:30px}
@media(prefers-reduced-motion:no-preference){
  input{transition:border-color .2s,box-shadow .24s}
  button{transition:box-shadow .2s,opacity .2s,filter .2s,scale .34s cubic-bezier(.2,1.8,.35,1)}
  button:enabled:active{scale:.97 .93;transition-duration:65ms}
  .card{animation:unfold .36s cubic-bezier(.2,.8,.22,1) backwards;transform-origin:50% 20%}
  .err:not(:empty){animation:reveal .21s ease-out backwards}
  @keyframes unfold{from{opacity:.25;transform:perspective(1000px) rotateX(-6deg) translateY(10px)}}
  @keyframes reveal{from{opacity:0;translate:0 -4px}}
}
/* 两片镜面从中线分开。底下是真实控件，期间仍能点击、输入或滚动。 */
@media (prefers-reduced-motion: no-preference) {
  .theme-reflection {
    display: block;
    pointer-events: none;
    position: fixed;
    z-index: 2147483000;
    inset: 0;
    overflow: hidden;
  }
  .theme-reflection::before, .theme-reflection::after {
    content: "";
    position: absolute;
    inset: 0 50% 0 0;
    background: linear-gradient(105deg, transparent 34%, #fff5 46%, #fff9 49%, transparent 55%) 0 / 260% 100%;
    -webkit-backdrop-filter: invert(96%) hue-rotate(180deg) saturate(.8);
    backdrop-filter: invert(96%) hue-rotate(180deg) saturate(.8);
    animation: mirror-left .47s cubic-bezier(.44,0,.26,1) both;
  }
  .theme-reflection::after {
    inset: 0 0 0 50%;
    background-image: linear-gradient(75deg, transparent 45%, #fff9 51%, #fff5 54%, transparent 66%);
    animation-name: mirror-right;
  }
  @keyframes mirror-left {
    from { clip-path: inset(0); background-position: 8% 50%; }
    to { clip-path: inset(0 100% 0 0); background-position: 88% 50%; }
  }
  @keyframes mirror-right {
    from { clip-path: inset(0); background-position: 92% 50%; }
    to { clip-path: inset(0 0 0 100%); background-position: 12% 50%; }
  }
}

@media(max-width:520px){
  #switch-theme{top:12px}
  .card{padding:24px 20px;border-radius:22px}
  h1{font-size:23px}
}
@media(forced-colors:active){button,input{border:1px solid ButtonText}input:focus{outline:2px solid Highlight}}
`

