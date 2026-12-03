import { newId, type Candidate, type Panel } from './model'
import type { GenerationRequest, GenerationResult } from './GenerationProvider'
import { makeAsset, projectStorage } from './ProjectStorage'

export async function importedCandidate(file: File): Promise<Candidate> {
  const asset = await projectStorage.putAsset(await makeAsset(file, file.name))
  return {
    id: newId(), assetId: asset.id, source: 'import', date: new Date().toISOString(),
    prompt: '', negative: '', settings: null, characters: [],
  }
}
export async function generatedCandidate(request: GenerationRequest, result: GenerationResult): Promise<Candidate> {
  const asset = await projectStorage.putAsset(await makeAsset(result.image, 'Seed ' + result.seed))
  return {
    id: newId(), assetId: asset.id, source: request.settings.provider, date: new Date().toISOString(),
    sourceAssetId: request.sourceAssetId, preciseReferences: request.preciseReferences,
    prompt: request.positive, negative: request.negative, settings: result.settings, characters: request.characters,
  }
}
export function useCandidate(panel: Panel, item: Candidate) {
  panel.candidates.push(item)
  panel.activeId = item.id
}
