import { uploadFormData, type UploadProgress } from './upload'
import {
  normalizeIncomingImageFile,
  type CourseMaterialsMode,
  type CourseMaterialsResponse,
} from './courseMaterials'

export interface SubmitCourseMaterialsParams {
  taskId: number
  pptFile?: File | null
  imageFiles?: readonly File[]
  mode?: CourseMaterialsMode
  onProgress?: (progress: UploadProgress) => void
  uploader?: (
    path: string,
    formData: FormData,
    options?: { onProgress?: (progress: UploadProgress) => void },
  ) => Promise<CourseMaterialsResponse>
}

export function buildCourseMaterialsFormData(params: {
  pptFile?: File | null
  imageFiles?: readonly File[]
  mode?: CourseMaterialsMode
}): FormData {
  const formData = new FormData()
  formData.append('mode', params.mode ?? 'append_only')
  if (params.pptFile) {
    formData.append('ppt_file', params.pptFile, params.pptFile.name)
  }
  for (const rawFile of params.imageFiles ?? []) {
    const normalized = normalizeIncomingImageFile(rawFile)
    formData.append('images', normalized, normalized.name)
  }
  return formData
}

export async function submitCourseMaterials(
  params: SubmitCourseMaterialsParams,
): Promise<CourseMaterialsResponse> {
  const hasPpt = Boolean(params.pptFile)
  const images = params.imageFiles ?? []
  if (!hasPpt && images.length === 0) {
    throw new Error('请至少选择 1 份课件（PPT/PDF）或 1 张板书图片')
  }
  if (!Number.isInteger(params.taskId) || params.taskId <= 0) {
    throw new Error('当前课程暂不支持补充持久化资料，请先打开已保存的真实课程')
  }

  const formData = buildCourseMaterialsFormData({
    pptFile: params.pptFile,
    imageFiles: images,
    mode: params.mode ?? 'append_only',
  })

  const runUpload =
    params.uploader ??
    ((path, fd, opts) => uploadFormData<CourseMaterialsResponse>(path, fd, opts))

  return runUpload(`/api/tasks/${params.taskId}/materials`, formData, {
    onProgress: params.onProgress,
  })
}
