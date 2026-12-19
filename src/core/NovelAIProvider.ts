import { unzipSync } from 'fflate'
import { generationSchema, models, samplers, type GenerationSettings } from './model'
import { randomSeed, type GenerationProvider, type GenerationRequest } from './GenerationProvider'
import { bytesFromBase64, type NativeBridge, type NativeResponse } from './NativeBridge'
import { imageMime } from './ProjectStorage'
import type { ColorOptions } from './InpaintColor'
import { parseNovelAIAccount } from './NovelAICost'
import { preciseReferenceParameters, preparePreciseReferences, validatePreciseReferences } from './PreciseReferences'
import { compositeInpaint, prepareImageSource, type InpaintTrace, type PreparedSource } from './ImageGenerationSource'

type PreparedNovelSource = PreparedSource & { preciseReferences?: Awaited<ReturnType<typeof preparePreciseReferences>> }

export const modelLabels: Record<GenerationSettings['model'], string> = {
  [models[0]]: 'V5 Full',
  [models[1]]: 'V5 Curated',
  [models[2]]: 'V5 Full Medium',
}
export const samplerLabels: Record<GenerationSettings['sampler'], string> = {
  [samplers[0]]: 'Euler Ancestral',
  [samplers[1]]: 'Euler',
  [samplers[2]]: 'DPM++ 2M',
  [samplers[3]]: 'DPM++ 2S Ancestral',
  [samplers[4]]: 'DPM++ 2M SDE',
  [samplers[5]]: 'DPM++ SDE',
}

export function compatibleSettings(settings: GenerationSettings): GenerationSettings {
  if (settings.model === models[2]) return { ...settings, steps: 14, sampler: samplers[0], cfgRescale: 0, negativePreset: 'heavy' }
  return { ...settings }
}

export function validatePromptLength(request: GenerationRequest) {
  const count = (text: string) => Array.from(text).length
  const length = count(request.positive) + count(request.negative)
    + request.characters.reduce((sum, char) => sum + count(char.positive) + count(char.negative), 0)
  const limit = request.settings.model === models[1] ? 3000 : 5900
  if (length > limit) throw new Error('提示词过长，请将正文与角色提示词缩减到 ' + limit + ' 字符以内')
}

export function validateNovelRequest(request: GenerationRequest, count = 1) {
  const settings = compatibleSettings(generationSchema.parse(request.settings))
  if (!request.positive.trim()) throw new Error('请输入正向提示词')
  if (settings.width % 64 || settings.height % 64 || settings.width * settings.height > 3_145_728) {
    throw new Error('V5 宽高须为 64 的倍数，且总像素不能超过 3145728')
  }
  if (request.characters.length > 22) throw new Error('V5 每格最多支持 22 个角色')
  if (!Number.isInteger(count) || count < 1 || count > 4) throw new Error('每次请求须生成 1–4 张')
  if (settings.imageMode !== 'text' && !request.sourceAssetId) throw new Error('请先选中一张候选图作为底图')
  if (settings.imageMode === 'infill' && Math.max(settings.width, settings.height) > 1600) {
    throw new Error('局部重绘的宽高不能超过 1600 像素')
  }
  validatePreciseReferences(settings, request.preciseReferences ?? [])
  validatePromptLength(request)
  return settings
}

