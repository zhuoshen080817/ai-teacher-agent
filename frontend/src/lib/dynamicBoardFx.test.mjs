import assert from 'node:assert/strict'
import fs from 'node:fs'
import module from 'node:module'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

// 为 Node 24 原生 TS 剥离解析无扩展名相对导入（如 ../styles/tokens -> ../styles/tokens.ts）
module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL &&
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      !/\.[a-z0-9]+$/i.test(specifier)
    ) {
      const candidateUrl = new URL(`${specifier}.ts`, context.parentURL)
      if (
        candidateUrl.protocol === 'file:' &&
        fs.existsSync(fileURLToPath(candidateUrl))
      ) {
        return nextResolve(candidateUrl.href, context)
      }
    }
    return nextResolve(specifier, context)
  },
})

const fx = await import('./dynamicBoardFx.ts')

describe('DynamicBoard FX 编舞纯算法与注意力护栏契约', () => {
  it('1. 错峰间隔公式 stagger = clamp(240 / (n - 1), 28, 60)，且末节点 <= 280ms、整页块落定 <= 700ms', () => {
    assert.equal(fx.calcStaggerMs(0), 0)
    assert.equal(fx.calcStaggerMs(1), 0)
    assert.equal(fx.calcStaggerMs(2), 60)
    assert.equal(fx.calcStaggerMs(5), 60)
    assert.equal(fx.calcStaggerMs(6), 48)
    assert.equal(fx.calcStaggerMs(9), 30)
    assert.equal(fx.calcStaggerMs(10), 28)
    assert.equal(fx.calcStaggerMs(20), 28)

    for (const n of [1, 2, 4, 6, 10, 12, 18, 30]) {
      const lastDelay = fx.calcBlockDelayMs(n - 1, n)
      assert.ok(
        lastDelay <= 280,
        `n=${n} 时末节点起始延迟 ${lastDelay}ms 不得超过 280ms`,
      )
      const blockSettle = fx.calcBlockSettleMs(n)
      assert.ok(
        blockSettle <= 700,
        `n=${n} 时整页块级落定 ${blockSettle}ms 不得超过 700ms`,
      )
      const settle = fx.calcSettleMs(lastDelay, 420)
      assert.ok(
        settle <= 850,
        `n=${n} 时 settleMs=${settle}ms 不得超过 850ms`,
      )
    }

    assert.equal(fx.calcSettleMs(100, 420), 600)
    assert.equal(fx.calcSettleMs(280, 760), 850)
  })

  it('2. 粉笔描边时长 T = clamp(260 + L * 0.6, 320, 760)、多线错峰 40ms 且封顶 850ms、箭头 85% 淡入', () => {
    assert.equal(fx.calcDrawDurationMs(10), 320)
    assert.equal(fx.calcDrawDurationMs(100), 320)
    assert.equal(fx.calcDrawDurationMs(200), 380)
    assert.equal(fx.calcDrawDurationMs(500), 560)
    assert.equal(fx.calcDrawDurationMs(1000), 760)
    assert.equal(fx.calcDrawDurationMs(3500), 760)

    // 同 SVG 多线错峰 40ms 且总描线封顶 850ms
    assert.equal(fx.calcDrawLineDelayMs(0, 400), 0)
    assert.equal(fx.calcDrawLineDelayMs(3, 400), 120)
    for (let idx = 0; idx < 15; idx += 1) {
      const dur = fx.calcDrawDurationMs(800)
      const delay = fx.calcDrawLineDelayMs(idx, dur)
      assert.ok(
        delay + dur <= 850,
        `第 ${idx} 条线 delay(${delay}) + dur(${dur}) 不得超过 850ms`,
      )
    }

    // 箭头 85% 淡入
    assert.equal(fx.calcArrowDelayMs(40, 400), 380)

    // draw 单屏上限 12 条、线长上限 4000
    assert.equal(fx.canDrawPath(120, 0), true)
    assert.equal(fx.canDrawPath(4000, 11), true)
    assert.equal(fx.canDrawPath(4001, 0), false)
    assert.equal(fx.canDrawPath(120, 12), false)
    assert.equal(fx.canDrawPath(0, 0), false)
  })

  it('3. 单屏上限与响应式护栏：桌面并发 <= 6 / 窄屏(<640px) <= 4 且禁用 flow、位移 6px，下划线单行/<=60%/<=4 条', () => {
    assert.equal(fx.getConcurrencyLimit(1440), 6)
    assert.equal(fx.getConcurrencyLimit(640), 6)
    assert.equal(fx.getConcurrencyLimit(639), 4)
    assert.equal(fx.getConcurrencyLimit(390), 4)

    assert.equal(fx.getEnterOffsetPx(1440), 8)
    assert.equal(fx.getEnterOffsetPx(390), 6)

    // flow 护栏：桌面最多 1 处，窄屏/reduced-motion/阅读态禁用
    assert.equal(fx.canRunFlow(1440, false, false, 0), true)
    assert.equal(fx.canRunFlow(1440, false, false, 1), false)
    assert.equal(fx.canRunFlow(390, false, false, 0), false)
    assert.equal(fx.canRunFlow(1440, true, false, 0), false)
    assert.equal(fx.canRunFlow(1440, false, true, 0), false)

    // 手绘下划线时长与放行校验
    assert.equal(fx.calcUnderlineDurationMs(2), 220)
    assert.equal(fx.calcUnderlineDurationMs(10), 300)
    assert.equal(fx.calcUnderlineDurationMs(30), 420)
    assert.equal(fx.canAnimateUnderline(1, 200, 1000, 0), true)
    assert.equal(fx.canAnimateUnderline(1, 600, 1000, 3), true)
    assert.equal(fx.canAnimateUnderline(1, 601, 1000, 0), false) // > 60% 视口
    assert.equal(fx.canAnimateUnderline(2, 200, 1000, 0), false) // 跨行折行
    assert.equal(fx.canAnimateUnderline(1, 200, 1000, 4), false) // 超出单屏 4 条
  })

  it('4. count 纯数字校验（<= 8 位）与 data-fx 原语解析、E1 缓动单调无过冲', () => {
    assert.deepEqual(fx.parseCountSpec('42'), {
      valid: true,
      target: 42,
      decimals: 0,
      raw: '42',
    })
    assert.deepEqual(fx.parseCountSpec('  -3.14 '), {
      valid: true,
      target: -3.14,
      decimals: 2,
      raw: '-3.14',
    })
    assert.deepEqual(fx.parseCountSpec('99999999'), {
      valid: true,
      target: 99999999,
      decimals: 0,
      raw: '99999999',
    })
    // 超过 8 位或包含非数字单位必须拒绝
    assert.equal(fx.parseCountSpec('123456789').valid, false)
    assert.equal(fx.parseCountSpec('100%').valid, false)
    assert.equal(fx.parseCountSpec('O(n^2)').valid, false)
    assert.equal(fx.parseCountSpec('3.14 rad').valid, false)
    assert.equal(fx.parseCountSpec('').valid, false)

    assert.deepEqual(fx.parseFxTokens(' draw  focus, underline draw unknown '), [
      'draw',
      'focus',
      'underline',
    ])
    assert.deepEqual(fx.parseFxTokens(null), [])

    // E1 缓动单调递增且严格 <= 1（零过冲回弹）
    let prev = -1
    for (let i = 0; i <= 20; i += 1) {
      const y = fx.easeE1(i / 20)
      assert.ok(y >= prev - 1e-9, `easeE1 在步 ${i} 处不得回弹`)
      assert.ok(y >= 0 && y <= 1 + 1e-9, `easeE1 输出 ${y} 必须在 [0, 1] 内`)
      prev = y
    }
    assert.equal(fx.easeE1(0), 0)
    assert.equal(fx.easeE1(1), 1)
    assert.ok(fx.easeE1(0.5) > 0.85, 'E1 落笔曲线应为快出慢停')
  })

  it('5. prefers-reduced-motion: reduce 分支时长归 0、关闭错峰与 flow、done <= 50ms', () => {
    const reducedPlan = fx.resolveMotionPlan({
      nodeCount: 14,
      viewportWidth: 1440,
      reducedMotion: true,
    })
    assert.equal(reducedPlan.staggerMs, 0)
    assert.equal(reducedPlan.enterOffsetPx, 0)
    assert.equal(reducedPlan.allowFlow, false)
    assert.equal(reducedPlan.blockDurationMs, 0)
    assert.equal(reducedPlan.settleMs, 0)
    assert.ok(reducedPlan.doneMaxMs <= 50)

    const mobilePlan = fx.resolveMotionPlan({
      nodeCount: 14,
      viewportWidth: 390,
      reducedMotion: false,
    })
    assert.equal(mobilePlan.enterOffsetPx, 6)
    assert.equal(mobilePlan.maxConcurrent, 4)
    assert.equal(mobilePlan.allowFlow, false)
    assert.ok(mobilePlan.lastStartMs <= 280)
    assert.ok(mobilePlan.settleMs <= 850)
  })

  it('6. FX 样式安全审计：零 infinite、零非白名单动画属性、.fx-pre 零 !important、零 #__board_fit_root__ 动画篡改', () => {
    const css = fx.buildFxStyle()

    // 1. 严禁任何 infinite 循环与过冲变量
    assert.equal(/\binfinite\b/i.test(css), false, 'FX 样式严禁出现 infinite')
    assert.equal(/--ease-press/i.test(css), false, 'FX 样式严禁引用 --ease-press')

    // 2. 所有 cubic-bezier 的 y1/y2 必须在 [0, 1]（禁止过冲回弹）
    for (const m of css.matchAll(
      /cubic-bezier\(\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\)/g,
    )) {
      const y1 = Number(m[2])
      const y2 = Number(m[4])
      assert.ok(y1 >= 0 && y1 <= 1 && y2 >= 0 && y2 <= 1, `禁止过冲曲线: ${m[0]}`)
    }

    // 3. 严禁 scale > 1.02
    for (const m of css.matchAll(/\bscale(?:3d|X|Y)?\(\s*([-\d.]+)/g)) {
      const s = Number(m[1])
      assert.ok(s <= 1.02, `禁止 scale > 1.02: ${m[0]}`)
    }

    // 4. 所有 transition 属性必须严格落在 GPU 白名单（opacity / transform / stroke-dashoffset / none）
    const splitTopLevelCommas = (raw) => {
      const parts = []
      let depth = 0
      let start = 0
      for (let i = 0; i < raw.length; i += 1) {
        const ch = raw[i]
        if (ch === '(') depth += 1
        else if (ch === ')') depth = Math.max(0, depth - 1)
        else if (ch === ',' && depth === 0) {
          parts.push(raw.slice(start, i).trim())
          start = i + 1
        }
      }
      parts.push(raw.slice(start).trim())
      return parts.filter(Boolean)
    }
    const allowedTransitionProps = new Set([
      'opacity',
      'transform',
      'stroke-dashoffset',
      'none',
    ])
    for (const m of css.matchAll(/transition\s*:\s*([^;]+);/g)) {
      const clauses = splitTopLevelCommas(m[1])
      for (const clause of clauses) {
        const prop = clause.split(/\s+/)[0]
        assert.ok(
          allowedTransitionProps.has(prop),
          `transition 使用了非白名单属性 "${prop}": ${clause}`,
        )
      }
    }

    // 5. 所有 @keyframes 块内严禁出现 width/height/top/left/margin/box-shadow
    for (const m of css.matchAll(/@keyframes\s+[^{]+\{([\s\S]*?\})\s*\}/g)) {
      const body = m[1]
      assert.equal(
        /\b(?:width|height|top|left|margin|box-shadow)\s*:/i.test(body),
        false,
        `@keyframes 含非白名单动画属性: ${body}`,
      )
    }

    // 6. .fx-pre 规则内严禁出现 !important（确保 reveal() 无条件覆盖）
    const fxPreMatch = css.match(/\.fx-pre\s*\{([^}]*)\}/)
    assert.ok(fxPreMatch, '必须定义 .fx-pre 初始态样式')
    assert.equal(
      /!important/i.test(fxPreMatch[1]),
      false,
      '.fx-pre 严禁使用 !important',
    )

    // 7. 严禁直接对 #__board_fit_root__ 本身施加动画或 transform
    assert.equal(
      /#__board_fit_root__\s*\{/.test(css),
      false,
      'FX 样式严禁直接修改 #__board_fit_root__ 规则',
    )

    // 8. 必须包含 prefers-reduced-motion: reduce 规则且含 0.75 透明度差
    assert.ok(
      /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/.test(css),
      '必须包含 prefers-reduced-motion: reduce 媒体查询',
    )
    assert.ok(css.includes('opacity: 0.75;'), 'reduced-motion 下聚焦退让必须保留 0.75 透明度差')

    // 9. DynamicBoard.tsx 必须保留 180ms scheduleAutoReveal、独立 850ms forceSettle 与三消息契约
    const boardSrc = fs.readFileSync(
      fileURLToPath(new URL('../components/DynamicBoard.tsx', import.meta.url)),
      'utf8',
    )
    assert.ok(boardSrc.includes('scheduleAutoReveal'), '必须保留 scheduleAutoReveal')
    assert.ok(boardSrc.includes('forceSettle'), '必须接入独立 forceSettle 兜底')
    assert.ok(boardSrc.includes("notify('board:ready')"), '必须保留 board:ready')
    assert.ok(boardSrc.includes("notify('board:done'"), '必须保留 board:done')
    assert.ok(boardSrc.includes("notify('board:error'"), '必须保留 board:error')
    assert.ok(boardSrc.includes('autoFx(refs.root)'), '必须在 play 前执行 autoFx(root)')
    assert.ok(boardSrc.includes("data.type === 'board:progress'"), '必须支持 board:progress 语速同步协议')
    assert.ok(boardSrc.includes("data.type === 'board:settle-all'"), '必须支持 board:settle-all 立即显示全部板书')
  })

  it('7. 口速进度逐句揭示算法：0 -> 0.5 -> 1.0 单调推进，静音或完成时立刻全显落定', () => {
    const startPlan = fx.calcProgressRevealPlan(10, 0, true)
    assert.equal(startPlan.settled, false)
    assert.equal(startPlan.activeUnitIndex, 0)
    assert.ok(startPlan.activeUnitProgress > 0 && startPlan.activeUnitProgress <= 1)

    const midPlan = fx.calcProgressRevealPlan(10, 0.5, true)
    assert.equal(midPlan.settled, false)
    assert.equal(midPlan.activeUnitIndex, 5)
    assert.equal(midPlan.revealedUnits, 5)

    const latePlan = fx.calcProgressRevealPlan(10, 0.85, true)
    assert.equal(latePlan.settled, false)
    assert.ok(latePlan.activeUnitIndex > midPlan.activeUnitIndex)

    // 播放完成或静默态必须无条件落定全显
    const donePlan = fx.calcProgressRevealPlan(10, 1.0, true)
    assert.equal(donePlan.settled, true)
    assert.equal(donePlan.revealedUnits, 10)

    const silentPlan = fx.calcProgressRevealPlan(10, 0.2, false)
    assert.equal(silentPlan.settled, true)
    assert.equal(silentPlan.revealedUnits, 10)

    const emptyPlan = fx.calcProgressRevealPlan(0, 0.5, true)
    assert.equal(emptyPlan.settled, true)
  })

  it('8. Q 版执笔老师小人坐标边界保护、纯矢量 SVG 完整性与中文/英文分词护栏', () => {
    // 移动端 390×420 越界钳位
    const topLeft = fx.clampChibiPosition(-80, -30, { width: 390, height: 420 })
    assert.equal(topLeft.x, 6)
    assert.equal(topLeft.y, 6)

    const bottomRight = fx.clampChibiPosition(999, 999, { width: 390, height: 420 })
    assert.equal(bottomRight.x, 390 - 40 - 6)
    assert.equal(bottomRight.y, 420 - 44 - 6)

    const nanSafe = fx.clampChibiPosition(Number.NaN, Number.POSITIVE_INFINITY, {
      width: 1440,
      height: 700,
    })
    assert.ok(Number.isFinite(nanSafe.x) && nanSafe.x >= 6 && nanSafe.x <= 1440 - 46)
    assert.ok(Number.isFinite(nanSafe.y) && nanSafe.y >= 6 && nanSafe.y <= 700 - 50)

    // 中英文混合切分：不劈开英文标识符，标点紧跟前词
    const segs = fx.splitChalkSegments('指针 p 保存的是内存地址，如 0x100。')
    assert.equal(segs.join(''), '指针 p 保存的是内存地址，如 0x100。')
    assert.ok(segs.some((s) => s.includes('0x100')))
    assert.ok(segs.length >= 4)

    // 纯矢量 Q 版小人 SVG 完整且具备眼镜、白衬衫与粉笔尖
    const svg = fx.buildChibiTeacherSvg()
    assert.ok(svg.startsWith('<svg') && svg.endsWith('</svg>'))
    assert.ok(svg.includes('fx-chibi-dust'))
  })
})
