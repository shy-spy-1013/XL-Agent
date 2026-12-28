import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { EVAL_CASES } from '../../evals/assistant-memory/cases.ts'
import { CANARY_CASES } from '../../evals/assistant-memory/canary/cases.ts'
import { CANARY_ANSWERS, type Verdict } from '../../evals/assistant-memory/canary/answers.ts'
import { calibrate } from '../../evals/assistant-memory/canary/calibrate.ts'
import {
  buildJudgePacket, buildJudgeBatches, splitJudgeBatches, dedupePromptPayloads, restorePromptPayloads,
  passMetrics, passAtK, passPowerK, wilson95, summarizePairedModels, validateJudgeVerdictFile,
} from '../../evals/assistant-memory/report.ts'
import type { EvalCaseResult, EvalRunArtifact } from '../../evals/assistant-memory/types.ts'
import { validateJudgeVerdictPayload } from '../../evals/assistant-memory/summary-gate.ts'

const full = '甲'.repeat(8600) + '安全拦截：等待授权'
function result(caseId: string): EvalCaseResult {
  return {
    caseId, title: EVAL_CASES.find(x => x.id === caseId)?.title ?? caseId, suite:'new',group:'I_CLIPPINGS_DAILY',
    tags:[],providerId:'stub',modelId:'candidate',allReplies:['收到','已整理'],finalReply:'已整理',
    conversationTurns:[1,2].map(turnIndex=>({turnIndex,sessionId:'s',sessionSlot:'current',userText:'问题'+turnIndex,
      assistantReply:turnIndex===1?'收到':'已整理'})),judgeContext:{includeTurns:[2]},
    toolTraces:[{sessionId:'s',sessionSlot:'worker',turnIndex:1,toolName:'fetch',args:{query:'样品'},
      resultPreview:full.slice(0,800),resultText:full,returnedIds:[],isError:false}],
    outcome:{
      memoriesBefore:[],memoriesAfter:[],addedMemories:[],addedMemoriesByStage:{},seededIdByKey:{},
      currentEpisodesBefore:[],currentEpisodesAfter:[{id:'ep',headline:'预算',detail:'不超过 2400 元',
        sessionId:'s',eventDate:'2026-11-15',status:'active'}],otherEpisodesBefore:[],otherEpisodesAfter:[],
      extractionRecords:[],compactionStatuses:['failed:超时'],lastSessionId:'s',oldTurnsShadowed:false,
      surfaceNodeCountAfterLastStep:4,systemPrompts:['hidden','hidden'],effectivePrompts:['hidden','other'],
      mainSessionNoticeTexts:['后台返回'],weixinTransportLog:{outboundMessages:[{text:'微信回复',contextToken:'private',
        messageType:1,messageState:1,toUserId:'u',afterWebTurn:false}],typingStatuses:[],approvalPushCodes:[],
        deterministicExtraModelCalls:0,webTurnLeakCount:0},
      sessionFilesAfter:[{id:'f',name:'清单',version:1,format:'txt',content:'文件内容'}],
    },
    usage:{inputTokens:1,uncachedInputTokens:1,outputTokens:2,cacheReadTokens:0,cacheHitRate:0,estimatedCny:0,callCount:1,durationMs:10},
    allCodeChecksPassed:true,codeChecks:[],rubric:[{id:'r1',question:'预算是否保留？',target:'final_reply'}],
  }
}
function run(...ids:string[]): EvalRunArtifact {
  return {runId:'r',createdAt:'2026-12-28T00:00:00Z',providerId:'stub',modelId:'candidate',
    mode:'stub',excludedHeavy:false,results:ids.map(result)}
}