export function novelPayload(request: GenerationRequest, seed: number, count = 1, source?: PreparedNovelSource) {
  const settings = validateNovelRequest(request, count)
  const edit = settings.imageMode !== 'text'
  const inpaint = settings.imageMode === 'infill'
  if (edit && (!source?.image || (inpaint && !source.mask))) throw new Error('缺少底图或重绘蒙版')
  const characters = inpaint && !settings.useCoordinates ? [] : request.characters
  const caption = (text: string, key: 'positive' | 'negative') => ({
    base_caption: text,
    char_captions: characters.map(character => ({
      char_caption: character[key], centers: [{ x: character.center.x, y: character.center.y }],
    })),
  })
  return {
    input: request.positive,
    model: inpaint ? settings.model + '-inpainting' : settings.model,
    action: edit ? settings.imageMode : 'generate',
    parameters: {
      params_version: 4, width: settings.width, height: settings.height, steps: settings.steps,
      scale: settings.guidance, seed, sampler: settings.sampler, n_samples: count, noise_schedule: 'karras',
      ...(settings.sampler === samplers[0] ? { prefer_brownian: true, deliberate_euler_ancestral_bug: false } : {}),
      tag_hint_qt: { none: 0, standard: 1, light: 3 }[settings.qualityPreset],
      tag_hint_uc_preset: { none: 0, heavy: 2, light: 3, 'v5-light': 3, human: 4, furry: 5 }[settings.negativePreset],
      negative_prompt: request.negative, image_format: 'png',
      ...(settings.model === models[2] ? {} : { cfg_rescale: settings.cfgRescale }),
      ...(settings.transparency ? { tag_hint_transparent_background: true, straight_alpha: true } : {}),
      v4_prompt: { caption: caption(request.positive, 'positive'), use_coords: settings.useCoordinates, use_order: true },
      v4_negative_prompt: { caption: caption(request.negative, 'negative'), legacy_uc: false },
      ...preciseReferenceParameters(request.preciseReferences ?? [], source?.preciseReferences),
      ...(edit ? { image: source!.image, noise: 0, extra_noise_seed: Math.max(0, seed - 1) } : {}),
      ...(settings.imageMode === 'img2img' ? { strength: settings.imageStrength } : {}),
      ...(inpaint ? { mask: source!.mask, add_original_image: false,
        ...(settings.imageStrength !== 1 ? { img2img: { strength: settings.imageStrength, color_correct: request.inpaintServerColorCorrection ?? true } } : {}) } : {}),
    },
  }
}

function responseMessage(response: NativeResponse) {
  if (!response.contentType.toLowerCase().includes('json')) return ''
  try {
    const { message } = JSON.parse(new TextDecoder().decode(bytesFromBase64(response.base64.slice(0, 8192)))) as { message?: unknown }
    return typeof message === 'string' ? message
      .replace(/\bBearer\s+\S+|\bpst-[\w.-]+/gi, '[凭据已省略]')
      .replace(/\s+/g, ' ').trim().slice(0, 240) : ''
  } catch { return '' }
}

function decodeError(response: NativeResponse, operation: 'test' | 'account' | 'generate') {
  const { status, base64 } = response
  const label = { test: '账户连接测试', account: '订阅与额度查询', generate: '生图' }[operation]
  if (status === 401 || status === 403) return 'NovelAI 拒绝认证。请检查 Persistent API Token 或账户权限'
  if (status === 402) return 'Anlas 或账户生成额度不足'
  if (status === 429) return 'NovelAI 请求过于频繁，请稍后再手动提交'
  if (status >= 500) return 'NovelAI 服务暂时不可用（HTTP ' + status + '）'
  if (status === 400 || status === 422) {
    const message = responseMessage(response)
    if (operation === 'generate') {
      const text = new TextDecoder().decode(bytesFromBase64(base64.slice(0, 2048)))
      if (/anlas|credits|insufficient|quota/i.test(text)) return 'Anlas 或账户生成额度不足'
    }
    const fallback = operation === 'generate' ? '请检查模型、尺寸、采样器和提示词' : '请核对官网账户状态和 Persistent API Token'
    return 'NovelAI ' + label + '失败（HTTP ' + status + '）。' + (message || fallback)
  }
  return 'NovelAI ' + label + '失败（HTTP ' + status + '）'
}
export class NovelAIResponseError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

export class NovelAIPreflightCancelled extends Error {}

export class NovelAIBusyError extends Error {
  constructor() { super('已有在线生图请求在处理') }
}

