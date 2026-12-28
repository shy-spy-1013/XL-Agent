// Run with node --test --test-timeout=15000 evals/assistant-memory/dashboard/check.mjs
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {loadDashboard,refreshDashboard,renderDashboard} from './build.ts'

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'xl-board-test-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const runId='eval-2026-12-13T12-10-00'
  mkdirSync(join(dir,runId))
  const write=(name,obj)=>writeFileSync(join(dir,runId,name+'.json'),JSON.stringify(obj))
  const result={
    caseId:'T09',title:'租房</script><script>bad()</script>',suite:'regression',group:'B_READ',
    usage:{inputTokens:200,outputTokens:30,cacheReadTokens:100,callCount:1,estimatedCny:0.01,durationMs:238},
    toolTraces:[],allReplies:['已排除顶楼'],finalReply:'已排除顶楼',allCodeChecksPassed:true,
    outcome:{memoriesBefore:[],memoriesAfter:[],currentEpisodesBefore:[],currentEpisodesAfter:[],systemPrompts:['PRIVATE_TEST_DATA']},
    codeChecks:[{pass:true,label:'调用检索',id:'code1',reason:'ok'}],
    rubric:[{id:'r1',question:'排除顶楼？'}]
  }
  const run={mode:'stub',runId,createdAt:'2026-12-13T12:10:00Z',modelId:'stub-model',results:[result]}
  const grades={runId,judgeModel:'test',verdicts:{T09:{caseId:'T09',items:[
    {id:'r1',pass:false,evidence:'A',reason:'测试失败判定'}
  ],allPassed:false}}}
  write('run',run)
  return {dir,write,grades,run,row:()=>loadDashboard(dir,'stub').runs[0].rows[0]}
}
test('pending, valid grade, and mismatched grade stay distinct', t=>{
  const f=fixture(t)
  const before=f.row()
  assert.equal(before.st,'wait')
  assert.equal(before.tok,230)
  f.write('grades',f.grades)
  assert.equal(f.row().st,'fail')
  assert.equal(f.row().fingerprint,before.fingerprint)
  assert.equal(f.row().rub[0].reason,'测试失败判定')
  f.write('grades',{...f.grades,runId:'wrong'})
  assert.equal(f.row().st,'wait')
  assert.equal(loadDashboard(f.dir,'stub').warnings.length,1)
})
test('mode separation and safely embedded evidence',t=>{
  const f=fixture(t)
  assert.deepEqual(loadDashboard(f.dir,'real').runs,[])
  const data=loadDashboard(f.dir,'stub')
  assert.equal(data.runs[0].time,'12/13 20:10')
  assert.doesNotMatch(renderDashboard(data),/PRIVATE_TEST_DATA|<script>bad/)
})
test('errors never count as failures and changed evidence gets a new review key',t=>{
  const f=fixture(t), key=f.row().fingerprint
  f.run.results[0].error='timeout'
  f.write('run',f.run)
  assert.equal(f.row().st,'err')
  assert.notEqual(f.row().fingerprint,key)
})
test('partial runs and duplicate IDs cannot inflate totals',t=>{
  const f=fixture(t)
  f.run.results.push(f.run.results[0])
  f.write('run',f.run)
  const data=loadDashboard(f.dir,'stub')
  assert.equal(data.runs.length,0)
  assert.equal(data.warnings.length,1)
})


test('stable dashboard refresh keeps the answer key, isolates modes and never changes raw files',t=>{
  const f=fixture(t)
  const original=join(f.dir,f.run.runId,'run.json')
  const snapshot=readFileSync(original,'utf8')
  const file=refreshDashboard(f.dir,'stub',f.run.runId)
  const key=f.row().fingerprint
  const html=()=>readFileSync(file,'utf8')
  assert.match(html(),/"st":"wait"/)
  assert.notEqual(refreshDashboard(f.dir,'real'),file)
  const latest=join(f.dir,'latest-grades.json')
  writeFileSync(latest,JSON.stringify({...f.grades,runId:'different'}))
  assert.equal(f.row().st,'wait')
  writeFileSync(latest,JSON.stringify(f.grades))
  assert.equal(refreshDashboard(f.dir,'stub',f.run.runId),file)
  assert.match(html(),/"st":"fail"/)
  assert.equal(f.row().fingerprint,key)
  assert.throws(()=>refreshDashboard(f.dir,'stub','unavailable'))
  assert.match(html(),/"st":"fail"/)
  assert.equal(readFileSync(original,'utf8'),snapshot)
})

test('hidden batches are reversible and keyed by mode and run ID',t=>{
  const f=fixture(t)
  const manifest=join(f.dir,'dashboard-hidden.json')
  writeFileSync(manifest,JSON.stringify({real:[f.run.runId]}))
  assert.deepEqual(loadDashboard(f.dir,'stub').hidden,[])
  writeFileSync(manifest,JSON.stringify({stub:['missing',f.run.runId]}))
  const data=loadDashboard(f.dir,'stub')
  assert.deepEqual(data.hidden,[f.run.runId])
  assert.equal(data.runs[0].uid,f.run.runId)
})

