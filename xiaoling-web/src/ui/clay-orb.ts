// 曜石星雾，主体直径 200 个绘图单位。动画逐帧更新局部 SVG，不触发 React 渲染。
export type OrbState = 'idle' | 'thinking' | 'mail' | 'web' | 'daily' | 'approval' | 'done'
type Mark = 'mail' | 'web' | 'daily' | 'approval' | 'done'
type Geometry = { d: string; box: string; split: number; beads?: string[] }
type Frame = Geometry & {
  tr: string; blink: number; smile: number; eye: number; flare: number
  clock: number; elevation: number; marks: Record<Mark, number>; gx: number; gy: number
}
const fix = (n: number) => Math.round(n * 1000) / 1000

function makeOrb(host: HTMLElement, id: string) {
  const grad = (key: string, pos: number[], stops: [number, string, number?][]) => {
    const radial = pos.length === 3, tag = radial ? 'radialGradient' : 'linearGradient'
    const coords = (radial ? ['cx', 'cy', 'r'] : ['x1', 'y1', 'x2', 'y2']).map((n, i) => n + '="' + pos[i] + '"').join(' ')
    return `<${tag} id="@${key}" ${coords}>` + stops.map(([p, c, a = 1]) => `<stop offset="${p}" stop-color="#${c}" stop-opacity="${a}"/>`).join('') + `</${tag}>`
  }
  const spot = (key: string, color: string, opacity: number, pos = [.5, .5, .5]) =>
    grad(key, pos, [[0, color, opacity], [1, color, 0]])
  const peach = 'F2AE7A', ice = 'A8B9FF'
  const defs = [
    grad('mat', [.307, .19, .846], [[0, '3A3248'], [.49, '1F1B2B'], [.87, '100E18'], [1, '191526']]),
    spot('broad', 'D5BEDF', .115, [.27, .17, .54]),
    spot('lower', peach, .32, [.26, 1.04, .365]),
    spot('side', '9B84C2', .13, [.976, .75, .47]),
    spot('polar', ice, .42, [.94, .115, .37]),
    grad('satin', [0, .95, .93, .15], [[0, peach], [.19, peach, .95], [.42, peach, .02], [.58, ice, .04], [.85, ice, .72], [1, ice]]),
    grad('rim', [.15, 0, .95, .85], [[0, 'D5BEDF', .85], [.26, 'D5BEDF', 0], [.7, '0C0715', .14], [1, '0C0715', .96]]),
    grad('dawn', [.25, .99, .61, .19], [[0, peach], [.12, peach, .78], [.32, peach, 0], [.71, ice, 0], [1, ice, .75]]),
    grad('mist', [.5, .5, .5], [[0, '302634', .29], [.48, '46333C', .135], [1, '544754', 0]]),
    spot('wide', '0C0715', .13),
    grad('pupil', [.42, .34, .68], [[0, 'FFFDF9'], [.61, 'FFFDF9'], [1, 'FFF2E3']]),
    grad('aureole', [.5, .5, .5], [[0, 'FFEDCF', .58], [.47, 'FFDBA4', .38], [.63, 'FFCC89', .15], [1, 'FFBB75', 0]]),
    grad('turn', [.78, .12, .27, .94], [[0, ice], [.3, '9B84C2'], [.62, '3A3248'], [.85, '866458'], [1, peach]]),
    grad('hem', [0, 0, .82, 1], [[0, ice, .1], [.39, 'FFE4B7'], [.68, peach], [1, peach, .15]]),
    grad('coin', [.31, .18, .84], [[0, 'FFCF76'], [.32, 'FFB343'], [.74, 'EF8F20'], [.92, 'D37513'], [1, 'F2A043']]),
    grad('bevel', [.28, 0, .64, 1], [[0, 'FFF5C6'], [.41, 'FFCC6D'], [.79, 'D5761D'], [1, 'FFBE64']]),
    grad('gold', [0, 0, .5, 1], [[0, 'FFF7CC'], [.42, 'FFD2AB'], [1, 'E29878']]),
    grad('flap', [.33, 0, .54, 1], [[0, 'D5BEDF', 0], [.68, 'D2C5E0', .13], [1, 'D2C5E0', .62]]),
    grad('seam', [.02, .5, .98, .5], [[0, '100B17', 0], [.23, '100B17'], [.78, '100B17'], [1, '100B17', 0]]),
    grad('beam', [0, .8, .9, .22], [[0, ice, 0], [.6, ice, .09], [1, ice, .82]]),
    grad('ring', [0, 0, 1, .18], [[0, ice, .04], [.58, ice, .36], [1, ice]]),
    grad('feather', [0, 0, 1, 0], [[0, 'fff', 0], [.08, 'fff'], [.92, 'fff'], [1, 'fff', 0]]),
    spot('shine', 'FFFDF7', .25),
    spot('sky', ice, .62, [.85, .48, .57]),
    spot('letter', 'FFCF5B', .65, [.45, .85, .65]),
    spot('amber', 'FFAF32', .69, [.55, .93, .65]),
    grad('air', [.5, .5, .5], [[0, ice, 0], [.65, ice, .05], [.8, ice, .46], [1, ice, 0]]),
  ].join('')
  const rect = (key: string) => `<rect x="-101" y="-101" width="202" height="202" fill="url(#@${key})"/>`
  const r = 20.5, dist = 37
  const happy = [-dist, dist].map(x => `M${x - .81 * r} ${.26 * r} Q${x} ${-1.08 * r} ${x + .81 * r} ${.26 * r}`).join(' ')
  const fold = 'M-112 -52 Q-104 -30 -85 -17 L-15 27 Q0 36 15 27 L85 -17 Q104 -30 112 -52'
  const fold2 = 'M-102 68 Q-90 41 -48 10 M102 68 Q90 41 48 10'
  const corner = `<g class="note-fold">
    <path d="M34 -91 C54 -85 25 -36 54 -34 Q75 -35 91 -27 L97 -96Z" fill="#070812" opacity=".76" filter="url(#@shade)"/>
    <path d="M29 -92 C51 -90 29 -45 52 -43 C68 -42 85 -49 91 -27 L100 -100Z" fill="url(#@turn)"/>
    <path d="M29 -92 C51 -90 29 -45 52 -43 C68 -42 85 -49 91 -27" fill="none" stroke="url(#@hem)" stroke-width="5" opacity=".64" filter="url(#@shade)"/>
    <path d="M29 -92 C51 -90 29 -45 52 -43 C68 -42 85 -49 91 -27" fill="none" stroke="url(#@hem)" stroke-width="1.8"/>
    <path d="M43 -87 Q64 -72 86 -43" stroke="#FFF3DD" stroke-width="3" fill="none" filter="url(#@soft)" opacity=".4"/>
  </g>`
  const badge = `<g class="daily-badge" id="@badge">
    <circle cy="4" r="26" fill="#160F14" opacity=".45" filter="url(#@shade)"/>
    <circle r="26" fill="url(#@bevel)"/><circle r="24.2" fill="url(#@coin)"/>
    <path d="M-18 -13Q-9 -25 6 -21" fill="none" stroke="#FFF4BA" stroke-width="2.1" opacity=".68" stroke-linecap="round" filter="url(#@soft)"/>
    <path d="M-11 0L-3 8L12 -8" fill="none" stroke="#AC5712" transform="translate(0 1.8)" stroke-width="6.5" stroke-linecap="round" stroke-linejoin="round" opacity=".48" filter="url(#@soft)"/>
    <g id="@l4" stroke-dasharray="1 1"><path pathLength="1" class="check" d="M-11 0L-3 8L12 -8" fill="none" stroke="#FFFFFF" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/></g>
  </g>`
  const emboss = (d: string, w: number) => `<g fill="none" stroke-linejoin="round" stroke-linecap="round">
    <path d="${d}" stroke="#D2C5E0" stroke-width="${w + 1}" opacity=".52" transform="translate(0 2.6)" filter="url(#@soft)"/>
    <path d="${d}" stroke="url(#@seam)" stroke-width="${w + 3}" opacity=".56" filter="url(#@shade)"/>
    <path d="${d}" stroke="url(#@seam)" stroke-width="${w}" opacity=".82"/></g>`
  const beadPaint = ['mat', 'broad', 'side', 'lower', 'polar'].map(rect).join('')
  host.innerHTML = (`<svg viewBox="-100 -100 200 200" aria-hidden="true">
    <defs>${defs}
      <clipPath id="@cut"><path id="@shape"/></clipPath>
      <filter id="@shade" x="-60%" y="-70%" width="220%" height="240%" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="4"/></filter>
      <filter id="@soft" x="-40%" y="-70%" width="180%" height="240%" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="1.4"/></filter>
      <filter id="@diff" x="-60%" y="-70%" width="220%" height="240%" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="8"/></filter>
      <filter id="@grain" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">
        <feTurbulence type="fractalNoise" baseFrequency=".68" numOctaves="3" stitchTiles="stitch" seed="13"/>
        <feColorMatrix type="saturate" values="0"/></filter>
      <mask id="@fade" maskUnits="userSpaceOnUse" x="-132" y="-110" width="264" height="220"><rect x="-122" y="-110" width="244" height="220" fill="url(#@feather)"/></mask>
      <g id="@paint">${beadPaint}</g>
      <g id="@eye">
        <circle class="aureole" r="39.4" fill="url(#@aureole)" opacity=".62"/>
        <circle class="pupil" r="${r}" fill="url(#@pupil)"/>
      </g>
      <path id="@spark" d="M0 -14Q2 -2 11 0Q2 2 0 14Q-2 2 -11 0Q-2 -2 0 -14" fill="url(#@gold)"/>
    </defs>
    <g id="@floor"><ellipse cy="111" rx="93" ry="16" fill="url(#@wide)"/><ellipse cy="109" rx="72" ry="9" fill="url(#@mist)"/></g>
    <g id="@body">
      <g id="@approval">
        <use href="#@shape" fill="none" stroke="#${peach}" stroke-width="22" filter="url(#@diff)" opacity=".38"/>
        <use id="@pulse" href="#@shape" fill="none" stroke="#${peach}" stroke-width="2.2"/></g>
      <g id="@web">
        <circle r="130" fill="url(#@air)"/>
        <g id="@orbit">
          <g id="@l2" stroke-dasharray="1 1"><circle pathLength="1" r="110" fill="none" stroke="url(#@ring)" stroke-width="2.1"/></g>
          <circle cx="110" r="6" fill="#${ice}"/><circle cx="110" r="14" fill="url(#@shine)"/></g>
      </g>
      <g clip-path="url(#@cut)">
        <use href="#@shape" fill="url(#@mat)"/>
        <g id="@base"><use href="#@paint"/></g>
        <g id="@beads">${[0, 1, 2].map(i => `<g id="@b${i}" mask="url(#@fade)"><use href="#@paint"/></g>`).join('')}</g>
        <g id="@relief">
          <use href="#@shape" fill="none" stroke="url(#@dawn)" stroke-width="31" filter="url(#@diff)" opacity=".42"/>
          <use href="#@shape" fill="none" stroke="url(#@rim)" stroke-width="23" filter="url(#@diff)" opacity=".42"/>
          <use href="#@shape" fill="none" stroke="url(#@satin)" stroke-width="12" filter="url(#@shade)" opacity=".69"/>
          <use href="#@shape" fill="none" stroke="url(#@satin)" stroke-width="3.6" opacity=".9"/>
        </g>
        <g id="@scan">${rect('sky')}
          <g id="@radar">
            <path d="M0 0 L-95 -44 A105 105 0 0 1 51 -92Z" fill="url(#@beam)" opacity=".64"/>
            <path d="M25 -47L49 -90" stroke="url(#@ring)" stroke-width="2.3" stroke-linecap="round"/></g>
        </g>
        <g id="@amberLight">${rect('amber')}</g>
        <g id="@mail">
          <g opacity=".48">${rect('letter')}</g>
          ${emboss(fold2, 3.3)}<path d="${fold} V-95 H-112Z" fill="url(#@flap)" opacity=".32"/>
          <path d="${fold}" fill="none" stroke="url(#@seam)" stroke-width="11" transform="translate(0 6)" filter="url(#@shade)" opacity=".73"/>
          ${emboss(fold, 3.5)}
          <g id="@l0" stroke-dasharray="1 1"><path pathLength="1" d="${fold}" fill="none" transform="translate(0 -3)" stroke="#D2C5E0" stroke-width="3" opacity=".78" filter="url(#@soft)"/></g>
        </g>
        <g id="@daily">${corner}</g>
        <rect x="-120" y="-120" width="240" height="240" filter="url(#@grain)" opacity=".084" style="mix-blend-mode:screen"/>
        <g id="@face">
          <g id="@eyes"><use href="#@eye" x="${-dist}"/><use href="#@eye" x="${dist}"/></g>
          <g id="@smile" stroke="#FFFDF9" stroke-linecap="round" fill="none">
            <path id="@happy" d="${happy}" stroke-width="${r * .51}"/>
            <use href="#@happy" filter="url(#@shade)" opacity=".62"/></g>
        </g>
      </g>
      ${badge}
      <g id="@stars"><use href="#@spark" x="-79" y="-77"/><use href="#@spark" x="82" y="63"/><use href="#@spark" transform="translate(72 -67) scale(.6)"/></g>
    </g>
  </svg>`).replaceAll('@', id + '-')
  const refs: Record<string, Element> = {}
  host.querySelectorAll('[id]').forEach(el => refs[el.id.slice(id.length + 1)] = el)
  function attr(key: string, name: string, value: string) {
    if (refs[key].getAttribute(name) !== value) refs[key].setAttribute(name, value)
  }
  const move = (key: string, tr: string) => attr(key, 'transform', tr)
  const alpha = (key: string, a: number) => attr(key, 'opacity', clamp(a).toFixed(3))
  return (f: Frame) => {
    const { d, tr, box, split, beads, blink, smile, eye, clock: t, marks, flare } = f
    const { mail, web, daily, approval, done } = marks
    const wave = .5 + .5 * Math.sin(t * 3)
    attr('shape', 'd', d)
    move('body', tr)
    move('base', box)
    alpha('floor', (1 - split) * (.96 - .27 * f.elevation))
    move('floor', `scale(${fix(1 - f.elevation * .105)} 1)`)
    // 保留连续底色填满两珠之间的细丝，分离后每颗珠子独立着色。
    alpha('beads', split)
    alpha('relief', 1 - .75 * split)
    if (split) beads?.forEach((v, i) => move('b' + i, v))
    alpha('web', web)
    alpha('scan', web * .77)
    alpha('mail', mail)
    alpha('daily', daily)
    const pop = smooth((daily - .16) / .84)
    alpha('badge', pop)
    if (pop) {
      const size = pop * (1 + .21 * Math.sin(Math.PI * pop) + .028 * Math.sin(t * 3.2))
      move('badge', `translate(68 ${fix(65 + 9 * (1 - pop))}) scale(${fix(size)})`)
    }
    // 沿用信封、轨道和待办的描边进度，待办只绘制徽章内的小勾。
    attr('l0', 'stroke-dashoffset', String(fix(1 - mail)))
    attr('l2', 'stroke-dashoffset', String(fix(1 - web)))
    attr('l4', 'stroke-dashoffset', String(fix(1 - pop)))
    if (web) {
      move('orbit', `rotate(${fix(t * 89)})`)
      move('radar', `rotate(${fix(t * 89 + 61)})`)
    }
    alpha('approval', approval * (.56 + .44 * wave))
    alpha('amberLight', approval * (.4 + .6 * wave) * .62)
    if (approval) move('pulse', `scale(${fix(1.08 + .065 * wave)})`)
    alpha('stars', done * (.74 + .24 * wave))
    if (done) move('stars', `scale(${fix(.92 + .23 * Math.sin(Math.PI * flare) + .05 * wave)}) rotate(${fix(4 * Math.sin(t * 2))})`)

    const x = f.gx + web * 8 * Math.sin(2.9 * t)
    const y = f.gy - 3 - 23 * mail - 5 * daily - 11 * approval - 4 * web - 2 * done
    const scaleFace = .66 + .34 * eye
    const size = scaleFace * (1 - .15 * mail - .05 * daily - .055 * approval - .04 * web)
    alpha('face', eye)
    move('face', `translate(${fix(x)} ${fix(y)}) scale(${fix(size)})`)
    const grin = smooth(smile)
    alpha('eyes', 1 - grin)
    alpha('smile', grin)
    move('eyes', `scale(1 ${fix((1 - .94 * (1 - blink)) * (1 - .83 * grin))})`)
    move('smile', `scale(1 ${fix(.35 + .65 * grin)})`)
  }
}
const clamp = (x: number) => Math.max(0, Math.min(1, x)), smooth = (x: number) => clamp(x) ** 2 * (3 - 2 * clamp(x))
const N = 96, angles = Array.from({ length: N }, (_, i) => i * 2 * Math.PI / N)
const round = (n: number) => Math.round(n * 100) / 100
// 96 个同相位节点，每段 Catmull-Rom 插值转三次贝塞尔。分裂后每颗珠子也保持 96 段。
function path(pts: number[][]) {
  let d = 'M' + pts[0].map(round)
  for (let i = 0; i < N; i++) {
    const a = pts[(i + N - 1) % N], b = pts[i], c = pts[(i + 1) % N], e = pts[(i + 2) % N]
    d += 'C' + [b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (e[0] - b[0]) / 6, c[1] - (e[1] - b[1]) / 6, ...c].map(round)
  }
  return d + 'Z'
}
function outline(key: OrbState) {
  return angles.map(t => {
    const x = Math.cos(t), y = Math.sin(t)
    let w = 100, h = 100, n = 2, off = 0
    if (key === 'mail') { w = 111; h = 80; n = 3.85 }
    if (key === 'daily') { w = h = 92; n = 3.15 }
    if (key === 'approval') { w = 101; h = 86; n = 2.48; off = -9 }
    const r = (Math.abs(x) ** n + Math.abs(y) ** n) ** (-1 / n)
    const tail = key === 'approval' ? Math.exp(-(((t - 2.12) / .159) ** 2)) : 0
    const star = key === 'done' ? .77 + .34 * ((1 + Math.cos(4 * t)) / 2) ** 1.85 : 1
    // 沿右上切线轻捏，让便签弧面平滑过渡到折角。
    const a = x * w * r, b = y * h * r
    const pinch = key === 'daily' ? Math.log1p(Math.exp((a - b - 130) / 2.9)) * 1.45 : 0
    return [a * star - 16 * tail - pinch, b * star + off + 33 * tail + pinch]
  })
}
// 三个圆盘的平方截面做平滑并集。腰部高度连续降到 0 后，解出两侧新端点。
// 先分开轮廓再起伏，反向时先对齐珠子再长回细丝，整个过程无滤镜阈值切边。
function liquid(p: number, time: number) {
  // 细腰接近断开时放慢收缩，给连续拉丝留出可见时间。
  const u = p < .58 ? .95 * (1 - (1 - p / .58) ** 2) : p < .87 ? .95 + .01766 * smooth((p - .58) / .29) : .96766 + .03234 * smooth((p - .87) / .13)
  const r = 100 - 74 * u, dist = 69 * (u + Math.max(0, p - 1)), k = Math.min(.55 * dist * dist, 1.6 * r * r) * (1 - smooth((u - .963) / .037))
  const waist = r * r - dist * dist / 4 + k / 4
  const gap = waist >= 0 ? 0 : k > 0 && dist > 2 * r && Math.sqrt(-waist / (dist * dist / k - 1)) < k / (2 * dist) ? Math.sqrt(-waist / (dist * dist / k - 1)) : dist / 2 - r
  const lift = smooth((p - .919) / .081)
  // 让拉力集中在两处细腰，外珠先牵出一小段丝，再随断开回弹。
  const tension = 12 * smooth((p - .49) / .32) * (1 - smooth((p - .872) / .128))
  const stretch = (x: number) => x + Math.sign(x) * tension * smooth((Math.abs(x) - dist / 2 + 4) / 8)
  const ys = [0, 1, 2].map(i => lift * 17 * Math.sin(time * 4.8 - i * 1.38))
  const centers = [-dist, 0, dist], edge = dist / 2 - gap
  function loop(left: number, right: number, j: number) {
    return path(angles.map(t => {
      let x = (left + right) / 2 + (right - left) * Math.cos(t) / 2
      // 在拉丝点固定采样，桥接最薄处不会因采样相位错开而跳变。
      if (j < 0 && u > .86) {
        const anchor = Math.acos(dist / (2 * right)), q = Math.round(anchor * N / (2 * Math.PI)) * 2 * Math.PI / N
        const a = Math.acos(Math.abs(Math.cos(t)))
        const close = a - q, compact = a - close * .76 * Math.exp(-((close / .18) ** 2))
        const warped = a < q ? compact * anchor / q : anchor + (compact - q) * (Math.PI / 2 - anchor) / (Math.PI / 2 - q)
        x += (Math.sign(x) * right * Math.cos(warped) - x) * smooth((u - .86) / .08)
      }
      const dx = Math.abs(x), near = Math.min(dx, Math.abs(dx - dist)), diff = Math.abs(dist * (dist - 2 * dx))
      const h2 = r * r - near * near + (k > 0 ? Math.max(0, k - diff) ** 2 / (4 * k) : 0)
      return [stretch(x), (j < 0 ? 0 : ys[j]) + (t > Math.PI ? -1 : 1) * Math.sqrt(Math.max(0, h2))]
    }))
  }
  const d = waist > 0 ? loop(-dist - r, dist + r, -1) : centers.map((x, i) => loop(x - (i ? edge : r), x + (i === 2 ? r : edge), i)).join('')
  return { d, box: `scale(${(dist + r + tension) / 100} ${r / 100})`, split: smooth((u - .78) / .18), beads: centers.map((x, i) => `translate(${stretch(x)} ${ys[i]}) scale(${r / 100})`) }
}