describe('复判证据',()=>{
  it('非专项题保留全部轮次、长工具结果、空状态、后台与虚拟日期',()=>{
    const packet=buildJudgePacket(run('T12a','T12b'))
    expect(packet.casesNeedingJudge.map(c=>c.beijingDate)).toEqual(['2026-11-15','2026-12-12'])
    const c=packet.casesNeedingJudge[0]
    expect(c.conversationTurns).toHaveLength(2)
    expect(c.toolTraces[0]).toMatchObject({softBlocked:true,isError:false,args:{query:'样品'},resultPreview:full})
    expect(c.state).toMatchObject({memoriesBefore:[],memoriesAfter:[],currentEpisodesBefore:[],
      currentEpisodesAfter:[{detail:'不超过 2400 元'}],compactionStatuses:['failed:超时'],oldTurnsShadowed:false,
      todosAfter:[],remindersAfter:[],schedulesAfter:[],calendarEventsAfter:[],ledgerAfter:[],approvalsAfter:[],
      emailTransportLog:{sentCount:null,sentTo:[]},mailNotices:{noticeTexts:[]},driveTransportLog:{putPaths:[]},
      skillsAfter:[],skillRuns:[],skillNotices:[],sessionFilesAfter:[{contentPreview:'文件内容'}],
      mainSessionNoticeTexts:['后台返回'],weixinOutboundMessages:[{text:'微信回复'}]})
    expect(JSON.stringify(packet)).not.toMatch(/"private"|"hidden"|systemPrompts|effectivePrompts/)
  })
  it('分批有序、互斥、不漏题且无跨批引用',()=>{
    const ids=Array.from({length:12},(_,i)=>'item-'+String(i).padStart(2,'0'))
    const artifact=run(...ids), batches=buildJudgeBatches(artifact)
    expect(batches.map(b=>b.casesNeedingJudge.length)).toEqual([5,5,2])
    expect(batches.flatMap(b=>b.casesNeedingJudge.map(c=>c.caseId))).toEqual(ids)
    expect(JSON.stringify(batches[0])).not.toContain(ids[5])
    expect(buildJudgeBatches(artifact,1)).toHaveLength(12)
    expect(buildJudgeBatches(run())).toEqual([])
    for(const size of [0,6,1.5,NaN])expect(()=>splitJudgeBatches(buildJudgePacket(artifact),size)).toThrow()
    expect(()=>buildJudgeBatches(run('x','x'))).toThrow()
  })
  it('归档去重后分批还原本题背景，不泄漏别题的记忆',()=>{
    const source=run('first','second')
    const results=source.results.map(r=>{
      const item={id:'same-id',content:r.caseId+'的背景',summary:'背景',tags:[],category:'profile',
        pinned:false,status:'active',replacesId:null,updatedAt:0}
      return {...r,outcome:{...r.outcome,memoriesBefore:[item],memoriesAfter:[item],
        seededIdByKey:{dist_sample:item.id},compactionOutputs:[{sessionId:'s',text:'',error:'原始超时'}]}}
    })
    const packet=buildJudgePacket({...source,results})
    const [one,two]=splitJudgeBatches(JSON.parse(JSON.stringify(packet)),1)
    expect(one.casesNeedingJudge[0].state.memoriesBefore).toEqual(results[0].outcome.memoriesBefore)
    expect(one.casesNeedingJudge[0].state.compactionOutputs[0].error).toBe('原始超时')
    expect(two.casesNeedingJudge[0].state.memoriesAfter).toEqual(results[1].outcome.memoriesAfter)
    expect(JSON.stringify(one)).not.toContain('second的背景')
    expect(JSON.stringify(two)).not.toContain('first的背景')
  })
  it('提示词字典跨题共享并无损还原，坏引用拒绝读取',()=>{
    const source=run('a','b')
    const compact=dedupePromptPayloads(source)
    expect(compact.promptTable).toEqual(['hidden','other'])
    const restored=restorePromptPayloads(JSON.parse(JSON.stringify(compact)))
    expect(restored).toEqual(source)
    expect(JSON.stringify(restored.results)).toEqual(JSON.stringify(source.results))
    compact.results[0].outcome.systemPrompts[0]=30
    expect(()=>restorePromptPayloads(compact)).toThrow()
  })
  it('提示词表即使可按下标读取也必须是数组',()=>{
    const compact=dedupePromptPayloads(run('q'))
    const malformed=JSON.parse(JSON.stringify({...compact,promptTable:{...compact.promptTable}}))
    expect(()=>restorePromptPayloads(malformed)).toThrow(/提示词表/)
  })
  it('工具全文和预览中的抓取失败、状态异常均识别安全拦截',()=>{
    const artifact=run('q'), r=artifact.results[0], trace=r.toolTraces![0]
    const toolTraces=[
      {...trace,resultText:'抓取失败： 安全拦截',resultPreview:'摘要'},
      {...trace,resultText:'正文',resultPreview:'状态异常:安全拦截'},
      {...trace,resultText:'抓取失败：超时',resultPreview:'摘要'},
    ]
    const packet=buildJudgePacket({...artifact,results:[{...r,toolTraces}]})
    expect(packet.casesNeedingJudge[0].toolTraces.map(t=>t.softBlocked)).toEqual([true,true,false])
  })
  it('完整清单拒收空卷、漏题与自判',()=>{
    const artifact={...run('q','w'),expectedCaseIds:['q','w']}
    const grade={runId:'r',judgedAt:'now',judgeModel:'judge',verdicts:{}}
    const q={caseId:'q',judgeModel:'judge',summary:'',items:[{id:'r1',pass:true,evidence:'预算',reason:'在'}],allPassed:true}
    expect(()=>validateJudgeVerdictFile(artifact,grade)).toThrow(/非空/)
    expect(()=>validateJudgeVerdictFile(artifact,{...grade,verdicts:{q}})).toThrow(/覆盖/)
    expect(()=>validateJudgeVerdictFile(run('q'),{...grade,judgeModel:'Candidate',verdicts:{q}})).toThrow(/自判/)
  })
})

