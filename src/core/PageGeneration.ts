import { clone, type GenerationSettings, type Page, type Panel, type Project } from './model'
import { bounds, clamp, mangaOrder } from './PanelLayoutEngine'
import { buildPrompt } from './PromptBuilder'
import { compatibleSettings, validateNovelRequest } from './NovelAIProvider'
import { estimateNovelAI, type NovelAIAccount } from './NovelAICost'
import type { GenerationRequest } from './GenerationProvider'
import { panelPreciseReferences, preciseReferenceCost } from './PreciseReferences'

export interface PanelJob {
  panelId: string
  order: number
  count: number
  scriptRevision?: string
  request: GenerationRequest
}

export function panelGenerationSettings(page: Page, panel: Panel) {
  const settings = compatibleSettings({ ...panel.generation, provider: 'novelai', separateSamples: true })
  if (!settings.fitFrame) return settings
  const frame = bounds(panel.points)
  const ratio = clamp(frame.width * page.width / (frame.height * page.height), 0.25, 4)
  const budget = clamp(settings.width * settings.height, 65_536, 3_145_728)
  const max = settings.imageMode === 'infill' ? 1600 : 2048
  const sizes = Array.from({ length: max / 64 - 2 }, (_, index) => {
    const width = (index + 3) * 64
    const height = Math.min(max, Math.floor(budget / width / 64) * 64)
    const error = Math.abs(Math.log(width / height / ratio)) + Math.abs(Math.log(width * height / budget)) * 0.7
    return { width, height, error }
  }).filter(size => size.height >= 192).sort((a, b) => a.error - b.error)
  const size = sizes[0]
  return size ? { ...settings, width: size.width, height: size.height } : settings
}

export function panelGenerationRequest(project: Project, page: Page, panel: Panel,
  provider: GenerationSettings['provider'] = 'novelai'): GenerationRequest {
  const settings = { ...panelGenerationSettings(page, panel), provider }
  const { positive, negative, characters } = buildPrompt(project, panel)
  const sourceAssetId = settings.imageMode === 'text' ? undefined
    : panel.candidates.find(candidate => candidate.id === panel.activeId)?.assetId
  const preciseReferences = settings.usePreciseReferences ? panelPreciseReferences(project, panel)
    .map(({ kind, assetId, strength, preferSameOutfit }) => ({ kind, assetId, strength, preferSameOutfit })) : []
  return clone({ positive, negative, characters, settings, sourceAssetId,
    preciseReferences: preciseReferences.length ? preciseReferences : undefined })
}

export function pageGenerationJobs(project: Project, page: Page, panelId?: string, provider: GenerationSettings['provider'] = 'novelai',
  mode: 'fill' | 'redraw' = 'fill', includeLocked = false): PanelJob[] {
  const panels = page.manualOrder ? page.panels : mangaOrder(page.panels, item => item.points[0])
  return panels.flatMap((panel, index) => {
    if (panelId && panel.id !== panelId) return []
    if (!panelId && panel.generationLocked && !includeLocked) return []
    if (panel.generation.imageMode === 'infill') return []
    const filled = panelId || mode === 'redraw' ? 0 : panel.candidates.filter(item =>
      !item.edit && item.source === provider && item.scriptRevision === panel.scriptRevision).length
    const count = panel.generation.samples - filled
    if (count <= 0) return []
    const request = panelGenerationRequest(project, page, panel, provider)
    if (request.settings.seed !== null) request.settings.seed = (request.settings.seed + filled) >>> 0
    return [{ panelId: panel.id, order: index + 1, count, scriptRevision: panel.scriptRevision, request }]
  })
}

export function validateGenerationJobs(jobs: PanelJob[]) {
  for (const job of jobs) {
    try {
      validateNovelRequest(job.request, 1)
    } catch (error) {
      throw new Error('第 ' + job.order + ' 格：' + (error instanceof Error ? error.message : String(error)))
    }
  }
}

export function estimateJobs(jobs: PanelJob[], account?: NovelAIAccount) {
  return jobs.reduce((total, { request, count }) => {
    const referenceCount = request.preciseReferences?.length ?? 0
    const referenceFee = referenceCount * preciseReferenceCost * count
    const estimate = estimateNovelAI(request.settings, count, referenceCount ? undefined : account)
    return {
      count: total.count + count, minimum: total.minimum + estimate.minimum + referenceFee,
      maximum: total.maximum + estimate.maximum + referenceFee, referenceFee: total.referenceFee + referenceFee,
    }
  }, { count: 0, minimum: 0, maximum: 0, referenceFee: 0 })
}