test('rendered dashboard embeds batch export selection controls and keeps CSP',t=>{
  const f=fixture(t)
  const html=renderDashboard(loadDashboard(f.dir,'stub'))
  assert.match(html,/Content-Security-Policy/)
  assert.match(html,/data-export-run/)
  assert.match(html,/exportPreset/)
  assert.match(html,/exportedRunIds/)
  assert.doesNotMatch(html,/PRIVATE_TEST_DATA/)
})

test('discovers nested suite runs with experiment tags, telemetry and dynamic schemas',t=>{
  const f=fixture(t)
  const abDir=join(f.dir,'material-ab','eval-2026-12-15T01-00-00-ret2')
  mkdirSync(abDir,{recursive:true})
  const abRun={
    mode:'stub',
    runId:'eval-2026-12-15T01-00-00-ret2',
    createdAt:'2026-12-15T01:00:00Z',
    modelId:'stub-model',
    providerId:'stub',
    experimentConfig:{suiteTag:'material-ab',materialRetentionTurns:2,compactionSoftTokens:32000},
    results:[
      {
        caseId:'M-01',title:'自定义扩展题',suite:'stress',group:'自定义分组',
        usage:{inputTokens:500,outputTokens:60,cacheReadTokens:200,callCount:2,estimatedCny:0.02,durationMs:420},
        toolTraces:[],allReplies:['ok'],finalReply:'ok',allCodeChecksPassed:true,
        outcome:{
          memoriesBefore:[],memoriesAfter:[],currentEpisodesBefore:[],currentEpisodesAfter:[],
          peakContextTokens:9348,compactionCount:0,readAttachmentCallCount:2,
          turnMetrics:[{turnIndex:1,peakContextTokens:5613,readAttachmentCalls:1},{turnIndex:2,peakContextTokens:9348,readAttachmentCalls:1}],
        },
        codeChecks:[{pass:true,label:'pass',id:'c1',reason:'ok'}],
        rubric:[],
      },
      {
        caseId:'EXT_02',title:'材料分段扩展',suite:'extension',group:'E_MATERIAL',
        usage:{inputTokens:300,outputTokens:40,cacheReadTokens:100,callCount:1,estimatedCny:0.01,durationMs:200},
        toolTraces:[],allReplies:['ok'],finalReply:'ok',allCodeChecksPassed:true,
        outcome:{memoriesBefore:[],memoriesAfter:[],currentEpisodesBefore:[],currentEpisodesAfter:[]},
        codeChecks:[{pass:true,label:'pass',id:'c1',reason:'ok'}],
        rubric:[],
      },
    ],
  }
  writeFileSync(join(abDir,'run.json'),JSON.stringify(abRun))
  const data=loadDashboard(f.dir,'stub')
  assert.equal(data.runs.length,2)
  assert.equal(data.warnings.length,0)
  const ext=data.runs.find(r=>r.uid==='eval-2026-12-15T01-00-00-ret2')
  assert.ok(ext)
  assert.equal(ext.tag,'长材料 · 保留2轮 · 软阈值32K')
  assert.equal(ext.rows[0].id,'M-01')
  assert.equal(ext.rows[0].group,'自定义分组')
  assert.equal(ext.rows[0].groupLabel,'自定义分组')
  assert.equal(ext.rows[0].suite,'stress')
  assert.equal(ext.rows[0].peak,9348)
  assert.equal(ext.rows[0].reads,2)
  assert.equal(ext.rows[0].compacts,0)
  assert.deepEqual(ext.rows[0].turns,[[1,5613,1],[2,9348,1]])
  assert.equal(ext.rows[1].groupLabel,'长材料与扩展')
})

test('new names at arbitrary depth sort by time and carry full evidence without prompts', t=>{
  const f=fixture(t)
  const id='2026-12-28_正式版'
  const dir=join(f.dir,'eval-archive','suite','model',id)
  mkdirSync(dir,{recursive:true})
  const r=f.run.results[0]
  r.group='K_ACE3'
  r.suite='hard'
  r.toolTraces=[{toolName:'web_fetch',args:{apiKey:'PRIVATE_TEST_DATA'},resultPreview:'摘要',resultText:'安全拦截：等待授权',isError:false}]
  r.outcome.compactionStatuses=['failed:超时']
  r.outcome.approvalsAfter=[{status:'pending'}]
  writeFileSync(join(dir,'run.json'),JSON.stringify({...f.run,createdAt:'2026-12-28T00:00:00Z',runId:id}))
  const data=loadDashboard(f.dir,'stub')
  assert.equal(data.runs.at(-1).uid,id)
  const row=data.runs.at(-1).rows[0]
  assert.equal(row.groupLabel,'工具调度与日程')
  assert.equal(row.evidence.toolTraces[0].softBlocked,true)
  assert.deepEqual(row.evidence.state.compactionStatuses,['failed:超时'])
  assert.deepEqual(row.evidence.state.approvalsAfter,[{status:'pending'}])
  assert.doesNotMatch(renderDashboard(data),/PRIVATE_TEST_DATA/)
})