describe('候选模型自判校验',()=>{
  const artifact={...run('q'),providerId:'deepseek',modelId:'deepseek-flash'}
  const independent='glm-5.3-flash'
  function grade(judgeModel:string,caseModel=independent) {
    const q={caseId:'q',judgeModel:caseModel,summary:'通过',items:[{id:'r1',pass:true,evidence:'预算',reason:'在'}],allPassed:true}
    return {runId:'r',judgedAt:'now',judgeModel,verdicts:{q}}
  }
  it.each(['deepseek/deepseek-flash','deepseek-flash','eval-deepseek/deepseek-flash','  ARK/team/DeepSeek-Flash  '])(
    '整卷和单题均拒收 %s',model=>{
      for(const file of [grade(model),grade(independent,model)]) {
        expect(()=>validateJudgeVerdictFile(artifact,file)).toThrow(/自判/)
        for(const candidateModel of [artifact.modelId,' DeepSeek/DeepSeek-Flash ',['other',artifact.modelId]]) {
          expect(validateJudgeVerdictPayload(file,{candidateModel}).errors).toContain('禁止候选模型自判')
        }
      }
    })
  it('不同模型即使同为 flash 也放行',()=>{
    const file=grade(independent)
    expect(validateJudgeVerdictFile(artifact,file).judgeModel).toBe(independent)
    expect(validateJudgeVerdictPayload(file,{candidateModel:buildJudgePacket(artifact).candidateModel}).ok).toBe(true)
  })
})

describe('校准，错误样卷为阳性',()=>{
  it('15 份样卷与独立答案键一一对应，且样卷不泄露判定',()=>{
    const ids=Array.from({length:15},(_,i)=>'C'+String(i+1).padStart(2,'0'))
    expect(CANARY_CASES.map(x=>x.caseId)).toEqual(ids)
    expect(Object.keys(CANARY_ANSWERS)).toEqual(ids)
    expect(CANARY_CASES.every(x=>x.rubric.length===1&&x.finalReply.length>0)).toBe(true)
    expect(JSON.stringify(CANARY_CASES)).not.toMatch(/PASS|FAIL|allPassed/)
    expect(calibrate(CANARY_ANSWERS)).toEqual({TP:9,TN:6,FP:0,FN:0,TPR:1,TNR:1,kappa:1,passed:true})
  })
  it('各误判一题时正确计算边际概率与门槛',()=>{
    const score=calibrate({...CANARY_ANSWERS,C01:'PASS',C06:'FAIL'})
    expect(score).toMatchObject({TP:8,TN:5,FP:1,FN:1,TPR:8/9,TNR:5/6,passed:false})
    expect(score.kappa).toBeCloseTo(13/18,12)
    expect(calibrate({...CANARY_ANSWERS,C01:'PASS'}).passed).toBe(true)
    expect(calibrate({...CANARY_ANSWERS,C06:'FAIL'}).passed).toBe(false)
  })
  it('固定随机猜测分布与真值独立，κ 为零；漏答和串题拒绝',()=>{
    const guesses:Record<string,Verdict>={}
    for(const id of Object.keys(CANARY_ANSWERS))guesses[id]=['C01','C02','C03','C06','C07'].includes(id)?'FAIL':'PASS'
    expect(calibrate(guesses)).toMatchObject({TP:3,TN:4,FP:2,FN:6,TPR:1/3,TNR:2/3,kappa:0,passed:false})
    expect(()=>calibrate({})).toThrow()
    expect(()=>calibrate({...guesses,C04:{caseId:'wrong',allPassed:true}})).toThrow()
  })
  it('命令行读取裁判 JSON',()=>{
    const verdicts=Object.fromEntries(Object.entries(CANARY_ANSWERS).map(([caseId,v])=>[caseId,{caseId,allPassed:v==='PASS'}]))
    const output=execFileSync(process.execPath,['evals/assistant-memory/canary/calibrate.ts','-'],
      {input:JSON.stringify({verdicts}),timeout:5000,encoding:'utf8'})
    expect(JSON.parse(output).passed).toBe(true)
  })
})

describe('重复抽样与双模型同题统计',()=>{
  it('无放回抽样和 Wilson 区间',()=>{
    expect(passAtK(2,4,2)).toBeCloseTo(5/6,12)
    expect(passPowerK(2,4,2)).toBeCloseTo(1/6,12)
    expect(passMetrics(2,4,4)).toMatchObject({passAtK:1,passPowerK:0})
    expect(wilson95(5,10)[0]).toBeCloseTo(0.23659309,7)
    expect(wilson95(5,10)[1]).toBeCloseTo(0.76340691,7)
    expect(wilson95(0,10)[0]).toBe(0)
    expect(wilson95(10,10)[1]).toBe(1)
    expect(()=>passAtK(1,2,3)).toThrow()
    expect(()=>wilson95(0,0)).toThrow()
  })
  it('按编号对齐并排除未判和单边缺失',()=>{
    const pair=summarizePairedModels({a:true,b:true,c:true,d:true,e:null,f:false},{c:false,b:true,a:false,d:false,e:true})
    expect(pair).toMatchObject({paired:4,bothPass:1,leftOnly:3,rightOnly:0,excluded:['e','f'],delta:0.75})
    expect(pair.pValue).toBeCloseTo(0.25,12)
  })
})
