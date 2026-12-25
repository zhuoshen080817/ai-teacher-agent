import assert from 'node:assert/strict'
import fs from 'node:fs'
import module from 'node:module'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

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

const engine = await import('./tutorAvatarEngine.ts')
const { AudioBus } = await import('./audioBus.ts')

describe('写实御姐老师三帧状态机与 AudioBus 高频进度通道契约', () => {
  it('1. 三帧严格互斥（idle / speak / blink 之和恒为 1），静默态永不乱张嘴', () => {
    const machine = new engine.TutorAvatarStateMachine(0, () => 0.5)
    for (let t = 0; t <= 6000; t += 40) {
      const out = machine.step({
        nowMs: t,
        speaking: false,
        rawLevel: 0.9, // 即使残留噪声电平，非 speaking 态也不得张嘴
        rng: () => 0.5,
      })
      const sum = out.opacities.idle + out.opacities.speak + out.opacities.blink
      assert.equal(sum, 1, `t=${t}ms 必须有且仅有 1 帧可见`)
      assert.notEqual(out.frame, 'speak', `静默态 t=${t}ms 严禁进入 speak 帧`)
    }
  })

  it('2. 讲课动嘴自然迟滞与防鬼畜保护：支持 Analyser 振幅与无 Analyser 合成包络双模式', () => {
    // 2A: 真实振幅模式 + 持续高音量防嘴部僵死
    const machine = new engine.TutorAvatarStateMachine(0, () => 0.95)
    let opened = false
    let closedAfterMaxHold = false
    let transitions = 0
    let prevOpen = false

    for (let t = 0; t <= 900; t += 20) {
      const out = machine.step({
        nowMs: t,
        speaking: true,
        rawLevel: 0.72,
        speed: 1.0,
        rng: () => 0.95,
      })
      if (out.mouthOpen !== prevOpen) {
        transitions += 1
        prevOpen = out.mouthOpen
      }
      if (out.mouthOpen) opened = true
      if (opened && !out.mouthOpen) closedAfterMaxHold = true
    }

    assert.equal(opened, true, '高音量讲课时必须张嘴')
    assert.equal(
      closedAfterMaxHold,
      true,
      '持续高音超过最大保持时长必须自然合嘴换气，防止僵死',
    )
    assert.ok(
      transitions >= 2 && transitions <= 12,
      `900ms 内口型切换次数应自然克制（实测 ${transitions} 次），严禁 60Hz 鬼畜抖动`,
    )

    // 2B: 跨域/无 Analyser 降级包络模式（rawLevel = -1）必须稳定动嘴且有换气微停
    const fallbackMachine = new engine.TutorAvatarStateMachine(0, () => 0.95)
    const framesSeen = new Set()
    for (let t = 0; t <= 2600; t += 30) {
      const out = fallbackMachine.step({
        nowMs: t,
        speaking: true,
        rawLevel: -1,
        speed: 1.2,
        rng: () => 0.95,
      })
      framesSeen.add(out.frame)
      assert.equal(
        out.opacities.idle + out.opacities.speak + out.opacities.blink,
        1,
      )
    }
    assert.ok(framesSeen.has('speak'), '降级包络模式下必须正常动嘴')
    assert.ok(framesSeen.has('idle'), '降级包络模式下必须包含自然合嘴/换气间隙')

    // 2C: 停止说话瞬间立刻回落 idle
    const stopOut = fallbackMachine.step({
      nowMs: 2630,
      speaking: false,
      rawLevel: 0,
      rng: () => 0.95,
    })
    assert.equal(stopOut.mouthOpen, false)
  })

  it('3. 每 3–5 秒自然眨眼一次（持续 ~130ms），眨眼优先覆盖 speak/idle 后精准恢复', () => {
    // rng = 0.5 -> 下一次眨眼预约在 3000 + 0.5 * 2000 = 4000ms，持续 130ms（[4000, 4130)）
    const machine = new engine.TutorAvatarStateMachine(0, () => 0.5)

    const before = machine.step({
      nowMs: 3960,
      speaking: true,
      rawLevel: 0.75,
      rng: () => 0.5,
    })
    assert.equal(before.blinking, false)
    assert.equal(before.frame, 'speak')

    const during = machine.step({
      nowMs: 4000,
      speaking: true,
      rawLevel: 0.75,
      rng: () => 0.5,
    })
    assert.equal(during.blinking, true)
    assert.equal(during.frame, 'blink')
    assert.deepEqual(during.opacities, { idle: 0, speak: 0, blink: 1 })

    const stillBlinking = machine.step({
      nowMs: 4080,
      speaking: true,
      rawLevel: 0.75,
      rng: () => 0.5,
    })
    assert.equal(stillBlinking.blinking, true)
    assert.equal(stillBlinking.frame, 'blink')

    const after = machine.step({
      nowMs: 4140,
      speaking: true,
      rawLevel: 0.75,
      rng: () => 0.5,
    })
    assert.equal(after.blinking, false)
    assert.notEqual(after.frame, 'blink')
  })

  it('4. prefers-reduced-motion: reduce 分支严禁眨眼与高频切帧，稳定停留在 idle 帧', () => {
    const machine = new engine.TutorAvatarStateMachine(0, () => 0)
    for (let t = 0; t <= 5000; t += 100) {
      const out = machine.step({
        nowMs: t,
        speaking: true,
        rawLevel: 0.8,
        reducedMotion: true,
        rng: () => 0,
      })
      assert.equal(out.frame, 'idle')
      assert.equal(out.blinking, false)
      assert.equal(out.mouthOpen, false)
    }
  })

  it('5. AudioBus 进度广播与无 AudioContext 环境安全降级契约', () => {
    const bus = new AudioBus()
    const received = []
    const unsub = bus.subscribeProgress((payload) => {
      received.push(payload)
    })

    assert.equal(received.length, 1)
    assert.equal(received[0].speaking, false)
    assert.equal(received[0].segmentProgress, 0)

    bus.publishSegmentProgress(0.45, true, 1.2)
    const mid = received[received.length - 1]
    assert.equal(mid.segmentProgress, 0.45)
    assert.equal(mid.speed, 1.2)

    bus.stopAll()
    const afterStop = received[received.length - 1]
    assert.equal(afterStop.speaking, false)
    assert.equal(afterStop.segmentProgress, 0)

    unsub()
  })
})
