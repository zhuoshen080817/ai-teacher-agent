import assert from 'node:assert/strict'
import fs from 'node:fs'
import module from 'node:module'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

// 为 Node 24 原生 TS 剥离解析无扩展名相对导入（如 ./courseMaterials -> ./courseMaterials.ts）
module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL &&
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      !/\.[a-z0-9]+$/i.test(specifier)
    ) {
      const candidateUrl = new URL(`${specifier}.ts`, context.parentURL)
      if (candidateUrl.protocol === 'file:' && fs.existsSync(fileURLToPath(candidateUrl))) {
        return nextResolve(candidateUrl.href, context)
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  COURSEWARE_ACCEPT,
  IMAGE_ACCEPT,
  MAX_IMAGE_COUNT,
  consumeFileInputChange,
  mergeSelectedImages,
  normalizeIncomingImageFile,
  removeSelectedImageByKey,
  validateCoursewareFile,
} = await import('./courseMaterials.ts')

const { buildCourseMaterialsFormData, submitCourseMaterials } = await import(
  './courseMaterialsSubmit.ts'
)

describe('录音中途选图与已整理课程补充资料编排契约', () => {
  it('1. 录音中途连续两次选图（含同名文件）均成功叠加且清空 input.value，移除后可再次选回', () => {
    let urlSeq = 0
    const revokedUrls = []
    const createObjectUrl = () => `blob:mock-${++urlSeq}`
    const revokeObjectUrl = (url) => revokedUrls.push(url)

    // 第一次选图：模拟手机相机产出 image.jpg
    const firstFile = new File([new Uint8Array([1, 2, 3, 4])], 'image.jpg', {
      type: 'image/jpeg',
      lastModified: 1700000001000,
    })
    const fakeInput = { files: [firstFile], value: 'C:\\fakepath\\image.jpg' }
    const batch1 = consumeFileInputChange(fakeInput)
    assert.equal(fakeInput.value, '', '每次 onChange 后必须重置 input.value 以支持连续选同名图')
    assert.equal(batch1.length, 1)

    const res1 = mergeSelectedImages([], batch1, {
      allowSameName: true,
      createObjectUrl,
    })
    assert.equal(res1.error, null)
    assert.equal(res1.items.length, 1)

    // 第二次补拍：仍然是同名文件 image.jpg（哪怕字节长度一致）
    const secondFile = new File([new Uint8Array([9, 8, 7, 6])], 'image.jpg', {
      type: 'image/jpeg',
      lastModified: 1700000001000,
    })
    const fakeInput2 = { files: [secondFile], value: 'C:\\fakepath\\image.jpg' }
    const batch2 = consumeFileInputChange(fakeInput2)
    assert.equal(fakeInput2.value, '')

    const res2 = mergeSelectedImages(res1.items, batch2, {
      allowSameName: true,
      createObjectUrl,
    })
    assert.equal(res2.error, null)
    assert.equal(res2.items.length, 2, '连续两次选择同名图片必须累计为 2 张，严禁静默吞掉')
    assert.notEqual(res2.items[0].key, res2.items[1].key)

    // 移除第 1 张图片并确认释放 objectURL
    const afterRemove = removeSelectedImageByKey(
      res2.items,
      res2.items[0].key,
      revokeObjectUrl,
    )
    assert.equal(afterRemove.items.length, 1)
    assert.equal(afterRemove.removed?.url, 'blob:mock-1')
    assert.deepEqual(revokedUrls, ['blob:mock-1'])

    // 再次补选同名 image.jpg 仍可正常加入
    const res3 = mergeSelectedImages(afterRemove.items, [firstFile], {
      allowSameName: true,
      createObjectUrl,
    })
    assert.equal(res3.error, null)
    assert.equal(res3.items.length, 2)
  })

  it('2. 兼容移动端无后缀相机图片并拦截超限、空文件、非法格式', () => {
    const extensionless = new File([new Uint8Array([1, 2, 3])], 'camera_capture', {
      type: 'image/png',
    })
    const normalized = normalizeIncomingImageFile(extensionless)
    assert.equal(normalized.name, 'camera_capture.png')

    const mergedNormal = mergeSelectedImages([], [extensionless], {
      createObjectUrl: () => 'blob:png',
    })
    assert.equal(mergedNormal.error, null)
    assert.equal(mergedNormal.items[0].file.name, 'camera_capture.png')

    const badExt = new File([new Uint8Array([1, 2])], 'diagram.svg', {
      type: 'image/svg+xml',
    })
    const badRes = mergeSelectedImages([], [badExt], { createObjectUrl: () => '' })
    assert.match(badRes.error ?? '', /格式不支持/)

    const emptyImg = new File([], 'blank.jpg', { type: 'image/jpeg' })
    const emptyRes = mergeSelectedImages([], [emptyImg], { createObjectUrl: () => '' })
    assert.match(emptyRes.error ?? '', /为空文件/)

    const existingFull = Array.from({ length: MAX_IMAGE_COUNT }, (_, idx) => ({
      key: `k-${idx}`,
      file: new File([new Uint8Array([1])], `p${idx}.jpg`, { type: 'image/jpeg' }),
      url: `blob:${idx}`,
    }))
    const overflowRes = mergeSelectedImages(
      existingFull,
      [new File([new Uint8Array([1])], 'extra.jpg', { type: 'image/jpeg' })],
      { createObjectUrl: () => '' },
    )
    assert.match(overflowRes.error ?? '', /一次最多上传/)
  })

  it('3. Android WebView accept 契约与课件 PPT/PDF 校验', () => {
    assert.equal(IMAGE_ACCEPT, 'image/*')
    assert.ok(
      !COURSEWARE_ACCEPT.startsWith('.'),
      'COURSEWARE_ACCEPT 首项必须是 MIME 类型而非扩展名，避免 Android BridgeWebChromeClient 收窄文件过滤器',
    )
    assert.ok(COURSEWARE_ACCEPT.includes('application/pdf'))
    assert.ok(COURSEWARE_ACCEPT.includes('.pptx'))

    const okPdf = new File([new Uint8Array([37, 80, 68, 70])], 'slides.pdf', {
      type: 'application/pdf',
    })
    assert.equal(validateCoursewareFile(okPdf, 50 * 1024 * 1024, '50MB'), null)

    const badDoc = new File([new Uint8Array([1, 2])], 'notes.docx')
    assert.match(
      validateCoursewareFile(badDoc, 50 * 1024 * 1024, '50MB') ?? '',
      /\.pptx 或 \.pdf/,
    )

    const emptyPpt = new File([], 'empty.pptx')
    assert.match(
      validateCoursewareFile(emptyPpt, 50 * 1024 * 1024, '50MB') ?? '',
      /为空文件/,
    )
  })

  it('4. 补充资料请求编排：正确构造 FormData（append_only / reorganize）、透传进度并拦截空提交', async () => {
    await assert.rejects(
      () => submitCourseMaterials({ taskId: 7, pptFile: null, imageFiles: [] }),
      /至少选择 1 份课件/,
    )

    await assert.rejects(
      () =>
        submitCourseMaterials({
          taskId: 0,
          pptFile: new File([new Uint8Array([1])], 'a.pdf'),
        }),
      /真实课程/,
    )

    const ppt = new File([new Uint8Array([1, 2, 3])], 'ch5.pptx')
    const img1 = new File([new Uint8Array([4, 5])], 'b1.png', { type: 'image/png' })
    const img2 = new File([new Uint8Array([6, 7])], 'b2.jpg', { type: 'image/jpeg' })

    const calls = []
    const progressEvents = []

    const mockResponse = {
      task_id: 42,
      mode: 'reorganize',
      asr_called: false,
      reorganized: true,
      materials: [
        { id: 'm1', kind: 'ppt', filename: 'ch5.pptx', chars: 320, added_at: '2026-12-25T00:00:00+00:00' },
      ],
      materials_summary: {
        ppt_count: 1,
        image_count: 2,
        total_count: 3,
        ppt_chars: 320,
        image_chars: 180,
      },
      result: '# 更新后笔记',
      storyboard: [{ segment_id: 1, speech_intro: '新分镜' }],
    }

    const res = await submitCourseMaterials({
      taskId: 42,
      pptFile: ppt,
      imageFiles: [img1, img2],
      mode: 'reorganize',
      onProgress: (p) => progressEvents.push(p),
      uploader: async (path, formData, opts) => {
        opts?.onProgress?.({ loaded: 50, total: 100 })
        opts?.onProgress?.({ loaded: 100, total: 100 })
        calls.push({
          path,
          mode: formData.get('mode'),
          pptName: formData.get('ppt_file')?.name,
          imageNames: formData.getAll('images').map((f) => f.name),
        })
        return mockResponse
      },
    })

    assert.equal(res.task_id, 42)
    assert.equal(res.reorganized, true)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].path, '/api/tasks/42/materials')
    assert.equal(calls[0].mode, 'reorganize')
    assert.equal(calls[0].pptName, 'ch5.pptx')
    assert.deepEqual(calls[0].imageNames, ['b1.png', 'b2.jpg'])
    assert.equal(progressEvents.length, 2)

    // 默认 mode 为 append_only
    const defaultFd = buildCourseMaterialsFormData({ imageFiles: [img1] })
    assert.equal(defaultFd.get('mode'), 'append_only')
    assert.equal(defaultFd.get('ppt_file'), null)
    assert.equal(defaultFd.getAll('images').length, 1)
  })
})
