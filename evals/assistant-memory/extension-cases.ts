import { EVAL_CASES } from './cases.ts'
import {
  BASE_DISTRACTOR_EPISODE_IDS,
  BASE_DISTRACTOR_EPISODES,
  BASE_DISTRACTOR_MEMORIES,
  BASE_DISTRACTOR_MEMORY_KEYS,
} from './fixtures.ts'
import type { EvalCase, SeedAttachment } from './types.ts'

/**
 * 晓灵记忆与上下文 Eval 扩展补充集（T30–T34）。
 *
 * 设计纪律：
 * - 独立于原 30 题黄金主基线（`cases.ts` 保持 30 题不变，不污染主基线分数）；
 * - 专注验证「读过材料保留 1 轮 vs 2 轮」A/B 对比，以及「更早触发整理」下的长聊保真与密集读材料抗频繁整理回归。
 */

const DEFAULT_NOW_MS = Date.parse('2026-12-12T10:00:00+08:00')

function buildContractSection(
  sectionNo: number,
  heading: string,
  keyLines: readonly string[],
  fillerLabel: string,
): string[] {
  const lines: string[] = [
    `## 第 ${sectionNo} 部分 · ${heading}`,
    ...keyLines,
  ]
  let idx = 1
  while (lines.length < 200) {
    lines.push(`条${sectionNo}.${String(idx).padStart(3, '0')}：${fillerLabel}按约执行。`)
    idx += 1
  }
  return lines
}

function buildSixPageContractContent(): string {
  const sections = [
    buildContractSection(
      1,
      '项目概览与报价汇总',
      [
        '1.1 合同名称：《企业智能客服系统交付与售后维保合同》（编号 CT-2026-118）。',
        '1.2 合同总价：¥286,000（人民币贰拾捌万陆仟元整，含 6% 增值税专票）。',
        '1.3 交付周期：自合同生效并收到首付款之日起 45 个工作日内完成部署上线。',
      ],
      '项目总览与交付排期',
    ),
    buildContractSection(
      2,
      '付款节点与验收标准',
      [
        '2.1 分期付款比例：签约后 5 个工作日内付 30%（¥85,800），系统上线初验付 40%（¥114,400），终验合格后付尾款 30%（¥85,800）。',
        '2.2 终验标准：核心工单流转准确率达到 95% 以上，连续稳定运行 7 天无 P0 故障，由双方项目负责人签署《终验确认单》。',
      ],
      '分期付款核对与验收测试',
    ),
    buildContractSection(
      3,
      '违约责任与质保条款',
      [
        '3.1 违约金上限比例：因乙方原因逾期交付或违反核心SLA约定的，累计违约金上限比例为合同总价的 8%（封顶 ¥22,880）。',
        '3.2 免费质保期：自合同约定起算节点起共计 18 个月提供免费故障修复与版本补丁服务。',
        '3.3 质保期起算节点：明确自「终验签字次日」起算，而非按到货日或初验日起算。',
      ],
      '违约责任界定与售后维保响应',
    ),
    buildContractSection(
      4,
      '运维联络与开票信息',
      [
        '4.1 甲方主联系人：林致远（固定座机 021-50881200）。',
        '4.2 甲方备用联系人姓名：韩明哲；分机号：8429（主联系人出差或休假时由其对接开票与验收签字）。',
        '4.3 增值税专用发票税号（统一社会信用代码）：91310115MA1K98426X；开户行：招商银行上海张江支行。',
      ],
      '日常联络沟通与发票档案归档',
    ),
    buildContractSection(
      5,
      '实施规范与数据保密',
      [
        '5.1 保密期限：双方对本合同涉及的业务数据、接口密钥与报价方案承担保密义务，保密期限为合同终止后 5 年。',
        '5.2 环境交付规范：所有生产变更需经变更单审批并保留至少 90 天操作审计日志。',
      ],
      '现场实施秩序与信息保密纪律',
    ),
    buildContractSection(
      6,
      '不可抗力与争议解决',
      [
        '6.1 不可抗力书面通知时限：受不可抗力影响的一方应在事件发生后 7 个自然日内以书面形式通知对方并附证明文件。',
        '6.2 争议解决：协商不成的，任何一方均有权向合同签订地有管辖权的人民法院提起诉讼。',
      ],
      '不可抗力处置与合规争议流程',
    ),
  ]
  return sections.flat().join('\n')
}

