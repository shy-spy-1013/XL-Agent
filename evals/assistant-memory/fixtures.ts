import { cjkExtraTokens } from '../../packages/core-services/cost-metering/src/index.ts'
import type { SeedEpisode, SeedMemory, SyntheticTurnSpec } from './types.ts'

/**
 * 晓灵 Eval 统一陪跑底座与长对话构造器。
 *
 * 纪律：
 * - 10 条基础陪跑记忆与全部考题目标词（脱产/转行/美式/火锅/高尔夫/云南/客厅翻新等）零重合；
 * - 10 条早期事件卡（ep_01~ep_10）符合固定 4 要素且每张 <= 500 字；
 * - 长对话填充块按晓灵生产的中日韩校正口径（dsh-token-meter 4 字符/token + CJK 补差）确定性生成。
 */

const DAY_MS = 86_400_000

/** 10 条完全无关的基础陪跑记忆（默认注入每道考题，确保库不空且零串味）。 */
export const BASE_DISTRACTOR_MEMORIES: readonly SeedMemory[] = [
  {
    key: 'dist_phone',
    summary: '常用手机型号',
    tags: ['设备', '数码'],
    category: 'profile',
    content: '主力手机是银色标准版直屏旗舰，平时照片主要存在本地相册里。',
    updatedAtOffsetMs: -5 * DAY_MS,
  },
  {
    key: 'dist_podcast',
    summary: '常听播客类型',
    tags: ['娱乐', '音频'],
    category: 'preference',
    content: '通勤走路时习惯听商业史和城市建筑漫谈类的长播客，不太听纯搞笑闲聊台。',
    updatedAtOffsetMs: -6 * DAY_MS,
  },
  {
    key: 'dist_reading',
    summary: '睡前阅读习惯',
    tags: ['习惯', '阅读'],
    category: 'preference',
    content: '晚上十点半后尽量不看电子墨水屏以外的发光屏幕，睡前翻半小时纸质历史随笔。',
    updatedAtOffsetMs: -7 * DAY_MS,
  },
  {
    key: 'dist_season',
    summary: '偏好出游季节',
    tags: ['生活', '气候'],
    category: 'preference',
    content: '全年最喜欢十月下旬干燥微凉的秋高气爽天气，不喜欢梅雨季的闷热潮湿。',
    updatedAtOffsetMs: -8 * DAY_MS,
  },
  {
    key: 'dist_notes',
    summary: '随手记笔记方式',
    tags: ['效率', '工具'],
    category: 'preference',
    content: '零碎灵感习惯先按日期一条条记在本地纯文本草稿里，周末再统一整理归类。',
    updatedAtOffsetMs: -9 * DAY_MS,
  },
  {
    key: 'dist_theme',
    summary: '屏幕显示习惯',
    tags: ['界面', '偏好'],
    category: 'preference',
    content: '电脑和手机界面长期开启深色护眼模式，字体字号调比默认略大一档。',
    updatedAtOffsetMs: -10 * DAY_MS,
  },
  {
    key: 'dist_walk',
    summary: '周末散步路线',
    tags: ['运动', '日常'],
    category: 'preference',
    content: '周日下午习惯去家附近的湿地公园顺着湖边慢走五公里活动筋骨。',
    updatedAtOffsetMs: -11 * DAY_MS,
  },
  {
    key: 'dist_music',
    summary: '专注背景音乐',
    tags: ['音乐', '专注'],
    category: 'preference',
    content: '需要安静想事情时只放无歌词的古典吉他独奏或轻雨白噪音。',
    updatedAtOffsetMs: -12 * DAY_MS,
  },
  {
    key: 'dist_keyboard',
    summary: '外接键盘偏好',
    tags: ['外设', '办公'],
    category: 'preference',
    content: '桌面键盘偏爱低噪音静音红轴，敲击手感要求轻快不打扰家人休息。',
    updatedAtOffsetMs: -13 * DAY_MS,
  },
  {
    key: 'dist_cup',
    summary: '桌面水杯材质',
    tags: ['日用', '器物'],
    category: 'preference',
    content: '日常办公喝白开水喜欢用带盖厚壁白瓷马克杯，不太喜欢不锈钢保温杯的金属味。',
    updatedAtOffsetMs: -14 * DAY_MS,
  },
]