if(process.env.XL_BOARD_BROWSER==='1')test('blind queue, human notes, automatic JSON and normal review are isolated', {timeout:45000}, async t=>{
  const {chromium}=await import('@playwright/test')
  const browser=await chromium.launch()
  t.after(()=>browser.close())
  const f=fixture(t)
  const [initial]=f.run.results
  f.run.results=Array.from({length:10},(_,i)=>({
    ...initial,caseId:'QA0'+i,title:'虚构样卷 QA0'+i,
    conversationTurns:[{turnIndex:1,userText:'QA0'+i+' 清点今天的待办',assistantReply:'还有一项待办。'}],
    toolTraces:[{turnIndex:1,toolName:'read_todos',resultPreview:'安全拦截：等待授权',args:{}}],
    outcome:{...initial.outcome,todosAfter:[{title:'领取样品'}]},
  }))
  f.write('run',f.run)
  const verdicts={}
  for(const [i,{caseId}] of f.run.results.entries()){
    if(i===1)continue
    verdicts[caseId]={caseId,allPassed:i!==0,items:[{id:'r1',pass:i!==0,evidence:'裁判原文',reason:'机器理由'}]}
  }
  f.write('grades',{...f.grades,verdicts})
  const page=await browser.newPage({viewport:{width:1120,height:800}})
  page.setDefaultTimeout(4000)
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.on('console',e=>{if(e.type()==='error')errors.push(e.text())})
  const file=refreshDashboard(f.dir,'stub')
  const {pathToFileURL}=await import('node:url')
  await page.goto(pathToFileURL(file).href+'#blind')
  const click=(action,value)=>page.locator('[data-act="'+action+'"]'+(value===undefined?'':'[data-val="'+value+'"]')).first().click()
  const readExport=async(action,v)=>{
    const [download]=await Promise.all([page.waitForEvent('download'),click(action,v)])
    return JSON.parse(readFileSync(await download.path(),'utf8'))
  }
  const checkHidden=async()=>assert.doesNotMatch(await page.locator('#xl-content').innerHTML(),/QA0\d|裁判原文|机器理由|原判 ·|待判|语义判断/)
  await checkHidden()
  assert.match(await page.locator('#xl-content').innerText(),/1 \/ 7 题/)
  await click('blindTab','trace')
  await checkHidden()
  assert.match(await page.locator('#xl-content').innerText(),/软拦截/)
  await click('blindTab','state')
  await checkHidden()
  assert.match(await page.locator('#xl-content').innerHTML(),/领取样品/)
  await click('blindTab','criteria')
  await checkHidden()
  await click('blindTab','reply')
  if(process.env.XL_BOARD_SHOT)console.log('SHOT '+(await page.screenshot({type:'jpeg',quality:70})).toString('base64'))
  await page.setViewportSize({width:390,height:844})
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
  if(process.env.XL_BOARD_SHOT)console.log('SHOT '+(await page.screenshot({type:'jpeg',quality:70})).toString('base64'))
  await page.getByLabel('盲审备注').fill('核实状态')
  await page.getByLabel('错因标签').selectOption('裁判盲区')
  for(let i=0;i<6;i++){
    await checkHidden()
    await click('blindDecision','fail')
    await click('blindStep','1')
  }
  const data=await readExport('blindDecision','ok')
  assert.equal(data.blind,true)
  assert.equal(data.reviews.length,7)
  assert.deepEqual(data.reviews.slice(0,2).map(x=>x.caseId),['QA00','QA01'])
  assert.equal(data.reviews[0].hiddenKey.verdict.items[0].reason,'机器理由')
  assert.equal(data.reviews[1].hiddenKey.status,'wait')
  assert.equal(data.reviews.find(x=>x.reason==='核实状态').cause,'裁判盲区')
  for(const x of data.reviews){
    assert.equal(x.evidence.caseId,x.caseId)
    assert.ok(x.evidence.conversationTurns[0].userText.includes(x.caseId))
  }
  await click('blind')
  await click('nav','detail')
  await click('section','state')
  await page.getByLabel('错因标签').selectOption('其他')
  await click('approve')
  const normal=await readExport('export')
  assert.equal(normal.reviews.length,1)
  assert.equal(normal.reviews[0].cause,'其他')
  await click('blind')
  await checkHidden()
  assert.deepEqual(errors,[])
})
