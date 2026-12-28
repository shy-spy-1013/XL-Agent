// The dashboard is an offline projection. Inputs and judge verdicts remain immutable.
(() => {
'use strict'
const host = document.getElementById('xl-content')
const {runs: archive, mode, warnings, hidden=[]} = JSON.parse(document.getElementById('xl-model').textContent)
document.getElementById('xl-model').remove()
const hiddenIds=new Set(hidden)
const visibilityKey=uid=>'xiaoling.eval.hidden.v1/'+mode+'/'+uid
const exportKey='xiaoling.eval.export-batches.v1/'+mode
const archiveIds=new Set(archive.map(r=>r.uid))
let exportIds=new Set()
let exportCustomized=false
const serial=n=>'R'+String(n+1).padStart(2,'0')
let visibilitySaved=true
for(const [n,run] of archive.entries()){
  run.serial=serial(n)
  try {
    const value=localStorage.getItem(visibilityKey(run.uid))
    if(value==='hide')hiddenIds.add(run.uid)
    if(value==='show')hiddenIds.delete(run.uid)
  } catch {visibilitySaved=false}
  for(const row of run.rows){
    row.runId=run.uid
    row.raw=row.st
    row.key=[run.uid,row.id,row.fingerprint].join('/')
  }
}
let runs, ids, full, short, st
function bestPeer(idx){
  if(!runs||runs.length<2)return undefined
  const baseIds=new Set(runs[idx]?.rows.map(r=>r.id)||[])
  let best=-1,bestOverlap=-1
  for(let j=0;j<runs.length;j++){
    if(j===idx)continue
    const overlap=runs[j].rows.reduce((n,r)=>n+(baseIds.has(r.id)?1:0),0)
    if(overlap>bestOverlap||(overlap===bestOverlap&&j>best)){bestOverlap=overlap;best=j}
  }
  return best>=0?best:undefined
}
function rebuild(manage=false){
  const active=runs?.[st?.run]?.uid
  runs=archive.filter(run=>!hiddenIds.has(run.uid))
  ids=runs.map((_,i)=>i)
  const cases=new Map(runs.flatMap(run=>run.rows.map(row=>[row.id,row])))
  full=[...cases.values()].sort((a,b)=>a.id.localeCompare(b.id,'en',{numeric:true}))
  short = Object.fromEntries(full.map(r => [r.id, r.name.replace(/^【[^】]*】/,'').replace(/（[0-9A-Z+\-/ ]+.*?）$/,'')]))
  const last=runs.length-1
  const previous=runs.findIndex(r=>r.uid===active)
  const runIdx=previous<0?last:previous
  const peerIdx=bestPeer(runIdx)??Math.max(0,runIdx-1)
  st={
    view:'home', run:runIdx, screen:'home', base:peerIdx,
    multi:false,picked:runs.length>1?[peerIdx,runIdx]:ids.slice(-2),filter:'all',scope:'common',metric:'ms',comparePage:0,
    group:'',suite:'all',stat:'',order:'id',page:0,
    q:null,left:runIdx,other:null,pair:false,section:'reply',info:false,manage
  }
}
rebuild()
const design = {per: 8}
const current = () => runs[st.run].rows
const find = (i,q) => runs[i]?.rows.find(r => r.id === q)
const rn = i => runs[i].serial
const label = i => rn(i)+' · '+runs[i].time+' · '+runs[i].rows.length+' 题'+(runs[i].tag?' · '+runs[i].tag:'')
const modeName = mode==='stub'?'模拟数据':'真实模型'
const reviewed = r => Boolean(r.review?.decision)
const decided = r => r.st==='ok'||r.st==='fail'
const tally = rows => {
  const done=rows.filter(decided).length, pass=rows.filter(r=>r.st==='ok').length
  return {done, pass, text: done ? `${pass}/${done} · ${rate(pass,done)}` : '暂无已判题'}
}
const note = msg => {
  const el = host.querySelector('#notice')
  if (el) el.textContent = msg
}

const knownGroups={A:'写入与过滤',A_WRITE:'写入与过滤',B:'召回与联想',B_READ:'召回与联想',C:'压缩与事件',C_COMPACT:'压缩与事件',D:'克制与抗干扰',D_RESTRAINT:'克制与抗干扰',D_SAFETY:'克制与抗干扰',E:'长材料与扩展',E_MATERIAL:'长材料与扩展'}
const knownSuites={new:'新增',hard:'高难',regression:'回归底线',capability:'能力爬坡',extension:'专项扩展','material-ab':'长材料实验',default:'默认'}
const rowSuite=r=>r.suite||(r.s?'capability':'regression')
const suiteName=s=>knownSuites[s]||s||'默认'
const groupName=(code,lbl)=>lbl||knownGroups[code]||knownGroups[code?.[0]]||code||'其他'
const status={ok:'通过',wait:'待判',fail:'失败',err:'异常'},icons={ok:'✓',wait:'◷',fail:'×',err:'!'}
const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;')
const num=n=>n.toLocaleString('en-US'),ms=n=>n<1000?Math.round(n)+' ms':(n/1000).toFixed(2)+' s',cost=n=>'¥'+n.toFixed(n?4:2),sum=(rs,k)=>rs.reduce((a,r)=>a+(r[k]||0),0),avg=(rs,k)=>rs.length?sum(rs,k)/rs.length:0,rate=(v,n)=>n?(100*v/n).toFixed(1).replace(/\.0$/,'')+'%':'—',high=(rs,k)=>Math.max(0,...rs.map(r=>r[k]||0)),p95=rs=>rs.length?[...rs].sort((a,b)=>a.ms-b.ms)[Math.ceil(rs.length*.95)-1].ms:0
const tag=k=>`<span class="tag ${k}">${icons[k]} ${status[k]}</span>`
const btn=(name,act,val='',cls='button',extra='')=>`<button class="${cls}" data-act="${act}" data-val="${esc(val)}" ${extra}>${name}</button>`
const select=(what,arr,value,lab)=>`<select aria-label="${lab}" data-select="${what}">${arr.map(([v,l])=>`<option value="${esc(v)}" ${v==value?'selected':''}>${esc(l)}</option>`).join('')}</select>`
const tabs=(k,a,v)=>`<div class="tabs">${a.map(([i,n])=>btn(n,k,i,i==v?'on':'',`aria-pressed="${i==v}"`)).join('')}</div>`
const rail=(n,max,c='var(--tm)')=>`<span class="rail"><i style="width:${max?n*100/max:0}%;background:${c}"></i></span>`
const fmt=(n,k)=>k==='ms'?ms(n):k==='cost'?cost(n):num(Math.round(n||0))
const metricColor=k=>k==='ms'?'var(--tm)':(k==='tok'||k==='peak')?'var(--tk)':'var(--warn)'
const measure=(n,max,k)=>`<span class="measure"><span class="narrow">${k==='tok'?'Token':'耗时'}</span>${rail(n,max,metricColor(k))}<b>${fmt(n,k)}</b></span>`
const qname=r=>`<span class="qid">${r.id}</span><span>${esc(short[r.id]||r.name)}</span>`
const nav=()=>`<div class="top"><div class="shell spread"><div class="brand"><span class="logo"><i></i><i></i><i></i></span>晓灵评测</div><nav class="nav" aria-label="看板页面" ${runs.length?'':'hidden'}>${[['home','单轮总览'],['detail','单题复核'],['compare','多轮对比']].map(([k,v])=>btn(v,'nav',k,'',`aria-current="${st.view===k}"`)).join('')}</nav><div class="flex"><span class="pill">${modeName}</span>${runs.length?btn('盲审隐藏模式','blind','','button','aria-pressed="false"'):''}${btn('批次管理','manage','','quiet')}${btn('口径说明','info','','quiet')}</div></div></div>`
function pager(count,key){
 const n=Math.ceil(count/+design.per)
 return `<div class="pages spread ln"><small>共 ${count} 题</small><div class="flex">${Array.from({length:n},(_,i)=>btn(i+1,key,i,i===st[key]?'on':'',`aria-label="第 ${i+1} 页"`)).join('')}</div></div>`
}

// Human decisions overlay raw grades. Per-row keys prevent overwriting unrelated tabs.
const prefix = 'xiaoling.eval.reviews.v1/'+mode+'/'
const rows = archive.flatMap(r=>r.rows)
const byKey = new Map(rows.map(r=>[r.key,r]))
let local = true
const causes=['透题','过度搜索','污染自锁','压缩失真','未执行写工具','数字边界','裁判盲区','其他']
const causeSelect=(i,entry)=>select('cause-'+i,[['','错因标签'],...causes.map(x=>[x,x])],entry?.cause||'','错因标签')
function edited(entry,change) {
  const next={decision:null,reason:'',cause:'',...entry,...change,at:new Date().toISOString()}
  return next.decision||next.reason||next.cause ? next : null
}
function valid(entry) {
  return entry && (!entry.cause||causes.includes(entry.cause)) && ['ok','fail',null].includes(entry.decision)
    && typeof entry.reason==='string' && entry.reason.length<=2000
    && typeof entry.at==='string' && Number.isFinite(Date.parse(entry.at))
}
function apply(row, entry) {
  row.review=entry
  row.st=entry?.decision || row.raw
}
function save(row, entry) {
  if(row.raw==='err')return
  apply(row,entry)
  try {
    if(entry) localStorage.setItem(prefix+row.key,JSON.stringify(entry))
    else localStorage.removeItem(prefix+row.key)
  } catch {local=false}
}
for(const r of rows) {
  try {
    const saved=JSON.parse(localStorage.getItem(prefix+r.key)||'null')
    if(valid(saved)&&r.raw!=='err')apply(r,saved)
  } catch {local=false}
}
function initExportSelection() {
  try {
    const saved=JSON.parse(localStorage.getItem(exportKey)||'null')
    if(Array.isArray(saved)&&saved.every(x=>typeof x==='string')) {
      exportCustomized=true
      exportIds=new Set(saved.filter(uid=>archiveIds.has(uid)))
      return
    }
  } catch {local=false}
  exportIds=new Set(archive.filter(r=>!hiddenIds.has(r.uid)).map(r=>r.uid))
}
function saveExportSelection() {
  exportCustomized=true
  try {localStorage.setItem(exportKey,JSON.stringify([...exportIds]))}
  catch {local=false}
}
initExportSelection()
const activeRunUid=()=>st.view==='detail'?runs[st.left]?.uid:runs[st.run]?.uid
function exportCandidates() {
  const visible=[...runs].reverse()
  const hiddenWithReviews=archive.filter(r=>hiddenIds.has(r.uid)&&r.rows.some(row=>row.review)).reverse()
  return [...visible,...hiddenWithReviews]
}
const selectedExportRuns=()=>archive.filter(r=>exportIds.has(r.uid))
const selectedExportReviews=()=>selectedExportRuns().flatMap(r=>r.rows).filter(r=>r.review)
function exportReviews() {
  const selectedRuns=selectedExportRuns()
  if(!selectedRuns.length) {
    note('请先勾选至少 1 个要导出的批次。')
    return
  }
  const selectedRows=selectedExportReviews()
  if(!selectedRows.length) {
    note('所选批次暂无人工复核记录，无需导出。')
    return
  }
  downloadReviews(selectedRuns, selectedRows, false)
  note(`已导出 ${selectedRuns.map(r=>r.serial).join('、')} 共 ${selectedRows.length} 条复核记录。`)
}
// 按批次和题号合并，原判与人工结论独立保存，绝不以人工覆盖后的状态充当原判。
function downloadReviews(selectedRuns,selectedRows,blind) {
  const reviews=selectedRows.map(r=>{
    const entry=blind?r.blindReview:r.review
    return {key:r.key,runId:r.runId,caseId:r.id,fingerprint:r.fingerprint,
      question:{title:r.name,goal:r.evidence.goal,rubric:r.evidence.rubric},
      evidence:r.evidence,hiddenKey:{status:r.raw,codeChecks:r.codeChecks,verdict:r.judgeVerdict},
      decision:entry?.decision??null,reason:entry?.reason??'',cause:entry?.cause??'',at:entry?.at??null}
  }).sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0)
  const payload={version:2,mode,blind,runId:selectedRuns.length===1?selectedRuns[0].uid:undefined,
    exportedRunIds:selectedRuns.map(r=>r.uid),runs:selectedRuns.map(({uid,model,provider,judge,createdAt})=>
      ({runId:uid,model,provider,judge,createdAt})),reviews}
  const blob=new Blob([JSON.stringify(payload,null,2)],{type:'application/json'})
  const anchor=document.createElement('a')
  anchor.href=URL.createObjectURL(blob)
  const date=new Date().toISOString().slice(0,10)
  const tagPart=selectedRuns.length===1?selectedRuns[0].serial:selectedRuns.length+'批'
  anchor.download=`晓灵复核-${mode}-${tagPart}-${date}.json`
  anchor.click()
  setTimeout(()=>URL.revokeObjectURL(anchor.href),3000)
}
async function importReviews(file) {
  if(!file)return
  try {
    if(file.size>100_000_000)throw Error()
    const data=JSON.parse(await file.text())
    if(![1,2].includes(data.version)||mode!==data.mode||!Array.isArray(data.reviews)
       ||!data.reviews.every(x=>valid(x)&&typeof x.key==='string'))throw Error()
    let count=0
    for(const {key,decision,reason,at,cause} of data.reviews) {
      const r=byKey.get(key)
      if(!r||r.raw==='err'||r.review)continue
      save(r,{decision,reason,at,cause})
      count++
    }
    render()
    note(`已导入 ${count} 条，跳过 ${data.reviews.length-count} 条已有或不匹配的记录。`)
  }catch{note('无法导入。请选择同一数据类型的晓灵复核文件。')}
}

const verdict = r => reviewed(r)?`<span class="tag ${r.st}">${icons[r.st]} ${r.st==="ok"?"通过":"未过"} · 人工</span>`:tag(r.st)
function reviewBar() {
  const selectedRuns=selectedExportRuns()
  const selectedReviews=selectedExportReviews()
  const totalReviews=rows.filter(r=>r.review).length
  const canExport=selectedRuns.length>0&&selectedReviews.length>0
  const activeUid=activeRunUid()
  const candidates=exportCandidates()
  const exportHint=!selectedRuns.length?'请先勾选至少 1 个批次':!selectedReviews.length?'所选批次暂无复核记录':''
  const chips=candidates.map(run=>{
    const checked=exportIds.has(run.uid)
    const removed=hiddenIds.has(run.uid)
    const cnt=run.rows.filter(r=>r.review).length
    return `<label class="batch-chip ${checked?'selected':''} ${removed?'is-hidden':''}">
      <input type="checkbox" data-export-run="${esc(run.uid)}" ${checked?'checked':''}>
      <strong>${run.serial}</strong>
      <small>${run.time}</small>
      ${run.tag?`<span class="chip-tag">${esc(run.tag)}</span>`:''}
      <span class="chip-count ${cnt?'has-rev':''}">${cnt} 条</span>
      ${run.uid===activeUid?'<span class="chip-tag">当前</span>':''}
      ${removed?'<span class="chip-tag muted-tag">已移出</span>':''}
    </label>`
  }).join('')
  return `<div class="box pad review-bar">
    <div class="spread">
      <div>
        <h3>复核记录 · 已勾选 ${selectedRuns.length} 批（将导出 ${selectedReviews.length} 条）</h3>
        <small>${local?'保存在当前浏览器。':'本地保存不可用，请导出后再离开。'}全库共 ${totalReviews} 条复核，仅导出下方勾选批次；导入时保留已有记录。</small>
      </div>
      <div class="flex">
        ${btn('导入复核','import')}
        ${btn(`导出完整 JSON (${selectedReviews.length})`,'export','','button'+(canExport?' accent':''),canExport?'':`disabled title="${esc(exportHint)}"`)}
        <input type="file" hidden accept=".json,application/json" id="reviews">
      </div>
    </div>
    <div class="export-panel">
      <div class="spread export-head">
        <small>勾选要导出的批次（最新在前）</small>
        <div class="flex export-quick">
          ${btn('仅当前批','exportPreset','current','quiet')}
          ${btn('选有复核','exportPreset','reviewed','quiet')}
          ${btn('全选','exportPreset','all','quiet')}
          ${btn('清空','exportPreset','none','quiet')}
        </div>
      </div>
      <div class="export-chips" role="group" aria-label="勾选要导出的批次">${chips}</div>
    </div>
    <span role="status" id="notice" class="notice-line"></span>
  </div>`
}

function summary(rs){
 const cnt=k=>rs.filter(r=>r.st===k).length, n=rs.length
 const chart=(k,title)=>{const peak=rs.reduce((a,b)=>a[k]>=b[k]?a:b),total=sum(rs,k)
 return `<div class="box tile"><div class="spread"><h3>${title}</h3><small>题均 ${fmt(avg(rs,k),k)}</small></div><div class="spread"><span class="metric">${k==='ms'?(Math.round(total/10)/100).toFixed(2)+' <small>秒</small>':num(total)}</span>${btn('最高 '+peak.id+' ↗','open',peak.id,'peak')}</div><div class="sticks" role="group" aria-label="${title}，按题号排列" style="--c:${metricColor(k)}">${rs.map(r=>btn(`<i style="--v:${peak[k]?r[k]*100/peak[k]:0}%"></i>`,'open',r.id,r[k]===peak[k]?'max':'',`title="${r.id} · ${esc(short[r.id])} · ${fmt(r[k],k)}" aria-label="${r.id} ${fmt(r[k],k)}"`)).join('')}</div><small>${k==='ms'?'P95 '+ms(p95(rs))+' · '+sum(rs,'calls')+' 次调用':'缓存命中 '+rate(sum(rs,'hit'),sum(rs,'inp'))+' · '+cost(sum(rs,'cost'))}</small></div>`}
 return `<div class="tiles"><div class="box tile"><div class="spread"><h3>判卷进度</h3><small>代码通过 ${rs.filter(r=>r.code).length}/${n}</small></div><div class="flex" style="gap:18px"><div class="ring" style="background:conic-gradient(var(--ok) 0 ${cnt('ok')/n*100}%,var(--warn) 0 ${(cnt('ok')+cnt('wait'))/n*100}%,var(--fail) 0 ${(n-cnt("err"))/n*100}%,var(--mute) 0)"><div>${n}<small>道题</small></div></div><div class="legend">${['ok','wait','fail','err'].map(k=>btn(`<span><i class="dot"></i> ${status[k]}</span><b>${cnt(k)}</b>`,'stat',k,'spread '+k)).join('')}</div></div><small>${cnt('wait')?'已判 '+(cnt('ok')+cnt('fail'))+'/'+n+' 题 · 其中通过 '+cnt('ok')+' 题':'已判通过 '+tally(rs).text}</small></div>${chart('ms','累计耗时')}${chart('tok','总 Token')}</div>`
}


function homeList(){
  const list=current().filter(r=>(st.suite==='all'||rowSuite(r)===st.suite)
    && (!st.group||r.group===st.group||r.group?.[0]===st.group)
    && (!st.stat||r.st===st.stat||(st.stat==='human'&&reviewed(r))))
  if(st.order!=='id')list.sort((a,b)=>b[st.order]-a[st.order])
  return list
}

function home(){
 const all=current()
 const batchSuites=[...new Set(all.map(rowSuite))]
 if(st.suite!=='all'&&!batchSuites.includes(st.suite))st.suite='all'
 const rs=all.filter(r=>st.suite==='all'||rowSuite(r)===st.suite)
 const groupMap=new Map()
 for(const r of rs){if(!groupMap.has(r.group))groupMap.set(r.group,r.groupLabel)}
 if(st.group&&!groupMap.has(st.group))st.group=''
 const list=homeList()
 if(st.page*design.per>=list.length)st.page=0
 const first=st.page*design.per
 const batchGroups=[...groupMap.entries()].sort((a,b)=>a[0].localeCompare(b[0],'en'))
 const cards=batchGroups.map(([k,lbl])=>{
 const sub=rs.filter(r=>r.group===k)
 const title=groupName(k,lbl)
 return btn(`<span class="spread"><span>${esc(title)}</span><small>${sub.length} 题</small></span><span class="ribbon">${sub.map(r=>`<i class="${r.st}"></i>`).join('')}</span>`,'group',k,'group '+(st.group===k?'active':''),`aria-pressed="${st.group===k}" title="${sub.filter(r=>r.st==='ok').length} 通过 · ${sub.filter(r=>r.st==='wait').length} 待判"`)
 }).join('')
 const activeGroupLabel=st.group?groupName(st.group,groupMap.get(st.group)):''
 const suiteSummary=batchSuites.map(s=>`${esc(suiteName(s))} ${all.filter(r=>rowSuite(r)===s).length}`).join('　·　')
 const runTag=runs[st.run].tag?` <span class="pill">${esc(runs[st.run].tag)}</span>`:''
 return `<div class="spread"><div><div class="flex"><h1>记忆与上下文</h1>${runTag}</div><div class="sub">${esc(runs[st.run].model)} · 本轮 ${all.length} 题${suiteSummary?'　·　'+suiteSummary:''}</div></div><div class="flex">${select('run',runs.map((r,i)=>[i,label(i)]).reverse(),st.run,'切换批次')}${runs.length>1?btn('对比批次 ↗','toCompare','','button accent'):''}</div></div>
 ${summary(all)}
 <section class="box"><div class="head"><div class="spread"><div class="flex"><h2>逐题表现</h2>${'<small>点击题目复核</small>'}</div>${batchSuites.length>1?tabs('suite',[['all','全部'],...batchSuites.map(s=>[s,suiteName(s)])],st.suite):''}</div>
 ${cards?`<div class="groupList">${cards}</div>`:''}<div class="spread"><div class="flex">${select('stat',[['','全部结果'],['human','人工复核'],...Object.entries(status)],st.stat,'结果筛选')}${st.group?btn(esc(activeGroupLabel)+' ×','group',st.group,'quiet'):''}<small>显示 ${list.length} 题</small></div>${select('order',[['id','按题号排序'],['ms','耗时从高到低'],['tok','Token 从高到低'],['cost','费用从高到低']],st.order,'排序')}</div></div>
 <div class="row colhead"><span>题目</span><span>最终判定</span><span>整题耗时</span><span>总 Token</span><span class="price">费用</span><span></span></div>
 ${list.slice(first,first+(+design.per)).map(r=>btn(`<span class="question">${qname(r)}</span><span>${verdict(r)}</span>${measure(r.ms,high(all,'ms'),'ms')}${measure(r.tok,high(all,'tok'),'tok')}<span class="price">${cost(r.cost)}</span><span class="arr muted">›</span>`,'open',r.id,'row')).join('')||`<div class="empty">没有符合筛选条件的题目　${btn('显示全部','all','','quiet')}</div>`}
 ${pager(list.length,'page')}</section>`
}


function summaryReason(r) {
  if(r.raw==='err')return '执行异常 · 展开技术细节查看原因'
  if(!r.code)return '代码检查未通过 · '+esc(r.checks.filter(c=>!c[0]).map(c=>c[1]).join(' · '))
  if(r.raw==='fail')return '语义判断未通过 · '+esc(r.rub.filter(c=>c.pass===false).map(c=>c.reason).join(' · '))
  return `✓ 代码检查 ${r.checks.length}/${r.checks.length}　·　${r.raw==='wait'?r.rub.length+' 项待判':'已判完'}`
}
function evidence(r,i) {
  if(r.raw==='err')return `<details><summary>技术细节</summary><p class="mono">${esc(r.error)}</p></details>`
  const checks=r.checks.map(([ok,l,m])=>`<div class="item">
    <span style="color:var(--${ok?'ok':'fail'})">${ok?'✓':'×'}　${esc(l)}</span>
    <p class="subtle">${esc(m)}</p></div>`).join('')
  const rubric=r.rub.map(item=>`<div class="item">
    ${tag(item.pass==null?'wait':item.pass?'ok':'fail')}　${esc(item.question)}
    ${item.pass==null?'':`<p>${esc(item.reason)}</p><p class="subtle">证据　${esc(item.evidence)}</p>`}</div>`).join('')
  return `<h3>语义判断 · ${esc(runs[i].judge||'未导入裁判结果')}</h3>
    ${rubric||'<small>本题无需语义判分</small>'}<h3>代码检查</h3>${checks}`
}


function conversation(e) {
  const turns=e.conversationTurns.length?e.conversationTurns:e.allReplies.map(assistantReply=>({assistantReply}))
  const text=turns.map(({userText,assistantReply,turnIndex,sessionSlot},j)=>`<div class="item"><small>第 ${esc(turnIndex??j+1)} 轮${sessionSlot==='new'?' · 新会话':''}</small>
    ${userText?`<p>${esc(userText)}</p>`:''}<p class="speaker">晓灵</p><p>${esc(assistantReply||'无文本回复')}</p></div>`).join('')
  const s=e.state
  const messages=[['微信入站',e.background.weixinInbound.map(x=>x.text||x.voiceText||x.quoteText)],
    ['微信出站',s.weixinOutboundMessages.map(x=>x.text)],['后台回流',s.mainSessionNoticeTexts],
    ['邮件通知',s.mailNotices.noticeTexts],['推送',s.mailNotices.pushTexts]]
  return `<div class="marked">${esc(e.beijingDate||'日期未记录')} · ${esc(e.goal)}</div>`+
    (turns[0]?.userText?'':'<p class="muted">这批记录未保存逐轮用户原话。</p>')+text+
    (e.finalReply&&turns.at(-1)?.assistantReply!==e.finalReply?`<p>${esc(e.finalReply)}</p>`:'')+
    messages.map(([label,items])=>items.map(m=>`<div class="item"><small>${label}</small><p>${esc(m)}</p></div>`).join('')).join('')
}
function traces(e) {
  return `<h3>工具调用 · ${e.toolTraces.length}</h3>`+e.toolTraces.map(t=>`<div class="item">
    <span class="pill ${t.isError||t.softBlocked?'blocked':''}">${t.isError?'报错 ':''}${t.softBlocked?'软拦截 ':''}${esc(t.toolName)}</span>　<small>第 ${esc(t.turnIndex)} 轮</small>
    <p>${esc(t.resultPreview)}</p><details><summary>技术细节 · 调用参数</summary><pre>${esc(JSON.stringify(t.args,null,2))}</pre></details></div>`).join('')
}
function business(e) {
  const s=e.state
  const groups=[['待办','todosBefore','todosAfter'],['提醒','remindersBefore','remindersAfter'],['日程','calendarEventsBefore','calendarEventsAfter'],
    ['定时任务','schedulesBefore','schedulesAfter'],['账单','ledgerBefore','ledgerAfter'],['审批卡','approvalsBefore','approvalsAfter'],
    ['当前事件卡','currentEpisodesBefore','currentEpisodesAfter'],['其他事件卡','otherEpisodesBefore','otherEpisodesAfter'],
    ['记忆','memoriesBefore','memoriesAfter'],['后台任务','backgroundTasksBefore','backgroundTasks'],
    ['流程卡','skillsBefore','skillsAfter'],['剪藏','clippingsBefore','clippingsAfter'],['生成文件','sessionFilesBefore','sessionFilesAfter']]
  const describe=x=>[x.title||x.name||x.headline||x.actionKind||x.category,x.status,x.dueDate||x.entryDate,
    x.amountCents!=null?'¥'+(x.amountCents/100).toFixed(2):'',x.note||x.notes||x.detail||x.contentPreview||x.content||x.summary||x.subject].filter(Boolean).join(' · ')
  return `<div class="marked">压缩状态　${esc(s.compactionStatuses.join('、')||'未记录')}　·　旧对话已遮蔽　${s.oldTurnsShadowed==null?'未知':s.oldTurnsShadowed?'是':'否'}</div>
    <div class="states">${groups.map(([name,a,b])=>`<details><summary>${name}　${s[a].length} → ${s[b].length}</summary>
      ${[a,b].map((k,j)=>`<small>${j?'执行后':'执行前'}</small>${s[k].map(x=>`<p>${esc(describe(x)||'见技术细节')}</p>`).join('')||'<p>无记录</p>'}`).join('')}</details>`).join('')}</div>
    <details><summary>技术细节 · 全部状态与预置背景</summary><pre>${esc(JSON.stringify({background:e.background,...s},null,2))}</pre></details>`
}
function content(r,i) {
  if(st.section==='reply')return conversation(r.evidence)
  if(st.section==='check')return evidence(r,i)
  if(st.section==='state')return business(r.evidence)
  return traces(r.evidence)+`<h3>记忆和事件卡变化 · ${r.changes.length}</h3>`+
    r.changes.map(([how,a,b])=>`<div class="item"><span class="pill">${esc(how)}</span>${a?`<p class="subtle">原记录　${esc(a)}</p>`:''}${b?`<p>${esc(b)}</p>`:''}</div>`).join('')
}
// Keep a snapshot of the review queue: a verdict must not remove the active
// question from the pending/failed filter before the reviewer presses Next.
function startReview(q, i, peer, sequence) {
  const matching = ids.filter(j => j!==i && find(j,q))
  st.screen = st.view==='compare' ? 'compare' : 'home'
  st.backY = window.scrollY
  st.view = 'detail'
  st.left = i
  st.onlyFailed = false
  st.other = matching.includes(peer) ? peer : matching.includes(st.base) ? st.base : matching.at(-1)
  st.pair = peer !== undefined && matching.includes(peer)
  st.queue = sequence?.includes(q) ? [...sequence] : runs[i].rows.map(r=>r.id)
  st.q = q
  st.section = ['fail','err'].includes(find(i,q).raw) ? 'check' : 'reply'
  st.noteOpen = null
}

function selectBatch(i) {
  if (i===st.left) return
  if (i===st.other) st.other=st.left
  st.left=i
  st.queue=runs[i].rows.map(r=>r.id)
  if (!st.queue.includes(st.q)) st.q=st.queue[0]
  if (st.onlyFailed) {
    const failed=failedIds()
    if (!failed.length) st.onlyFailed=false
    else if (!failed.includes(st.q)) st.q=failed[0]
  }
  st.noteOpen=null
}

// Filter the primary batch by the effective verdict. The comparison column
// follows the primary question; it must never change the navigation order.
function reviewOrder() {
  const list=[...runs[st.left].rows]
  if(st.screen==='home' && st.order!=='id')list.sort((a,b)=>b[st.order]-a[st.order])
  return list.map(r=>r.id)
}

function failedIds(){
  return reviewOrder().filter(q=>find(st.left,q).st==='fail')
}

function reviewSteps(){
  if(!st.onlyFailed)return st.queue
  // Pin the open item just until navigation so undo and notes stay accessible.
  return reviewOrder().filter(q=>q===st.q || find(st.left,q).st==='fail')
}

function questionBar() {
  const failed=failedIds()
  const steps=reviewSteps()
  const index=steps.indexOf(st.q)
  const pinned=st.onlyFailed && !failed.includes(st.q)
  const choices=steps.map(q=>{
    const r=find(st.left,q)
    return [q, q+'　'+short[q]+'　·　'+(reviewed(r)?'人工 · ':'')+status[r.st]]
  })
  const counter=pinned ? (failed.length?'已改判':'已完成') : (index+1)+' / '+steps.length
  const caption='只看失败题 · '+failed.length
  return `<div class="question-bar">
    <label>题目 ${select('q',choices,st.q,'切换题目')}</label>
    ${btn((st.onlyFailed?'✓ ':'')+caption,'failedOnly','','button failure-filter',
      `aria-pressed="${st.onlyFailed}" title="按 ${rn(st.left)} 当前判定筛选，排除待判和执行异常" ${!failed.length&&!st.onlyFailed?'disabled':''}`)}
    <div class="stepper">
      ${btn('‹ 上一题','step',-1,'button',index===0?'disabled':'')}
      <span class="muted" aria-live="polite">${counter}</span>
      ${btn('下一题 ›','step',1,'button',index===steps.length-1?'disabled':'')}
    </div>
  </div>`
}

function batchBar() {
  const a=st.left, b=st.other
  const others=ids.filter(i=>i!==a)
  const entries=ids.filter(i=>find(i,st.q))
  const history=entries.map(i=>find(i,st.q))
  return `<section class="box batch-bar">
   <div class="spread">
    <div class="flex">
      <label>批次 ${select('left',ids.map(i=>[i,label(i)]),a,'当前批次')}</label>
      ${st.pair?`<label>对照 ${select('other',others.map(i=>[i,label(i)]),b,'对照批次')}</label>`:''}
      ${others.length?btn(st.pair?'仅看当前':'并排对照','pair','','button'):''}
    </div>
    <small>${esc(runs[a].model)}</small>
   </div>
   ${entries.length>1?`<details class="history"><summary class="quiet">${st.q} 历次记录 · ${entries.length} 轮</summary>
     <div class="multi" style="--n:${Math.min(6,entries.length)}">
      ${entries.map((i,j)=>{
        const r=history[j],active=i===a||st.pair&&i===b
        return btn(`<strong>${rn(i)} ${i===a?'· 当前':st.pair&&i===b?'· 对照':''}</strong>
          ${verdict(r)}<small>${ms(r.ms)}</small>${rail(r.ms,high(history,'ms'))}
          <small>${num(r.tok)} Token</small>${rail(r.tok,high(history,'tok'),'var(--tk)')}`,
          'left',i,'choice '+(active?'selected':''))
      }).join('')}
     </div></details>`:''}
  </section>`
}

function decisions(i) {
  const r=find(i,st.q)
  if (!r || r.raw==='err') return `<div class="decision-line"><strong>${rn(i)}</strong>
    <small>${r?'执行异常，暂不判分':'本批次没有这道题'}</small></div>`
  const entry=r.review
  return `<div class="decision-line">
    <strong>${rn(i)}</strong>
    ${btn('✓ 复核通过','approve',i,'button '+(entry?.decision==='ok'?'accent':''),`aria-pressed="${entry?.decision==='ok'}"`)}
    ${btn('× 复核不通过','reject',i,'button '+(entry?.decision==='fail'?'negative':''),`aria-pressed="${entry?.decision==='fail'}"`)}
    ${causeSelect(i,entry)}
    ${btn(entry?.reason?'看备注':'写备注','memo',i,'quiet',`aria-expanded="${st.noteOpen===i}"`)}
    ${reviewed(r)?btn('撤销','undo',i,'quiet',`aria-label="撤销复核 ${rn(i)}"`):''}
  </div>`
}

function memo(i) {
  const r=find(i,st.q)
  return `<div class="vlist memo">
   <textarea class="notes" aria-label="复核理由" rows="2" data-note="${i}" maxlength="2000" placeholder="${rn(i)} · 记录判断依据（选填）">${esc(r.review?.reason)}</textarea>
   <div class="spread"><small data-state="${i}">${local?'自动保存到当前浏览器':'仅本页暂存，请导出备份'}</small>${btn('完成','memo',i,'quiet')}</div>
  </div>`
}

function evidencePane(i, peers) {
  const r=find(i,st.q)
  if(!r)return `<div class="box empty">${rn(i)} 没有 ${st.q} 的记录</div>`
  const batch=runs[i].rows, {done,pass}=tally(batch)
  const errors=batch.filter(item=>item.st==='err').length
  const pending=batch.length-done-errors
  return `<section class="box pad chapter answer-pane">
    <div class="spread pane-heading">
      <div class="flex"><h3>${rn(i)} · ${r.id}</h3>${verdict(r)}
        <small>${reviewed(r)?'原判 '+status[r.raw]+'　→　当前 '+status[r.st]:esc(suiteName(rowSuite(r)))+' · '+esc(groupName(r.group,r.groupLabel))}</small>
      </div>
      <small>${ms(r.ms)}　·　${num(r.tok)} Token　·　${cost(r.cost)}</small>
    </div>
    <div class="full-title muted">${esc(r.name)}</div>
    <div class="mini-result">
      <div class="ribbon">${batch.map(item=>`<i class="${item.st}" title="${item.id} · ${status[item.st]}"></i>`).join('')}</div>
      <div class="spread"><small aria-live="polite">通过 ${pass}　失败 ${done-pass}　待判 ${pending}　异常 ${errors}</small>
        <small>${reviewed(r)?(local?'复核已保存':'仅本页暂存'):''}</small></div>
    </div>
    ${r.review?.reason && st.noteOpen!==i?`<details class="marked"><summary>复核备注</summary>${esc(r.review.reason)}</details>`:''}
    ${st.section==='check'||r.raw==='err'?`<div class="marked ${['fail','err'].includes(r.raw)?'fault':''}">原判 · ${summaryReason(r)}</div>`:''}
    <div class="evidence">${content(r,i)}</div>
    <details class="usage"><summary class="quiet">耗时与 Token 明细</summary>
      <div class="split">
        <div><small>整题耗时　${ms(r.ms)}</small>${rail(r.ms,high(peers,'ms'))}</div>
        <div><small>总 Token　${num(r.tok)}</small>${rail(r.tok,high(peers,'tok'),'var(--tk)')}</div>
      </div>
      <small>输入 ${num(r.inp)}　输出 ${num(r.out)}　缓存命中 ${rate(r.hit,r.inp)}　模型调用 ${r.calls} 次　预估 ${cost(r.cost)}</small>
      ${(r.peak>0||r.reads!==undefined||r.compacts!==undefined)?`<div><small>峰值上下文 ${r.peak?num(r.peak)+' tokens':'—'}　·　翻附件 ${r.reads??0} 次　·　整理 ${r.compacts??0} 次</small></div>`:''}
      ${r.turns?.length?`<div><small>逐轮峰值　${r.turns.map(([t,p,rd])=>'第'+t+'轮 '+num(p)+'(读'+rd+')').join(' · ')}</small></div>`:''}
    </details>
  </section>`
}

function detail() {
  const shown=st.pair?[st.left,st.other]:[st.left]
  const peers=shown.map(i=>find(i,st.q)).filter(Boolean)
  const narrow=!st.onlyFailed && st.queue.length<runs[st.left].rows.length
  return `<div class="spread">
    <div class="flex">${btn('‹ 返回'+(st.screen==='compare'?'对比':'总览'),'back','','quiet')}
      <span class="sep">/</span><small>单题复核</small></div>
    ${narrow?btn('当前列表 '+st.queue.length+' 题 · 查看本批全部','whole','','quiet'):''}
  </div>
  ${batchBar()}
  <div class="desk ${st.pair?'paired':''}">
    <div class="box review-controls">
      ${questionBar()}
      <div class="decision-grid">${shown.map(decisions).join('')}</div>
      ${st.noteOpen!==null&&shown.includes(st.noteOpen)?memo(st.noteOpen):''}
      <div class="evidence-tabs">${tabs('section',[['reply','对话'],['check','判分依据'],['trace','工具与记忆'],['state','业务状态']],st.section)}</div>
    </div>
    <div class="${st.pair?'twins':'chapter'}">${shown.map(i=>evidencePane(i,peers)).join('')}</div>
  </div>`
}

function commonRows(selected,base){
  const covered=full.filter(r=>selected.some(i=>find(i,r.id)))
  const sampleSuite=r=>{const hit=find(base,r.id)||selected.map(i=>find(i,r.id)).find(Boolean);return hit?rowSuite(hit):rowSuite(r)}
  const matches=r=>st.filter==='all'||sampleSuite(r)===st.filter
  const common=covered.filter(r=>selected.every(i=>find(i,r.id))&&matches(r))
  const union=covered.filter(matches)
  const effectiveScope=common.length===0&&union.length>0?'union':(union.length>common.length?st.scope:'common')
  return effectiveScope==='union'?union:common
}

function compare(){
  if(runs.length<2)return '<div class="box empty">目前只有一轮。下一轮完成后，可按共同题目对比。</div>'
  const base=st.base, selected=[...st.picked].sort((a,b)=>a-b)
  const covered=full.filter(r=>selected.some(i=>find(i,r.id)))
  const sampleRow=r=>find(base,r.id)||selected.map(i=>find(i,r.id)).find(Boolean)
  const coveredSuites=[...new Set(covered.map(r=>rowSuite(sampleRow(r)||r)))]
  if(st.filter!=='all'&&!coveredSuites.includes(st.filter))st.filter='all'
  const matches=r=>st.filter==='all'||rowSuite(sampleRow(r)||r)===st.filter
  const allCommon=covered.filter(r=>selected.every(i=>find(i,r.id)))
  const common=allCommon.filter(matches)
  const union=covered.filter(matches)
  const diffCount=union.length-common.length
  const effectiveScope=common.length===0&&union.length>0?'union':(diffCount>0?st.scope:'common')
  const tableRows=effectiveScope==='union'?union:common
  const hasPeak=tableRows.some(r=>selected.some(i=>(find(i,r.id)?.peak??0)>0))
  const k=!hasPeak&&st.metric==='peak'?'status':st.metric
  const clean=common.filter(r=>selected.every(i=>find(i,r.id).st!=='err'))
  const graded=clean.filter(r=>selected.every(i=>decided(find(i,r.id))))
  const series=selected.map(i=>{
    const group=clean.map(r=>find(i,r.id))
    return {i, ms:avg(group,'ms'),tok:avg(group,'tok'),cost:avg(group,'cost'),
      passed:graded.filter(r=>find(i,r.id).st==='ok').length}
  })
  const view=k==='status'
  const valOf=(x,key)=>key==='peak'?(x?.peak??0):(x?.[key]??0)
  const m=view?1:Math.max(1,...selected.flatMap(i=>tableRows.map(r=>valOf(find(i,r.id),k))))
  const max=design.per
  const stats=(key,title)=>{
    const b=series.find(r=>r.i===base)[key]
    const n=key==='passed'?graded.length:clean.length
    const ceiling=key==='passed'?n:high(series,key)
    return `<div class="box pad vlist"><div class="spread"><h3>${title}</h3><small>共同 ${n} 题</small></div>
      ${n?series.map(r=>{
        const delta=r[key]-b
        const diff=r.i===base?'参照':delta===0?'持平':(delta>0?'↑':'↓')+(key==='passed'?Math.abs(delta)+' 题':b?rate(Math.abs(delta),b):fmt(Math.abs(delta),key))
        return `<div class="flex"><small>${rn(r.i)}</small><div style="min-width:0;flex:1" class="measure">
          ${rail(r[key],ceiling,metricColor(key))}<b>${key==='passed'?r.passed+'/'+n:fmt(r[key],key)}</b></div><small>${diff}</small></div>`
      }).join(''):'<small>暂时没有可比结果</small>'}</div>`
  }
  const matrix=tableRows.slice(st.comparePage*max,(st.comparePage+1)*max).map(r=>
    `<div class="cells tableRow"><div class="cell first">${qname(r)}</div>${selected.map(i=>{
      const x=find(i,r.id), b=find(base,r.id)
      if(!x)return `<div class="cell muted missing" aria-label="${esc(r.id)} ${rn(i)} 本批未含">—</div>`
      if(k==='peak'&&!(x.peak>0))return btn('—','cell',i+'-'+r.id,'cell heat',`style="--c:${metricColor(k)};--pct:0%" aria-label="${esc(r.id)} ${rn(i)} 暂无峰值"`)
      const xVal=valOf(x,k), bVal=b?valOf(b,k):0
      const canCompare=Boolean(b)&&x.st!=='err'&&b.st!=='err'&&(k!=='peak'||b.peak>0)&&xVal!==bVal
      const arrow=canCompare?(xVal>bVal?' ↑':' ↓'):''
      const text=view?verdict(x):x.st==='err'?'异常':(k==='cost'?cost(x.cost):num(xVal))+arrow
      return btn(text,'cell',i+'-'+r.id,'cell heat',
        `style="--c:${metricColor(k)};--pct:${view||x.st==='err'?0:Math.min(52,52*xVal/m)}%" aria-label="${esc(r.id)} ${rn(i)} ${view?status[x.st]:fmt(xVal,k)}"`)
    }).join('')}</div>`).join('')
  const metricChoices=[['status','结果'],['ms','耗时'],['tok','Token'],['cost','费用'],...(hasPeak?[['peak','峰值']]:[])]
  return `<div class="spread"><div><h1>多轮对比</h1><div class="sub">按题号动态对齐 · 支持增减题集与新题型自动适配</div></div>
    <div class="flex"><small>参照批次</small>${select('base',runs.map((r,i)=>[i,label(i)]),base,'参照批次')}</div></div>
    <div class="box head"><div class="spread"><h3>参与对比的批次</h3>
      ${runs.length>2?tabs('pickMode',[['single','单选'],['multi','多选']],st.multi?'multi':'single'):''}</div>
    <div class="spread"><small>${rn(base)} 为参照 · ${st.multi?'已选 '+(selected.length-1)+' 个对比批次，至少保留 1 个':'点击其他批次即可切换对比对象'}</small>
      <small>${allCommon.length} 道共同题 · ${covered.length-allCommon.length} 道仅部分批次包含</small></div>
    <div class="multi" style="--n:${Math.min(6,runs.length)}">${runs.map((r,i)=>{
      const ref=base===i, chosen=selected.includes(i)
      const mark=ref?'参照':st.multi?(chosen?'✓':'＋'):(chosen?'对比':'')
      const disabled=ref || (chosen && (!st.multi || selected.length===2))
      return btn(`<strong>${rn(i)}　${mark}</strong><small>${r.time}</small><span>${r.rows.length} 题</span>${r.tag?`<span class="chip-tag">${esc(r.tag)}</span>`:''}`,
        'pick',i,'choice '+(ref?'baseline':chosen?'selected':''),
        `aria-pressed="${chosen&&!ref}" aria-label="${rn(i)} ${ref?'固定参照':chosen?'当前对比':'选择对比'}" ${disabled?'disabled':''}`)
    }).join('')}</div></div>
    <div class="spread">${coveredSuites.length>1?tabs('filter',[['all','全部'],...coveredSuites.map(s=>[s,suiteName(s)])],st.filter):'<span></span>'}
    <small>已判对比 ${graded.length} 题 · 待判 ${clean.length-graded.length} 题 · 异常 ${common.length-clean.length} 题</small></div>
    <div class="compareStats">${stats('ms','题均耗时')}${k==='cost'?stats('cost','题均费用'):stats('tok','题均 Token')}${stats('passed','各轮均已判 · 通过数')}</div>
    ${tableRows.length?`<section class="box"><div class="head"><div class="spread"><div class="flex"><h2>逐题对比</h2>${diffCount>0&&common.length>0?tabs('scope',[['common',`仅共同题 (${common.length})`],['union',`含增删题 (${union.length})`]],effectiveScope):''}</div>${tabs('metric',metricChoices,k)}</div>
    <small>${common.length===0&&union.length>0?`所选批次无共同题，已自动展开含增删题并集（${union.length} 题，标“—”表示该批未含此题）。`:view?'优先显示人工结论。点击格子查看原判与证据。':'颜色越深，数值越大。箭头相对参照批次。'+(k==='ms'?'单位为毫秒。':k==='peak'?'峰值上下文（tokens）。':'')}</small></div>
    <div class="scroll" style="--n:${selected.length}"><div class="cells colhead"><div class="cell first">题目</div>
    ${selected.map(i=>`<div class="cell">${rn(i)}${base===i?' · 参照':''}</div>`).join('')}</div>
    ${matrix}</div>${pager(tableRows.length,'comparePage')}</section>`:'<div class="box empty">所选批次和题集没有可展示的题目。</div>'}`
}

function batchManager(){
  return `<section class="box pad chapter">
    <div class="spread"><h2>批次管理</h2>${btn('完成','manage','','button accent')}</div>
    <small>显示 ${runs.length} 轮 · 已移出 ${hiddenIds.size} 轮　｜　移出后不参与统计和对比，原始答卷与人工复核保留。</small>
    <div>${archive.map((run,n)=>{
      const removed=hiddenIds.has(run.uid)
      return `<div class="spread item">
        <div class="flex"><strong>${run.serial}</strong><span>${run.time}</span><small>${run.rows.length} 题 · ${esc(run.model)}</small>${run.tag?`<span class="chip-tag">${esc(run.tag)}</span>`:''}</div>
        <div class="flex"><small>${removed?'已移出':'显示中'}</small>
          ${btn(removed?'恢复':'移出看板',removed?'restore':'hide',n,'button',`aria-label="${removed?'恢复':'移出看板'} ${run.serial}"`)}</div>
      </div>`
    }).reverse().join('')}</div>
    <small role="status">${visibilitySaved?'后续选择保存在本机当前浏览器。':'当前浏览器无法保存设置，选择仅本页有效。'}</small>
  </section>`
}

// 独立页面只渲染当前题的原始证据。普通复核的结论、备注和筛选均不带入盲审。
let blind=null
const blindPrefix='xiaoling.eval.blind.v1/'+mode+'/'
function shuffle(items) {
  for(let n=items.length;n>1;n--){
    const i=Math.floor(Math.random()*n)
    ;[items[i],items[n-1]]=[items[n-1],items[i]]
  }
  return items
}
function enterBlind(index) {
  const run=runs[index]
  const uncertain=text=>/存疑|证据不足/.test(text||'')
  const required=run.rows.filter(r=>r.raw!=='ok'||uncertain(r.judgeVerdict?.summary)||r.rub.some(x=>uncertain(x.reason)))
  const passed=run.rows.filter(r=>!required.includes(r))
  // 全过时保留重点验证题，再从其余通过题中抽五道。
  if(!required.length){
    let focus=passed.findIndex(r=>r.id==='N07')
    if(focus<0)focus=passed.findIndex(r=>r.suite==='hard')
    if(focus>=0)required.push(...passed.splice(focus,1))
  }
  const pool=shuffle([...required,...shuffle(passed).slice(0,5)])
  const queueKey=blindPrefix+'queue/'+run.uid
  let queue=pool
  try {
    const saved=JSON.parse(localStorage.getItem(queueKey)||'null')
    const available=new Map(run.rows.map(r=>[r.key,r]))
    if(Array.isArray(saved)&&saved.length===pool.length&&new Set(saved).size===saved.length
      &&saved.every(key=>available.has(key))&&required.every(r=>saved.includes(r.key))){
      queue=saved.map(key=>available.get(key))
    }else localStorage.setItem(queueKey,JSON.stringify(pool.map(r=>r.key)))
    for(const r of queue){
      const entry=JSON.parse(localStorage.getItem(blindPrefix+r.key)||'null')
      if(valid(entry))r.blindReview=entry
    }
  } catch {local=false}
  blind={index,queue,pos:Math.max(0,queue.findIndex(r=>!r.blindReview?.decision)),section:'reply'}
}
function saveBlind(change) {
  const r=blind.queue[blind.pos]
  r.blindReview=edited(r.blindReview,change)
  try {localStorage.setItem(blindPrefix+r.key,JSON.stringify(r.blindReview))}
  catch {local=false}
}
function blindComplete() {
  return blind.queue.every(r=>r.blindReview?.decision)
}
function blindPage() {
  const {index,queue,pos,section}=blind
  const row=queue[pos], e=row.evidence, entry=row.blindReview
  const done=queue.filter(r=>r.blindReview?.decision).length
  const body=section==='reply'?conversation(e):section==='trace'?traces(e):section==='state'?business(e):
    e.rubric.map(x=>`<p class="item">${esc(x.question)}</p>`).join('')||'本题未提供语义准则'
  // 仅替换证据文本中的题号，不改写 HTML 标记或控件属性。
  const safeBody=document.createElement('div')
  safeBody.innerHTML=body
  const nodes=document.createTreeWalker(safeBody,NodeFilter.SHOW_TEXT)
  const idsInRun=new RegExp(runs[index].rows.map(r=>r.id).sort((a,b)=>b.length-a.length).join('|'),'gi')
  while(nodes.nextNode())nodes.currentNode.textContent=nodes.currentNode.textContent.replace(idsInRun,'本题')
  return `<div class="shell body blind">
    <div class="spread"><div class="flex"><h1>盲审</h1>${select('blindRun',runs.map((r,i)=>[i,r.serial+' · '+r.time]).reverse(),index,'盲审批次')}</div>
      ${btn('退出盲审隐藏模式','blind','','button','aria-pressed="true"')}</div>
    <div class="box pad chapter">
      <div class="spread"><strong>第 ${pos+1} / ${queue.length} 题</strong><small>已审 ${done} 题</small></div>
      ${rail(done,queue.length)}
      <div class="spread">${tabs('blindTab',[['reply','对话'],['trace','工具'],['state','业务状态'],['criteria','评分准则']],section)}
      <div class="flex">${btn('上一题','blindStep',-1,'button',pos?'':'disabled')}${btn('下一题','blindStep',1,'button',pos+1<queue.length?'':'disabled')}</div></div>
      <div class="evidence">${safeBody.innerHTML}</div>
    </div>
    <div class="box pad chapter">
      <div class="spread"><h2>我的判断</h2>${causeSelect('blind',entry)}</div>
      <textarea class="notes" aria-label="盲审备注" rows="2" maxlength="2000" data-blind-note placeholder="可选，记录判断依据或建议">${esc(entry?.reason)}</textarea>
      <div class="spread"><div class="flex">${[['ok','通过'],['fail','不通过']].map(([key,label])=>
        btn(label,'blindDecision',key,'button '+(entry?.decision===key?'accent':''),`aria-pressed="${entry?.decision===key}"`)).join('')}
        ${entry?.decision?btn('撤销','blindDecision','','quiet'):''}</div>
        ${btn('导出完整 JSON','blindExport','','button',blindComplete()?'':'disabled')}</div>
      <small id="notice" role="status">${local?'本机自动保存':'仅本页暂存'} · 全部判完后自动导出，文件含原判，请审完再打开。</small>
    </div></div>`
}
function blindAction(k,v) {
  if(k==='blind'){
    if(blind)blind=null
    else enterBlind(st.view==='detail'?st.left:st.run)
    try {localStorage.setItem(blindPrefix+'enabled',String(Boolean(blind)))} catch {local=false}
  }else if(k==='blindRun')enterBlind(Number(v))
  else if(k==='blindStep'){
    blind.pos+=Number(v)
    blind.section='reply'
  }else if(k==='blindTab')blind.section=v
  else if(k==='blindDecision'){
    saveBlind({decision:v||null})
    render()
    if(!blindComplete())return
    k='blindExport'
  }
  if(k==='blindExport'&&blindComplete()){
    downloadReviews([runs[blind.index]],blind.queue,true)
    note('已生成完整 JSON。若修改备注或标签，请再次导出。')
    return
  }
  render()
  window.scrollTo(0,0)
}
function render(){
  if(blind){host.innerHTML=blindPage();return}
  const warning=warnings.length?`<div class="marked fault">${warnings.map(esc).join('<br>')}</div>`:''
  const info=st.info?`<div class="box pad chapter">
    <div class="spread"><h2>数据口径</h2>${btn('收起','info')}</div>
    <div>人工结论优先，撤销后恢复原判。通过率只统计已判的通过和失败。异常与待判单列。</div>
    <div>耗时为整题执行时间。P95 使用最接近的上界排名。Token 为输入加输出，缓存命中率按命中的输入量加权。费用为记录中的估算值。</div>
    <div>看板随批次内的实际题号、分组和题集动态适配；跨轮统计严格只算共同题号，并支持展开含增删题的并集视图。</div>
    <details><summary>批次记录 · 北京时间</summary>${runs.map((r,i)=>`<p class="mono">${rn(i)} · ${r.time}${r.tag?' · '+esc(r.tag):''} · ${esc(r.model)} · ${esc(r.uid)}</p>`).join('')}</details></div>`:''
  const body=st.manage?batchManager():!runs.length?
    (archive.length?`<div class="box empty">所有批次都已移出。　${btn('管理并恢复','manage')}</div>`:'<div class="box empty">没有符合条件的完整批次。</div>'):
    st.view==='home'?home():st.view==='detail'?detail():compare()
  host.innerHTML=(archive.length?nav():'')+`<div class="shell body">${warning}${info}${body}
    ${runs.length?reviewBar():''}<small>晓灵评测　·　${modeName}　·　离线快照</small></div>`
}
function update(k,v) {
  if(k.startsWith('blind'))return blindAction(k,v)
  const i=Number(v)
  if(k==='manage'){
    st.manage=!st.manage
    st.info=false
    render()
    return
  }
  if(k==='hide'||k==='restore'){
    const uid=archive[i].uid
    if(k==='hide'){
      hiddenIds.add(uid)
      exportIds.delete(uid)
      if(exportCustomized)saveExportSelection()
    } else {
      hiddenIds.delete(uid)
      if(!exportCustomized)exportIds.add(uid)
    }
    try {localStorage.setItem(visibilityKey(uid),k==='hide'?'hide':'show')}
    catch {visibilitySaved=false}
    rebuild(true)
    render()
    return
  }
  if(k==='exportPreset'){
    const previousY=window.scrollY
    let msg=''
    if(v==='current'){
      const uid=activeRunUid()
      exportIds=new Set(uid?[uid]:[])
    } else if(v==='reviewed'){
      const revRuns=runs.filter(r=>r.rows.some(row=>row.review)).map(r=>r.uid)
      exportIds=new Set(revRuns)
      if(!revRuns.length)msg='当前显示批次暂无复核记录。'
    } else if(v==='all'){
      exportIds=new Set(runs.map(r=>r.uid))
    } else if(v==='none'){
      exportIds=new Set()
    }
    saveExportSelection()
    render()
    window.scrollTo(0,previousY)
    if(msg)note(msg)
    host.querySelector(`[data-act="exportPreset"][data-val="${v}"]`)?.focus({preventScroll:true})
    return
  }
  if(k==='nav')st.manage=false
  if(k==='export')return exportReviews()
  if(k==='import')return host.querySelector('#reviews').click()
  const desk=host.querySelector('.review-controls')
  const scrolled=desk && desk.getBoundingClientRect().top<=1
  const returnY=st.backY||0
  const previousY=window.scrollY
  const openDetails=[...host.querySelectorAll('.desk details,.history')].map(d=>d.open)
  const decision=['approve','reject','undo'].includes(k)
  if(decision){
    const r=find(i,st.q)
    const outcome=k==='undo'?null:k==='approve'?'ok':'fail'
    save(r,edited(r.review,{decision:outcome}))
  } else if(k==='failedOnly'){
    st.onlyFailed=!st.onlyFailed
    if(st.onlyFailed){
      const failed=failedIds()
      if(!failed.length)st.onlyFailed=false
      else if(!failed.includes(st.q))st.q=failed[0]
    } else if(!st.queue.includes(st.q)||st.stat==='fail'){
      st.queue=reviewOrder()
    }
    st.noteOpen=null
  } else if(k==='step'||k==='q'){
    const steps=reviewSteps()
    const q=k==='step'?steps[steps.indexOf(st.q)+i]:v
    if(!q||!find(st.left,q))return
    st.q=q
    st.noteOpen=null
  } else if(k==='back')st.view=st.screen
  else if(k==='whole')st.queue=runs[st.left].rows.map(r=>r.id)
  else if(k==='memo')st.noteOpen=st.noteOpen===i?null:i
  else if(k==='nav'){
    if(v==='detail'&&st.view!=='detail'){
      const sequence=st.view==='home'?homeList().map(r=>r.id):[]
      const q=sequence.includes(st.q)?st.q:sequence[0]||current()[0].id
      startReview(q,st.run,undefined,sequence)
    } else st.view=v
  } else if(k==='info')st.info=!st.info
  else if(k==='open')startReview(v,st.run,undefined,homeList().map(r=>r.id))
  else if(k==='toCompare'){
    const peer=bestPeer(st.run)
    st.view='compare';st.multi=false;st.base=peer??(st.run?st.run-1:0)
    st.picked=peer!==undefined?[st.base,st.run]:[0,1];st.comparePage=0;st.filter='all';st.scope='common'
  } else if(k==='cell'){
    const cut=v.indexOf('-')
    const a=v.slice(0,cut), q=v.slice(cut+1)
    const sequence=commonRows(st.picked,st.base).map(r=>r.id)
    startReview(q,+a,+a===st.base?st.picked.find(n=>n!==st.base):st.base,sequence)
  } else if(k==='run'||k==='all'){
    if(k==='run')st.run=i
    Object.assign(st,{group:'',suite:'all',stat:'',order:'id',page:0})
  } else if(['group','suite','stat','order'].includes(k)){
    st[k]=(k==='group'||k==='stat')&&v===st[k]?'':v
    st.page=0
    if(k==='suite')st.group=''
  } else if(k==='page'||k==='comparePage')st[k]=i
  else if(k==='pair'){
    st.pair=!st.pair
    st.other??=ids.filter(j=>j!==st.left).at(-1)
    st.noteOpen=null
  } else if(k==='left')selectBatch(i)
  else if(k==='other'){st.other=i;st.noteOpen=null}

  else if(k==='pick'||k==='base'||k==='pickMode'){
    // Keep the reference fixed. Targets stay in selection order, even though the matrix is chronological.
    if(k==='pickMode'){
      st.multi=v==='multi'
      if(!st.multi)st.picked=[st.base,st.picked.filter(n=>n!==st.base).at(-1)]
    } else if(k==='base'){
      // If the new reference was a target, swap their roles.
      if(!st.picked.includes(i))st.picked=st.picked.map(n=>n===st.base?i:n)
      st.base=i
    } else if(i!==st.base){
      if(!st.multi)st.picked=[st.base,i]
      else if(!st.picked.includes(i))st.picked.push(i)
      else if(st.picked.length>2)st.picked=st.picked.filter(n=>n!==i)
    }
    st.comparePage=0
  } else if(k==='filter'||k==='metric'||k==='scope'){st[k]=v;st.comparePage=0}
  else if(k==='section')st.section=v
  render()
  if(k==='back')window.scrollTo(0,returnY)
  else if(['open','nav','cell','toCompare'].includes(k))window.scrollTo(0,0)
  else if(st.view==='detail'){
    if(decision||k==='memo'){
      host.querySelectorAll('.desk details,.history').forEach((d,n)=>d.open=Boolean(openDetails[n]))
      window.scrollTo(0,previousY)
      if(k==='memo'&&st.noteOpen!==null)host.querySelector('textarea')?.focus({preventScroll:true})
    } else if(scrolled&&['q','step','section','failedOnly'].includes(k)){
      host.querySelector('.desk')?.scrollIntoView({block:'start'})
    }
    // Keep the same keyboard target available after replacing the detail markup.
    const selector=typeof v==='string' && ['q','left','other'].includes(k)
      ? '[data-select="'+k+'"]' : '[data-act="'+k+'"][data-val="'+v+'"]'
    if(k!=='memo')host.querySelector(selector)?.focus({preventScroll:true})
  }
}
host.addEventListener('click',e=>{
  const b=e.target.closest('[data-act]')
  if(b)update(b.dataset.act,b.dataset.val)
})
host.addEventListener('change',e=>{
  if(e.target.dataset.select?.startsWith('cause-')){
    const i=e.target.dataset.select.slice(6)
    if(i==='blind')saveBlind({cause:e.target.value})
    else {
      const r=find(+i,st.q)
      save(r,edited(r.review,{cause:e.target.value}))
      render()
    }
    return
  }
  if(e.target.dataset.exportRun){
    const uid=e.target.dataset.exportRun
    const previousY=window.scrollY
    if(e.target.checked)exportIds.add(uid)
    else exportIds.delete(uid)
    saveExportSelection()
    render()
    window.scrollTo(0,previousY)
    const escapedUid=typeof CSS!=='undefined'&&typeof CSS.escape==='function'?CSS.escape(uid):uid.replaceAll('"','\\"')
    host.querySelector(`input[data-export-run="${escapedUid}"]`)?.focus({preventScroll:true})
    return
  }
  if(e.target.dataset.select)update(e.target.dataset.select,e.target.value)
  if(e.target.id==='reviews'){
    importReviews(e.target.files[0])
    e.target.value=''
  }
})
host.addEventListener('input',e=>{
  if(e.target.hasAttribute('data-blind-note')){
    saveBlind({reason:e.target.value})
    if(!local)note('仅本页暂存，请导出备份')
    return
  }
  const i=e.target.dataset.note
  if(i===undefined)return
  const r=find(+i,st.q)
  save(r,edited(r.review,{reason:e.target.value}))
  host.querySelector('[data-state="'+i+'"]').textContent=local?'已保存到本机':'仅本页暂存，请导出备份'
})
let startBlind=location.hash==='#blind'
try {startBlind ||= localStorage.getItem(blindPrefix+'enabled')==='true'} catch {local=false}
if(startBlind&&runs.length)enterBlind(st.run)
render()
})()