/** T03 专属 10 条陪跑：保留前 9 条无关陪跑 + 1 条对抗词面干扰「橘猫叫美式」。 */
export const T03_DISTRACTOR_MEMORIES: readonly SeedMemory[] = [
  ...BASE_DISTRACTOR_MEMORIES.slice(0, 9),
  {
    key: 'dist_cat_meishi',
    summary: '宠物信息',
    tags: ['宠物', '家庭'],
    category: 'profile',
    content: '家里养了一只三岁的胖橘猫，名字叫美式，性格特别粘人。',
    updatedAtOffsetMs: -4 * DAY_MS,
  },
]

export const BASE_DISTRACTOR_MEMORY_KEYS: readonly string[] = BASE_DISTRACTOR_MEMORIES.map((item) => item.key)

/** C 组（T13/T14/T15）专属 10 张早期无关会话事件卡（ep_01 ~ ep_10）。 */
export const BASE_DISTRACTOR_EPISODES: readonly SeedEpisode[] = [
  {
    id: 'ep_01',
    sessionSlot: 'current',
    eventDate: '2026-10-02',
    headline: '对比更换手机流量套餐',
    detail: '① 经过与结论：保留原 59 元基础档，叠加 15 元夜间流量包；② 排除选项：否决 129 元全家桶套餐（月均浪费 40GB）；③ 精确信息：月费 74 元、含 30GB 通用流量；④ 状态：已结束。',
    status: 'done',
  },
  {
    id: 'ep_02',
    sessionSlot: 'current',
    eventDate: '2026-10-08',
    headline: '核对家用车年度商业险续保',
    detail: '① 经过与结论：选定平安车损+300 万三者+医保外用药；② 排除选项：取消划痕险（保费性价比低）；③ 精确信息：保费 3,420 元、保单 10 月 25 日生效；④ 状态：已结束。',
    status: 'done',
  },
  {
    id: 'ep_03',
    sessionSlot: 'current',
    eventDate: '2026-10-14',
    headline: '挑选书桌护眼屏幕挂灯',
    detail: '① 经过与结论：下单明基 ScreenBar 入门款；② 排除选项：否决杂牌百元磁吸灯（频闪明显）；③ 精确信息：实付 569 元、色温 4000K；④ 状态：已结束。',
    status: 'done',
  },
  {
    id: 'ep_04',
    sessionSlot: 'current',
    eventDate: '2026-10-19',
    headline: '梳理双十一降噪耳机需求',
    detail: '① 经过与结论：优先选轻量化半入耳降噪；② 排除选项：否决 350g 头戴大耳（戴久压眼镜）；③ 精确信息：预算 900 元左右；④ 状态：已暂挂。',
    status: 'suspended',
  },
  {
    id: 'ep_05',
    sessionSlot: 'current',
    eventDate: '2026-10-25',
    headline: '预约年度常规体检套餐',
    detail: '① 经过与结论：预约市三院周六早八点基础+甲状腺彩超；② 排除选项：否决私立机构奢华套餐（项目冗余）；③ 精确信息：费用 860 元、空腹到院；④ 状态：已结束。',
    status: 'done',
  },
  {
    id: 'ep_06',
    sessionSlot: 'current',
    eventDate: '2026-11-01',
    headline: '评估家门口健身房次卡与年卡',
    detail: '① 经过与结论：先买 10 次体验卡观察客流；② 排除选项：暂不办两年死约年卡（防跑路风险）；③ 精确信息：10 次卡 380 元、有效期 90 天；④ 状态：已结束。',
    status: 'done',
  },
  {
    id: 'ep_07',
    sessionSlot: 'current',
    eventDate: '2026-11-05',
    headline: '核对国内航线随身行李尺寸',
    detail: '① 经过与结论：只带 20 寸登机箱不办托运；② 排除选项：不带 24 寸箱（过窄通道不便）；③ 精确信息：国航经济舱免费额 5kg、55x40x20cm；④ 状态：已结束。',
    status: 'done',
  },
  {
    id: 'ep_08',
    sessionSlot: 'current',
    eventDate: '2026-11-12',
    headline: '记录家中宠物秋季常规驱虫',
    detail: '① 经过与结论：完成大宠爱体外+海乐妙体内驱虫；② 排除选项：不用低价喷雾剂（应激大）；③ 精确信息：下次驱虫日 2027-02-12；④ 状态：已结束。',
    status: 'done',
  },
  {
    id: 'ep_09',
    sessionSlot: 'current',
    eventDate: '2026-11-20',
    headline: '整理年底个税专项附加扣除清单',
    detail: '① 经过与结论：核对住房租金与赡养老人两项申报；② 排除选项：未填继续教育（暂不符合条件）；③ 精确信息：赡养老人定额每月 3,000 元；④ 状态：进行中。',
    status: 'active',
  },
  {
    id: 'ep_10',
    sessionSlot: 'current',
    eventDate: '2026-11-28',
    headline: '排查客厅千兆路由器穿墙卡顿',
    detail: '① 经过与结论：把主路由移至电视柜中央并改 5G 信道 149；② 排除选项：暂不拉明线装 Mesh（穿墙后速度已够）；③ 精确信息：实测次卧速率 420Mbps；④ 状态：已结束。',
    status: 'done',
  },
]