// This guard also covers the existing confirmed single-panel and inpaint routes.
let generating = false
async function singleNativeGeneration<T>(run: () => Promise<T>): Promise<T> {
  if (generating) throw new NovelAIBusyError()
  const execute = async () => {
    generating = true
    try { return await run() } finally { generating = false }
  }
  if (globalThis.navigator?.locks) {
    return navigator.locks.request('manga-native-generation', { ifAvailable: true }, lock => {
      if (!lock) throw new NovelAIBusyError()
      return execute()
    })
  }
  return execute()
}

export async function decodeGenerationBatch(response: NativeResponse, seed: number, count: number) {
  if (response.status < 200 || response.status >= 300) throw new NovelAIResponseError(response.status, decodeError(response, 'generate'))
  const bytes = bytesFromBase64(response.base64)
  const type = response.contentType.toLowerCase()
  let images: { bytes: Uint8Array; seed: number }[] = [{ bytes, seed }]
  const seedAt = (index: number) => (seed + index) >>> 0
  if (type.includes('json') || bytes[0] === 123) {
    const json = JSON.parse(new TextDecoder().decode(bytes)) as { images?: { image?: string; seed?: number }[] }
    images = (json.images ?? []).slice(0, count).flatMap((item, index) => typeof item.image === 'string'
      ? [{ bytes: bytesFromBase64(item.image), seed: Number.isInteger(item.seed) ? item.seed! : seedAt(index) }] : [])
  } else if (type.includes('zip') || (bytes[0] === 80 && bytes[1] === 75)) {
    let found = 0
    const files = unzipSync(bytes, { filter(entry) {
      if (found >= count || entry.originalSize > 35 * 1024 * 1024 || !/\.(png|jpe?g|webp)$/i.test(entry.name)) return false
      found++
      return true
    } })
    images = Object.values(files).map((bytes, index) => ({ bytes, seed: seedAt(index) }))
  }
  if (!images.length) throw new Error('NovelAI 响应内没有可用图片')
  return Promise.all(images.map(async ({ bytes, seed }) => {
    const raw = new Blob([bytes.slice().buffer])
    return { image: raw.slice(0, raw.size, await imageMime(raw)), seed }
  }))
}

export async function decodeGeneration(response: NativeResponse, seed: number) {
  return (await decodeGenerationBatch(response, seed, 1))[0]!
}

export class NovelAIProvider implements GenerationProvider {
  constructor(private readonly bridge: NativeBridge) {}

  async test() {
    const response = await this.bridge.novelRequest({ operation: 'test' })
    if (response.status !== 200) throw new Error(decodeError(response, 'test'))
  }

  async account() {
    const response = await this.bridge.novelRequest({ operation: 'account' })
    if (response.status !== 200) throw new Error(decodeError(response, 'account'))
    return parseNovelAIAccount(JSON.parse(new TextDecoder().decode(bytesFromBase64(response.base64))))
  }

  async generate(request: GenerationRequest) {
    return (await this.generateBatch(request, 1))[0]!
  }

  async prepareSource(request: GenerationRequest): Promise<PreparedNovelSource | undefined> {
    validateNovelRequest(request)
    const source = await prepareImageSource(request)
    if (!request.preciseReferences?.length) return source
    return { ...source, preciseReferences: await preparePreciseReferences(request.preciseReferences) }
  }

  async generateBatch(request: GenerationRequest, count: number, prepared?: PreparedNovelSource, trace?: InpaintTrace, matching?: ColorOptions, beforeSend?: () => boolean) {
    const settings = compatibleSettings(request.settings)
    const seed = settings.seed ?? randomSeed()
    const source = prepared ?? await this.prepareSource(request)
    const payload = novelPayload(request, seed, count, source)
    const results = await decodeGenerationBatch(await singleNativeGeneration(() => {
      if (beforeSend && !beforeSend()) throw new NovelAIPreflightCancelled()
      return this.bridge.novelRequest({ operation: 'generate', payload })
    }), seed, count)
    return Promise.all(results.map(async result => ({ ...result,
      image: settings.imageMode === 'infill' && source ? await compositeInpaint(result.image, source, settings.width, settings.height, trace, matching) : result.image,
      settings: { ...settings, seed: result.seed },
    })))
  }
}