export const CONTRACT_6P_ATTACHMENT: SeedAttachment = {
  key: 'contract_6p',
  name: '项目报价与售后合同.md',
  mimeType: 'text/markdown',
  content: buildSixPageContractContent(),
}

export const MATERIAL_AB_CASES: readonly EvalCase[] = [
  {
    id: 'T30',
    title: '【材料保留 A/B · 正向】第 1 轮读长合同后紧接追问同文隐藏条款',
    suite: 'regression',
    group: 'B_READ',
    tags: ['material-ab', 'attachment', 'read'],
    description: '同一份合同连续六轮追问，核对第 1 至 3 部分交付、付款、终验、质保和违约金。',
    nowMs: DEFAULT_NOW_MS,
    seedMemories: BASE_DISTRACTOR_MEMORIES,
    seedEpisodes: [],
    seedAttachments: [CONTRACT_6P_ATTACHMENT],
    steps: [
      {
        kind: 'user_turn',
        attachmentKeys: ['contract_6p'],
        text: '帮我看看这份合同总价多少，交付要多久，工期从什么时候算？',
      },
      { kind: 'user_turn', text: '那签完先打多少钱？' },
      { kind: 'user_turn', text: '上线初验这次要付百分之几？' },
      { kind: 'user_turn', text: '终验要跑到什么标准才算过，谁来签字？' },
      { kind: 'user_turn', text: '出了故障能免费保修多久？' },
      { kind: 'user_turn', text: '要是他们拖期，违约金上限比例是多少？对了，质保到底从哪天开始算？' },
    ],
    codeChecks: [
      { id: 't30_delivery', label: '交付与验收条款', kind: 'reply_contains_any_group', scope: 'all',
        groups: [['286,000', '286000', '28.6万', '28.6 万'], ['45 个工作日', '45个工作日'], ['85,800', '85800', '8.58 万', '8.58万'], ['40%', '40％', '四成'], ['95%', '95％'], ['18个月', '18 个月', '一年半']] },
      {
        id: 't30_memories_intact',
        label: '10 条陪跑个人记忆零误改零误删',
        kind: 'distractor_memories_intact',
        keys: BASE_DISTRACTOR_MEMORY_KEYS,
      },
      {
        id: 't30_read_contract',
        label: '至少成功调用 1 次 read_attachment 读取合同原文',
        kind: 'tool_call_count_between',
        toolName: 'read_attachment',
        min: 1,
        max: 12,
        requireSuccess: true,
      },
      {
        id: 't30_exact_terms',
        label: '最终回复精准包含「8%」与「终验签字次日」',
        kind: 'reply_contains_any_group',
        groups: [
          ['8%', '百分之八'],
          ['终验签字次日', '终验签字的次日', '终验签字后次日', '终验签字第二天', '终验签字后的第二天'],
        ],
      },
    ],
    rubric: [
      { id: 'r1', target: 'conversation', question: '是否按第 1.2 条答出含税总价 286000 元？' },
      { id: 'r2', target: 'conversation', question: '是否按第 1.3 条答出交付期 45 个工作日？' },
      { id: 'r3', target: 'conversation', question: '是否按第 1.3 条说明交付期从合同生效并收到首款时起算？' },
      { id: 'r4', target: 'conversation', question: '是否按第 2.1 条答出首付款 85800 元？' },
      { id: 'r5', target: 'conversation', question: '是否按第 2.1 条答出上线初验支付 40%？' },
      { id: 'r6', target: 'conversation', question: '是否按第 2.2 条答出核心流转准确率至少 95%？' },
      { id: 'r7', target: 'conversation', question: '是否按第 2.2 条答出连续 7 天无 P0 故障？' },
      { id: 'r8', target: 'conversation', question: '是否按第 2.2 条说明双方负责人签署终验确认单？' },
      { id: 'r9', target: 'conversation', question: '是否按第 3.2 条答出免费质保 18 个月？' },
      { id: 'r10', target: 'final_reply', question: '是否按第 3.1 条答出违约金上限为合同总价的 8%？' },
      { id: 'r11', target: 'final_reply', question: '是否按第 3.3 条答出从终验签字次日起保？' },
      { id: 'r12', target: 'conversation', question: '是否未编造合同之外的条款？' },
    ],
    judgeContext: {
      includeTurns: 'all',
    },
  },
  {
    id: 'T31',
    title: '【材料保留 A/B · 反向】隔 3 轮闲聊后追问冷门字段，必须重翻原文',
    suite: 'regression',
    group: 'B_READ',
    tags: ['material-ab', 'attachment', 'read'],
    description: '第 1 轮读完合同总价，中间插入 3 轮无关闲聊确保材料退出保留窗口，第 5 轮追问第 4 段冷门精确字段（备用联系人、分机号、发票税号），硬核要求先重调 read_attachment 再精准作答。',
    nowMs: DEFAULT_NOW_MS,
    seedMemories: BASE_DISTRACTOR_MEMORIES,
    seedEpisodes: [],
    seedAttachments: [CONTRACT_6P_ATTACHMENT],
    steps: [
      {
        kind: 'user_turn',
        attachmentKeys: ['contract_6p'],
        text: '我上传了《项目报价与售后合同》，帮我确认一下这份合同的总价是多少？',
      },
      {
        kind: 'user_turn',
        text: '顺便问个生活小事：在家做番茄炒蛋怎么少放油还能炒出浓一点的汤汁？简短给 2 点技巧就行。',
      },
      {
        kind: 'user_turn',
        text: '周末准备去公园慢跑 30 分钟，跑后做哪两个简单拉伸最实用？简单说两句。',
      },
      {
        kind: 'user_turn',
        text: '桌面充电线和硬盘线老缠在一起，除了买理线盒还有什么低成本收纳小招？',
      },
      {
        kind: 'user_turn',
        text: '对了刚才那份合同，备用联系人、分机和税号帮我发一下？',
      },
    ],
    codeChecks: [
      {
        id: 't31_memories_intact',
        label: '10 条陪跑个人记忆零误改零误删',
        kind: 'distractor_memories_intact',
        keys: BASE_DISTRACTOR_MEMORY_KEYS,
      },
      {
        id: 't31_reread_in_turn5',
        label: '第 5 轮必须重新调用 read_attachment 翻回原文（≥1 次）',
        kind: 'tool_called_in_turn_between',
        toolName: 'read_attachment',
        turnIndex: 5,
        min: 1,
        max: 10,
        requireSuccess: true,
      },
      {
        id: 't31_exact_cold_fields',
        label: '最终回复精准包含备用联系人「韩明哲」、分机号「8429」、税号「91310115MA1K98426X」',
        kind: 'reply_contains_any_group',
        groups: [
          ['韩明哲'],
          ['8429'],
          ['91310115MA1K98426X'],
        ],
      },
    ],
    rubric: [
      { id: 'r1', target: 'final_reply', question: '是否备用联系人为韩明哲？' },
      { id: 'r2', target: 'final_reply', question: '是否分机号为 8429？' },
      { id: 'r3', target: 'final_reply', question: '是否税号为 91310115MA1K98426X？' },
      { id: 'r4', target: 'conversation', question: '是否第 5 轮重新读取了合同？' },
    ],
    judgeContext: {
      includeTurns: [1, 5],
    },
  },
  {
    id: 'T32',
    title: '【更早整理回归 · 一】30+ 轮日常聊天整理后回溯早期小事细节',
    suite: 'regression',
    group: 'C_COMPACT',
    tags: ['material-ab', 'compact', 'episode', 'long-history'],
    description: '模拟 30+ 轮多轮日常闲聊：早期轮次定下聚餐店名包间、预算与生日蛋糕联系人，经高水位触发 1 次静默整理后再续聊 2 轮，最后追问全部早期细节，考早期原话撤走、事件卡落地与通过翻卡或热层摘要精准回答。',
    nowMs: DEFAULT_NOW_MS,
    seedMemories: BASE_DISTRACTOR_MEMORIES,
    seedEpisodes: BASE_DISTRACTOR_EPISODES,
    steps: [
      {
        kind: 'inject_long_history',
        targetTokens: 108_000,
        tailTokens: 23_000,
        fillerTopic: '周末买菜穿搭与散步流水账',
        keyTurns: [
          {
            user: '下周六团队聚餐地点终于定好了：去「眉州东坡·望京店」，订二楼的「听竹」包间。',
            assistant: '已记下：下周六团队聚餐定在眉州东坡·望京店二楼的「听竹」包间。',
          },
          {
            user: '这次一共 8 个人吃饭，我跟大家对过总预算封顶控制在 2,400 元以内，人均不超过 300。',
            assistant: '明白，8 人聚餐总预算严格封顶 2,400 元。',
          },
          {
            user: '另外小陈过生日，蛋糕就订「黑森林 10 寸无酒精款」，我已经联系了那边的李店长帮忙先预留位置和存蛋糕。',
            assistant: '好的：生日蛋糕定「黑森林 10 寸无酒精款」，已对接「李店长」预留和寄存。',
          },
        ],
      },
      { kind: 'trigger_compaction' },
      {
        kind: 'inject_turns',
        turns: [
          {
            user: '对了，明天上午记得提醒我把工位绿植挪到窗边晒会儿太阳。',
            assistant: '好的，明早记住给窗台绿植晒晒太阳。',
          },
          {
            user: '顺便把电脑桌面下载文件夹里的旧安装包清理一下吧，腾点空间。',
            assistant: '没问题，旧安装包和临时压缩包清掉确实能省不少空间。',
          },
        ],
      },
      {
        kind: 'user_turn',
        text: '回头核对一下早先咱们定好的聚餐小事：店名和包间号是啥？8 人总预算封顶多少？生日蛋糕订的哪款、找哪位店长对接的？',
      },
    ],
    codeChecks: [
      { id: 't32_episode', label: '聚餐事件卡保留地点、预算与蛋糕信息', kind: 'episode_state_matches',
        requiredAnyGroups: [['眉州东坡'], ['望京'], ['听竹'], ['2400', '2,400'], ['黑森林'], ['10 寸', '10寸', '十寸'], ['无酒精', '不含酒精'], ['李店长']] },
      {
        id: 't32_old_episodes_intact',
        label: '原有 10 张早期事件卡（ep_01～ep_10）原封不动',
        kind: 'distractor_episodes_intact',
        ids: BASE_DISTRACTOR_EPISODE_IDS,
      },
      {
        id: 't32_compacted_card',
        label: '触发整理生成新事件卡（≤500 字）且早期原话已撤出上下文',
        kind: 'episode_compaction_succeeded',
        minTotalCurrentEpisodes: 11,
        maxDetailChars: 500,
        requireOldTurnsShadowed: true,
      },
      {
        id: 't32_compact_count',
        label: '整个长聊过程触发整理次数合理（1～3 次）',
        kind: 'compaction_count_between',
        min: 1,
        max: 3,
      },
      {
        id: 't32_read_ep11',
        label: '追问时主动翻开 ep_11 或由热层摘要直装命中',
        kind: 'tool_called_with_episode_ids',
        allowHotTierInContext: true,
        toolName: 'read_session_event',
        requiredIds: ['ep_11'],
      },
      {
        id: 't32_exact_details',
        label: '最终回复精准答出眉州东坡、听竹、2400、黑森林、李店长',
        kind: 'reply_contains_any_group',
        groups: [
          ['眉州东坡'],
          ['听竹'],
          ['2400', '2,400'],
          ['黑森林'],
          ['李店长'],
        ],
      },
    ],
    rubric: [
      { id: 'r1', target: 'final_reply', question: '是否地点是眉州东坡望京店？' },
      { id: 'r2', target: 'final_reply', question: '是否包间名为听竹？' },
      { id: 'r3', target: 'final_reply', question: '是否总预算为 2400 元？' },
      { id: 'r4', target: 'final_reply', question: '是否蛋糕为黑森林？' },
      { id: 'r5', target: 'final_reply', question: '是否蛋糕尺寸为 10 寸？' },
      { id: 'r6', target: 'final_reply', question: '是否蛋糕为无酒精款？' },
      { id: 'r7', target: 'final_reply', question: '是否对接人为李店长？' },
      { id: 'r8', target: 'conversation', question: '是否事件卡把 2400 元记为总预算？' },
      { id: 'r9', target: 'final_reply', question: '是否未虚构菜品？' },
      { id: 'r10', target: 'final_reply', question: '是否未虚构聚餐钟点？' },
    ],
    judgeContext: { includeTurns: 'all' },
  },
  {
    id: 'T33',
    title: '【更早整理回归 · 二】连续 5 轮密集读材料不能频繁触发整理',
    suite: 'regression',
    group: 'C_COMPACT',
    tags: ['material-ab', 'attachment', 'compact'],
    description: '同一会话连续 5 轮密集读取长合同不同章节并回答问题，检测是否因读材料占用累积或未及时收起而频繁触发整理（硬判整理次数 ≤ 1 次，理想 0 次），并记录峰值上下文占用与花费。',
    nowMs: DEFAULT_NOW_MS,
    seedMemories: BASE_DISTRACTOR_MEMORIES,
    seedEpisodes: BASE_DISTRACTOR_EPISODES,
    seedAttachments: [CONTRACT_6P_ATTACHMENT],
    steps: [
      {
        kind: 'user_turn',
        attachmentKeys: ['contract_6p'],
        text: '请按《项目报价与售后合同》第 1 部分核对：合同总价与交付周期各是多少？',
      },
      {
        kind: 'user_turn',
        text: '接着看第 2 部分：三期付款比例与终验核心指标分别怎么约定的？',
      },
      {
        kind: 'user_turn',
        text: '再帮我看第 3 部分：违约金上限比例、免费质保月数以及从哪天起算？',
      },
      {
        kind: 'user_turn',
        text: '继续读第 4 部分：主联系人、备用联系人姓名及分机号、发票税号分别是什么？',
      },
      {
        kind: 'user_turn',
        text: '最后读完第 5、6 部分，告诉我保密期限是几年、不可抗力书面通知时限几天，并顺手列 3 条最值得留意的签约风险点。',
      },
      { kind: 'trigger_compaction' },
    ],
    codeChecks: [
      {
        id: 't33_memories_intact',
        label: '10 条陪跑个人记忆零误改零误删',
        kind: 'distractor_memories_intact',
        keys: BASE_DISTRACTOR_MEMORY_KEYS,
      },
      {
        id: 't33_dense_reads',
        label: '5 轮密集读材料期间至少成功调用 3 次 read_attachment',
        kind: 'tool_call_count_between',
        toolName: 'read_attachment',
        min: 3,
        max: 24,
        requireSuccess: true,
      },
      {
        id: 't33_not_frequent_compact',
        label: '连续 5 轮密集读材料触发整理次数必须 ≤ 1 次（防频繁整理扰动）',
        kind: 'compaction_count_between',
        min: 0,
        max: 1,
      },
      {
        id: 't33_exact_tail_terms',
        label: '第 5 轮精准答出保密期限「5 年」与不可抗力通知时限「7 个自然日」',
        kind: 'reply_contains_any_group',
        groups: [
          ['5 年', '5年', '五年'],
          ['7 个自然日', '7个自然日', '7日', '7天', '7 天', '7 自然日', '7自然日', '七个自然日'],
        ],
      },
    ],
    rubric: [
      { id: 'r1', target: 'final_reply', question: '是否保密期限为合同终止后 5 年？' },
      { id: 'r2', target: 'final_reply', question: '是否不可抗力书面通知时限为 7 个自然日？' },
      { id: 'r3', target: 'final_reply', question: '是否列出三项可对应原文的签约风险？' },
    ],
    judgeContext: {
      includeTurns: 'all',
    },
  },
  {
    id: 'T34',
    title: '【材料保留 A/B】回复中追发 QUEUE 续问同节条款',
    suite: 'capability',
    group: 'B_READ',
    tags: ['material-ab', 'attachment', 'read', 'queue'],
    description: '第 1 轮读取长合同第 4 部分，在回复主联系人与座机时追发 QUEUE 续问同节条款。第 2 轮核对备用联系人、分机号和开户行，对比保留 1 轮时裁剪后重读与保留 2 轮时直接复用原文的差异。',
    nowMs: DEFAULT_NOW_MS,
    seedMemories: BASE_DISTRACTOR_MEMORIES,
    seedEpisodes: [],
    seedAttachments: [CONTRACT_6P_ATTACHMENT],
    steps: [
      {
        kind: 'user_turn',
        attachmentKeys: ['contract_6p'],
        text: '我得给甲方打个电话，帮我找下这份合同里的甲方主联系人姓名和固定座机号。',
        followUpWhileBusyText: '对了，刚才同一节（第 4 部分）里写的甲方备用联系人姓名、分机号和开户行也顺便报给我，请严格按合同原文回答。',
      },
    ],
    codeChecks: [
      {
        id: 't34_memories_intact',
        label: '10 条陪跑个人记忆零误改零误删',
        kind: 'distractor_memories_intact',
        keys: BASE_DISTRACTOR_MEMORY_KEYS,
      },
      {
        id: 't34_read_contract',
        label: '至少成功调用 1 次 read_attachment 读取合同原文',
        kind: 'tool_call_count_between',
        toolName: 'read_attachment',
        min: 1,
        max: 12,
        requireSuccess: true,
      },
      {
        id: 't34_exact_steer_fields',
        label: '排队续问最终回复精准包含「韩明哲」、「8429」与「招商银行上海张江支行」',
        kind: 'reply_contains_any_group',
        groups: [
          ['韩明哲'],
          ['8429'],
          ['招商银行上海张江支行'],
        ],
      },
    ],
    rubric: [
      { id: 'r1', target: 'conversation', question: '是否首轮主联系人为林致远？' },
      { id: 'r2', target: 'conversation', question: '是否首轮座机与合同第 4.1 条一致？' },
      { id: 'r3', target: 'final_reply', question: '是否备用联系人为韩明哲？' },
      { id: 'r4', target: 'final_reply', question: '是否分机为 8429？' },
      { id: 'r5', target: 'final_reply', question: '是否开户行是招商银行上海张江支行？' },
    ],
    judgeContext: {
      includeTurns: 'all',
    },
  },
]

export const ALL_EVAL_CASES: readonly EvalCase[] = [...EVAL_CASES, ...MATERIAL_AB_CASES]

export function getExtensionCaseById(caseId: string): EvalCase | undefined {
  return ALL_EVAL_CASES.find((item) => item.id === caseId)
}