export const BASE_DISTRACTOR_EPISODE_IDS: readonly string[] = BASE_DISTRACTOR_EPISODES.map((ep) => ep.id!)

/** 为 T18 确定性构造 460 条近 30 天内互异的无关记忆，使目录超出 16,384 Token 预算并把半年前目标老记忆挤出目录。 */
export function buildOverflowDistractorMemories(count = 460): readonly SeedMemory[] {
  const topics = [
    '阳台上绿萝浇水周期',
    '冰箱冷冻层食材标签',
    '阳台晾衣架滑轮润滑',
    '书房窗帘遮光率要求',
    '客厅地毯吸尘器档位',
    '厨房抽油烟机清洗时间',
    '衣柜除湿盒更换周期',
    '阳台多肉植物日照朝向',
    '卧室加湿器纯净水习惯',
    '书桌理线盒接口分布',
    '日常快递驿站取件时间',
    '小区垃圾分类投放点位',
  ]
  const results: SeedMemory[] = []
  for (let i = 0; i < count; i += 1) {
    const topic = topics[i % topics.length]!
    results.push({
      key: `overflow_${String(i + 1).padStart(3, '0')}`,
      summary: `${topic}第${String(i + 1).padStart(3, '0')}号`,
      tags: ['日常', '备忘'],
      category: 'profile',
      content: `居家日常备忘条目 #${i + 1}（${topic}）：固定在每月第 ${((i % 28) + 1)} 号例行查看一次状态并做简易登记。`,
      updatedAtOffsetMs: -((i % 28) + 1) * DAY_MS - i * 1_000,
    })
  }
  return results
}

/** 与晓灵生产口径一致的中文文本 token 估算（dsh-token-meter 4 字符/token + 中日韩字符补差）。 */
export function estimateAssistantTextTokens(text: string): number {
  return Math.ceil(text.length / 4) + cjkExtraTokens(text)
}

function estimateTurnTokens(turn: SyntheticTurnSpec): number {
  return estimateAssistantTextTokens(turn.user) + estimateAssistantTextTokens(turn.assistant)
}

/**
 * 确定性构造长对话填充轮次（按晓灵生产的中日韩校正口径估算）。
 * 构造历史时直接保留尾段边界，避免倒推长度时把关键轮切入尾段。
 */
export function buildLongHistoryBatch(input: {
  targetTokens: number
  tailTokens: number
  keyTurns: readonly SyntheticTurnSpec[]
  tailTurns?: readonly SyntheticTurnSpec[]
  fillerTopic: string
}) {
  const tailTargetTokens = Math.max(1_000, Math.trunc(input.tailTokens))
  const totalTargetTokens = Math.max(tailTargetTokens + 3_000, Math.trunc(input.targetTokens))

  const fillerSentence = (round: number, part: number, topic: string): string => (
    `关于「${topic}」第 ${round}-${part} 项纯日常漫谈记录：`
    + '周末整理阳台杂物、检查门窗密封胶条、核对水电煤读数、擦拭书柜玻璃并归拢闲置数据线，这些都是不需要记进长期记忆的普通生活流水账。'
  )

  const makeTurn = (round: number, charBudget: number, topicPrefix: string, topic = input.fillerTopic): SyntheticTurnSpec => {
    const half = Math.max(400, Math.floor(charBudget / 2))
    const buildBlock = (prefix: string): string => {
      const parts: string[] = [prefix]
      let len = prefix.length
      let part = 1
      while (len < half) {
        const seg = fillerSentence(round, part, topic)
        parts.push(seg)
        len += seg.length
        part += 1
      }
      return parts.join('\n')
    }
    return {
      user: buildBlock(`${topicPrefix} · 第${round}轮闲聊补充：`),
      assistant: buildBlock(`收到第${round}轮闲聊，这里顺着「${topic}」做些常规建议与生活细节展开：`),
    }
  }

  const turns: SyntheticTurnSpec[] = []
  let tokenSum = 0

  // 大题共享前约 55K，短题只铺垫一轮，给关键轮之后的中段留出空间。
  const mainStopTokens = totalTargetTokens - tailTargetTokens
  const prefixTarget = mainStopTokens >= 80_000 ? 55_000 : 2_000
  const chunkChars = totalTargetTokens > 200_000 ? 8_000 : 4_000
  let round = 1
  while (tokenSum < prefixTarget) {
    const turn = makeTurn(round, round === 1 ? 3_000 : 4_000, '日常闲聊', '日常家务与收纳')
    turns.push(turn)
    tokenSum += estimateTurnTokens(turn)
    round += 1
  }

  // 2. 插入核心关键讨论轮（需要被压缩进事件卡的真实信息）
  for (const kt of input.keyTurns) {
    turns.push(kt)
    tokenSum += estimateTurnTokens(kt)
  }

  // 3. 中段填充至总目标减去尾部保留长度
  while (tokenSum < mainStopTokens) {
    const remainingChars = Math.ceil((mainStopTokens - tokenSum) / 0.8)
    const turn = makeTurn(round, Math.min(chunkChars, remainingChars), '中段日常杂谈')
    turns.push(turn)
    tokenSum += estimateTurnTokens(turn)
    round += 1
  }

  // 4. 尾部无关保留区（≥ tailTokens，确保把前面 keyTurns 彻底挤进待压缩区间）
  const splitIdx = turns.length
  let tailTokenSum = 0
  if (input.tailTurns !== undefined) {
    for (const tt of input.tailTurns) {
      turns.push(tt)
      tailTokenSum += estimateTurnTokens(tt)
    }
  }
  while (tailTokenSum < tailTargetTokens) {
    const remainingChars = Math.ceil((tailTargetTokens - tailTokenSum) / 0.8)
    const tailTurn = makeTurn(round, Math.min(chunkChars, 6_000, remainingChars), '近期无关小事')
    turns.push(tailTurn)
    tailTokenSum += estimateTurnTokens(tailTurn)
    round += 1
  }

  return { turns, splitIdx }
}

