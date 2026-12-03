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
