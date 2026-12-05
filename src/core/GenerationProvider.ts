import type { GenerationReference, GenerationSettings } from './model'
import type { CharacterPrompt } from './PromptBuilder'

export interface GenerationRequest {
  inpaintServerColorCorrection?: boolean
  positive: string
  negative: string
  characters: CharacterPrompt[]
  settings: GenerationSettings
  sourceAssetId?: string
  preciseReferences?: GenerationReference[]
}
export interface GenerationResult {
  image: Blob
  seed: number
  settings: GenerationSettings
}
export interface GenerationProvider {
  generate(request: GenerationRequest): Promise<GenerationResult>
}
export const randomSeed = () => crypto.getRandomValues(new Uint32Array(1))[0]!

export async function generateMockPreview(request: GenerationRequest, label: string): Promise<GenerationResult> {
  const seed = request.settings.seed ?? randomSeed()
  const { width, height } = request.settings
  const scale = 384 / Math.max(width, height)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const context = canvas.getContext('2d')!
  const fontSize = Math.max(8, Math.min(18, canvas.width / 11, canvas.height / 6))
  context.fillStyle = 'hsl(' + (seed % 360) + ' 25% 87%)'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.fillStyle = '#24262d'
  context.font = fontSize + 'px sans-serif'
  context.textAlign = 'center'
  context.textBaseline = 'middle'
  context.fillText('Mock 离线预览', canvas.width / 2, canvas.height / 2 - fontSize / 2, canvas.width * .9)
  context.fillText(label, canvas.width / 2, canvas.height / 2 + fontSize, canvas.width * .9)
  const image = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('无法创建离线预览')), 'image/png')
  })
  return { image, seed, settings: { ...request.settings, seed } }
}