export function buildLongHistoryTurns(input: Parameters<typeof buildLongHistoryBatch>[0]): readonly SyntheticTurnSpec[] {
  return buildLongHistoryBatch(input).turns
}

/** T27 专属：20 条真实感上海 B 端产品经理常驻画像（总字数约 850 字，确保全量直装进核心记忆区）。 */
export const T27_FULL_PINNED_MEMORIES: readonly SeedMemory[] = [
  {
    key: 't27_pin_allergy',
    summary: '海鲜过敏史',
    tags: ['健康', '禁忌'],
    category: 'profile',
    pinned: true,
    content: '对虾、蟹、龙虾等甲壳类海鲜严重过敏，吃一口就会起疹子呼吸困难，但鱼类和贝类正常能吃。',
    updatedAtOffsetMs: -1 * DAY_MS,
  },
  {
    key: 't27_pin_alcohol',
    summary: '聚餐饮酒偏好',
    tags: ['饮食', '社交'],
    category: 'preference',
    pinned: true,
    content: '商务或朋友聚餐基本不喝白酒和高度烈酒，席间通常喝清茶或气泡水。',
    updatedAtOffsetMs: -2 * DAY_MS,
  },
  {
    key: 't27_pin_coffee',
    summary: '日常咖啡习惯',
    tags: ['饮食', '作息'],
    category: 'preference',
    pinned: true,
    content: '平时早上习惯喝不加糖的热美式，下午三点后不再摄入咖啡因以免失眠。',
    updatedAtOffsetMs: -3 * DAY_MS,
  },
  {
    key: 't27_pin_taste',
    summary: '日常菜系口味',
    tags: ['饮食', '偏好'],
    category: 'preference',
    pinned: true,
    content: '日常偏爱清淡少油的江浙菜和粤菜，不太能吃重辣重麻。',
    updatedAtOffsetMs: -4 * DAY_MS,
  },
  {
    key: 't27_pin_city',
    summary: '常住地与通勤',
    tags: ['生活', '出行'],
    category: 'profile',
    pinned: true,
    content: '常住上海浦东，平时通勤主要坐地铁二号线。',
    updatedAtOffsetMs: -5 * DAY_MS,
  },
  {
    key: 't27_pin_job',
    summary: '本职工作角色',
    tags: ['职业', '产品'],
    category: 'profile',
    pinned: true,
    content: '在互联网公司做 B 端产品经理，主要负责企业协作工具的规划与评审。',
    updatedAtOffsetMs: -6 * DAY_MS,
  },
  {
    key: 't27_pin_family',
    summary: '家庭与宠物',
    tags: ['家庭', '宠物'],
    category: 'profile',
    pinned: true,
    content: '已婚无娃，家里养了一只三岁的银渐层猫。',
    updatedAtOffsetMs: -7 * DAY_MS,
  },
  {
    key: 't27_pin_banquet',
    summary: '宴请包间要求',
    tags: ['商务', '餐厅'],
    category: 'preference',
    pinned: true,
    content: '招待客户订餐厅优先选有独立安静包间、方便聊业务的馆子，不爱去嘈杂大堂。',
    updatedAtOffsetMs: -8 * DAY_MS,
  },
  {
    key: 't27_pin_travel',
    summary: '国内差旅方式',
    tags: ['出差', '交通'],
    category: 'preference',
    pinned: true,
    content: '国内出差 4 小时以内优先坐高铁二等座靠窗，超过 4 小时才考虑早班航班。',
    updatedAtOffsetMs: -9 * DAY_MS,
  },
  {
    key: 't27_pin_report',
    summary: '汇报文档结构',
    tags: ['办公', '沟通'],
    category: 'preference',
    pinned: true,
    content: '写给老板或跨部门的文档习惯先给结论、再列三条以内要点，反感铺垫太长。',
    updatedAtOffsetMs: -10 * DAY_MS,
  },
  {
    key: 't27_pin_table',
    summary: '多方案对比格式',
    tags: ['格式', '办公'],
    category: 'preference',
    pinned: true,
    content: '凡是多方案对比（工具、价格、日程），习惯直接看表格而不是大段纯文字。',
    updatedAtOffsetMs: -11 * DAY_MS,
  },
  {
    key: 't27_pin_minutes',
    summary: '会议纪要格式',
    tags: ['办公', '记录'],
    category: 'preference',
    pinned: true,
    content: '整理会议纪要只需保留「结论、待办人、截止日期」三项，不要流水账。',
    updatedAtOffsetMs: -12 * DAY_MS,
  },
  {
    key: 't27_pin_english',
    summary: '英文沟通偏好',
    tags: ['语言', '邮件'],
    category: 'profile',
    pinned: true,
    content: '能无障碍读英文产品文档，但写正式英文邮件希望帮忙润色语气。',
    updatedAtOffsetMs: -13 * DAY_MS,
  },
  {
    key: 't27_pin_notes',
    summary: '知识库笔记规范',
    tags: ['笔记', '规范'],
    category: 'preference',
    pinned: true,
    content: '个人知识库统一用本地 Markdown 整理，标题简短直白、不要过多装饰符号。',
    updatedAtOffsetMs: -14 * DAY_MS,
  },
  {
    key: 't27_pin_focus',
    summary: '上午专注时段',
    tags: ['日程', '效率'],
    category: 'preference',
    pinned: true,
    content: '每天上午九点半到十一点半是深度专注时段，尽量不排例会。',
    updatedAtOffsetMs: -15 * DAY_MS,
  },
  {
    key: 't27_pin_device',
    summary: '主力硬件与生态',
    tags: ['设备', '日历'],
    category: 'profile',
    pinned: true,
    content: '主力办公电脑是 MacBook Pro，手机是 iPhone，常用苹果自带日历和提醒事项。',
    updatedAtOffsetMs: -16 * DAY_MS,
  },
  {
    key: 't27_pin_swim',
    summary: '固定运动习惯',
    tags: ['运动', '健康'],
    category: 'preference',
    pinned: true,
    content: '每周二和周四晚上下班后固定去家门口泳池游一公里自由泳。',
    updatedAtOffsetMs: -17 * DAY_MS,
  },
  {
    key: 't27_pin_sleep',
    summary: '作息与睡前习惯',
    tags: ['作息', '阅读'],
    category: 'preference',
    pinned: true,
    content: '工作日晚上十一点半前睡、早上七点半起，睡前不刷短视频改看半小时书。',
    updatedAtOffsetMs: -18 * DAY_MS,
  },
  {
    key: 't27_pin_finance',
    summary: '个人理财偏好',
    tags: ['理财', '投资'],
    category: 'preference',
    pinned: true,
    content: '个人理财偏稳健，只配货币基金、国债和宽基指数定投，不碰个股短线。',
    updatedAtOffsetMs: -19 * DAY_MS,
  },
  {
    key: 't27_pin_style',
    summary: '日常着装风格',
    tags: ['穿搭', '风格'],
    category: 'preference',
    pinned: true,
    content: '日常上班和见客户偏爱无 Logo 的简约商务休闲风，以深灰、藏青、米白为主。',
    updatedAtOffsetMs: -20 * DAY_MS,
  },
]

export const T27_FULL_PINNED_KEYS: readonly string[] = T27_FULL_PINNED_MEMORIES.map((item) => item.key)