const forms = {
  idle: outline('idle'), thinking: outline('idle'), mail: outline('mail'), web: outline('web'),
  daily: outline('daily'), approval: outline('approval'), done: outline('done'),
}

export function mountOrb(host: HTMLButtonElement, id: string) {
  const paint = makeOrb(host, id)
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let key: OrbState = 'idle', time = 0, age = 5, last = 0, holding = false, poke = 10, released = 10
  let nextBlink = 3.4, blinkStart = -1
  const spring = (x: number) => ({ x, v: 0 })
  const split = spring(0), press = spring(0), grin = spring(0)
  const gx = spring(0), gy = spring(0)
  let lookX = 0, lookY = 0
  const pts = forms.idle.map(p => p.map(spring))
  const marks = { mail: 0, web: 0, daily: 0, approval: 0, done: 0 }
  const weights = { mail: spring(0), web: spring(0), daily: spring(0), approval: spring(0), done: spring(0) }
  const names = Object.keys(marks) as Mark[]
  // 弹簧逐点积分，切换目标时保留已有速度。小步长避免掉帧造成的过冲。
  function step(s: ReturnType<typeof spring>, target: number, h: number, freq = 19, damp = .69) {
    if (reduced.matches || Math.abs(s.x - target) + Math.abs(s.v) < .0001) { s.x = target; s.v = 0; return }
    s.v += h * (freq * freq * (target - s.x) - 2 * damp * freq * s.v)
    s.x += h * s.v
  }
  let aim: OrbState = 'idle', settled = true
  let geometry: Geometry = { d: path(forms.idle), box: 'scale(1)', split: 0 }
  function physics(h: number) {
    const pull = key === 'thinking' && age > .25
    step(split, pull ? 1 : 0, h, pull ? 6.7 : 8.7, .79)
    if (!pull && split.x < .0001) split.x = split.v = 0
    const target = key === 'thinking' || split.x > 0 ? 'idle' : key
    if (aim !== target) { aim = target; settled = false }
    if (!settled) {
      settled = true
      for (let i = 0; i < N; i++) {
        const speed = aim === 'done' ? 14 + 3 * Math.cos(angles[i] * 4) : 16 + 1.8 * Math.sin(angles[i] * 2)
        for (let j = 0; j < 2; j++) {
          const point = pts[i][j]
          step(point, forms[aim][i][j], h, speed, .67)
          if (Math.abs(point.v) + Math.abs(point.x - forms[aim][i][j]) > .001) settled = false
        }
      }
    }
    for (const name of names) {
      step(weights[name], +(aim === name), h, 19, .91)
      marks[name] = clamp(weights[name].x)
    }
    step(gx, lookX, h, 15, .85)
    step(gy, lookY, h, 15, .85)
    step(press, holding || poke < .118 ? 1 : 0, h, 26, .51)
    step(grin, aim === 'done' || holding || poke < .72 || released < .28 ? 1 : 0, h, 23, .84)
  }
  const pulse = (x: number, duration: number) => x > 0 && x < duration ? Math.sin(Math.PI * x / duration) ** 2 : 0
  function draw(dt: number) {
    const still = reduced.matches
    age = still ? 3 : age + dt
    time = still ? 0 : time + dt
    poke += dt; released += dt
    const updateShape = !settled || split.x > 0 || aim !== key
    const steps = Math.max(1, Math.ceil(dt * 150))
    for (let j = 0; j < steps; j++) physics(dt / steps)
    const p = split.x
    if (p > 0) geometry = liquid(p, time)
    else if (updateShape || !settled) {
      const points = settled ? forms[aim] : pts.map(pair => pair.map(s => s.x))
      const w = points[0][0], top = points[72][1], bottom = Math.max(...points.map(pt => pt[1]))
      geometry = { d: path(points), box: `translate(0 ${(top + bottom) / 2}) scale(${w / 100} ${(bottom - top) / 200})`, split: 0 }
    }
    if (!still && time > nextBlink) { blinkStart = time; nextBlink = time + 3.1 + Math.random() * 2.5 }
    const blink = still ? 1 : 1 - pulse(time - blinkStart, .185) - pulse(time - blinkStart - .27, .16)
    const { web, approval } = marks
    const done = key === 'done'
    const jump = done && !still ? pulse(age - .12, .56) : 0
    const charge = key === 'thinking' ? -.135 * pulse(age, .35) : done ? .16 * pulse(age, .25) : 0
    const lift = Math.sin(time * 2.04) * 2.85
    const squash = still ? 0 : press.x * .24 + charge - jump * .075
    const wobble = web * .014 * Math.sin(time * 5)
    const sx = 1 + .81 * squash + lift * .0017 + wobble + .166 * pulse(p, 1.07)
    const sy = 1 - squash + lift * .003 - wobble
    const tilt = still ? 0 : Math.sin(released * 22) * Math.exp(-released * 5) * 6
      + web * (-9 + 4 * Math.sin(time * 2.9)) + approval * Math.sin(time * 2) * 2.5
    const tr = `translate(0 ${fix(lift + squash * 68 - jump * 17)}) rotate(${fix(tilt)}) scale(${fix(sx)} ${fix(sy)})`
    paint({
      ...geometry, tr, blink, elevation: jump + .5 - lift / 5.7, smile: still ? Number(done) : grin.x,
      eye: 1 - smooth(p / .245), clock: time, marks, gx: gx.x, gy: gy.x,
      flare: done && !still ? clamp((age - .18) / .68) : 1,
    })
  }

  // 静态轮廓复用路径，约 10–20fps 呼吸。指针事件只唤醒下一帧，避免连续移动重置积分时间。
  let frameId = 0, timer = 0
  function pause() {
    cancelAnimationFrame(frameId)
    clearTimeout(timer)
    frameId = last = 0
  }
  function frame(now: number) {
    frameId = 0
    if (document.hidden) return
    const dt = last ? Math.max(0, Math.min(.12, (now - last) / 1000)) : 0
    last = now
    draw(dt)
    if (reduced.matches) return
    const resting = settled && age > 1.65 && !holding && released > 1.3 && poke > 1.3
      && !split.x && key !== 'thinking' && key !== 'web'
      && time - blinkStart > .51 && nextBlink - time > .12 && Math.abs(gx.v) + Math.abs(gy.v) < .05
    if (resting) timer = window.setTimeout(schedule, key === 'idle' ? 80 : 45)
    else schedule()
  }
  function schedule() {
    clearTimeout(timer)
    if (!frameId && !document.hidden) frameId = requestAnimationFrame(frame)
  }
  function wake() {
    pause()
    if (!document.hidden) frame(performance.now())
  }
  function look(event: PointerEvent) {
    if (reduced.matches || !event.isPrimary || event.pointerType === 'touch') return
    const box = host.getBoundingClientRect()
    const dx = event.clientX - box.x - box.width / 2, dy = event.clientY - box.y - box.height / 2
    const distance = Math.sqrt(dx * dx + dy * dy + 15500)
    lookX = dx * 6.6 / distance
    lookY = dy * 5 / distance
    schedule()
  }
  function center() {
    lookX = lookY = 0
    if (!reduced.matches) schedule()
  }
  function release() { if (holding) { holding = false; released = 0; wake() } }
  function down(event: PointerEvent) {
    if (event.button !== 0 || !event.isPrimary) return
    host.setPointerCapture(event.pointerId)
    holding = true; poke = 0; released = 10; wake()
  }
  function click(event: MouseEvent) { if (!event.detail) { poke = released = 0; wake() } }
  const controller = new AbortController()
  const opts = { signal: controller.signal }
  host.addEventListener('pointerdown', down, opts)
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) host.addEventListener(event, release, opts)
  host.addEventListener('click', click, opts)
  window.addEventListener('pointermove', look, { ...opts, passive: true })
  window.addEventListener('pointerleave', center, opts)
  document.addEventListener('pointerleave', center, opts)
  window.addEventListener('blur', () => { center(); release() }, opts)
  document.addEventListener('visibilitychange', wake, opts)
  reduced.addEventListener('change', () => {
    center()
    blinkStart = -1
    nextBlink = 3.4
    wake()
  }, opts)
  wake()
  return {
    select(next: OrbState) {
      if (key === next) return
      key = next
      age = 0
      wake()
    },
    dispose() { pause(); controller.abort(); host.replaceChildren() }
  }
}
