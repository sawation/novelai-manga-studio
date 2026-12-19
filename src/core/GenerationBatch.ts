import { type GenerationRequest, randomSeed } from './GenerationProvider'
import { type Candidate, type Page, type Panel, type Project, newId } from './model'
import { mangaOrder } from './PanelLayoutEngine'
import { estimateJobs, pageGenerationJobs, panelGenerationRequest, validateGenerationJobs, type PanelJob } from './PageGeneration'
import { opusEligible, type NovelAIAccount } from './NovelAICost'

export type BatchMode = 'fill' | 'redraw'
export interface BatchOptions {
  mode: BatchMode
  includeLocked: boolean
  reuseSeed: boolean
  appendOnly: boolean
  opusOnly: boolean
}

export type TaskState = 'pending' | 'sending' | 'received' | 'saved' | 'failed' | 'unknown' | 'skipped'
export type BatchState = 'ready' | 'running' | 'paused' | 'stopped' | 'finished'

export interface BatchTask {
  id: string; projectId: string; batchId: string; pageId: string; panelId: string
  pageOrder: number; pageName: string; panelOrder: number; panelsOnPage: number; readingOrder?: number
  index: number; count: number; revision?: string
  fingerprint: string; request: GenerationRequest
  state: TaskState; candidate?: Candidate; error?: string; activeAfterSave?: string | null
}
export interface BatchTarget {
  pageId: string; panelId: string; originalActiveId: string | null
  initialCandidates?: string[]
}

export interface GenerationBatch {
  id: string; projectId: string; startedAt: number; options: BatchOptions; pageIds: string[]
  tasks: BatchTask[]; targets: BatchTarget[]; state: BatchState; error?: string; rolledBack?: boolean
}

export interface BatchIssue {
  pageId: string; panelId: string; where: string; message: string
}

function orderedPanels(page: Page) {
  return page.manualOrder ? page.panels : mangaOrder(page.panels, item => item.points[0])
}

/** Displayed candidates are mutable, but source/reference IDs and drawing inputs are frozen. */
export function targetFingerprint(project: Project, page: Page, panel: Panel, sourceAssetId?: string) {
  const { activeId: _active, candidates: _candidates, ...drawing } = panel
  const request = panelGenerationRequest(project, page, panel)
  return JSON.stringify([page.width, page.height, page.manualOrder, drawing, { ...request, sourceAssetId }], (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value)
}

export function batchPreview(project: Project, selectedIds: Iterable<string>, options: BatchOptions, account?: NovelAIAccount) {
  const selected = new Set(selectedIds)
  const pages = project.pages.filter(page => selected.has(page.id))
  const jobs: { page: Page; panel: Panel; job: PanelJob; position: number; panelCount: number; panelPosition: number }[] = []
  const issues: BatchIssue[] = []
  const warnings: BatchIssue[] = []
  const skipped: BatchIssue[] = []
  let position = 0
  for (const page of pages) {
    const planned = new Map(pageGenerationJobs(project, page, undefined, 'novelai', options.mode, options.includeLocked).map(job => [job.panelId, job]))
    const panels = orderedPanels(page)
    const eligibleCount = planned.size
    if (eligibleCount) position++
    let panelPosition = 0
    panels.forEach((panel, i) => {
      const issue = (message: string): BatchIssue => ({ pageId: page.id, panelId: panel.id, where: page.name + ' · 第 ' + (i + 1) + ' 格', message })
      if (panel.generationLocked && !options.includeLocked) { skipped.push(issue('已锁定')); return }
      if (panel.generation.imageMode === 'infill') { skipped.push(issue('局部重绘需单独操作')); return }
      const job = planned.get(panel.id)
      if (!job) { skipped.push(issue('有效候选已齐')); return }
      jobs.push({ page, panel, job, position, panelCount: eligibleCount, panelPosition: ++panelPosition })
      const unbound = [...new Set(panel.cast.filter(role => role.kind !== 'object' && role.useAppearance !== false
        && role.role && (!role.characterId || !project.characters.some(character => character.id === role.characterId)))
        .map(role => role.role))]
      if (unbound.length) warnings.push(issue('待绑定：' + unbound.join('、')))
      try { validateGenerationJobs([job]) }
      catch (e) { issues.push(issue((e instanceof Error ? e.message : String(e)).replace(/^第 \d+ 格：/, ''))) }
      if (options.opusOnly && (job.request.preciseReferences?.length || !opusEligible(job.request.settings))) {
        issues.push(issue('不符合仅按 Opus 条件发送；请调整参数或明确允许 Anlas。'))
      }
    })
  }
  if (!options.opusOnly && account?.anlas !== undefined) {
    // The preview interval is shown separately; this is a conservative advisory, not a service quote.
    const estimate = estimateJobs(jobs.map(item => item.job), account)
    if (estimate.minimum > account.anlas) warnings.push({ pageId: '', panelId: '', where: '账号', message: '预计最低 Anlas 超过当前余额。' })
  }
  return { jobs, pages, pendingPageCount: position, issues, warnings, skipped, estimate: estimateJobs(jobs.map(item => item.job), account) }
}

export function freezeBatch(project: Project, preview: ReturnType<typeof batchPreview>, options: BatchOptions, nextSeed = randomSeed): GenerationBatch {
  const id = newId()
  const tasks: BatchTask[] = []
  const targets: BatchTarget[] = []
  for (const { page, panel, job, position, panelCount, panelPosition } of preview.jobs) {
    const fingerprint = targetFingerprint(project, page, panel, job.request.sourceAssetId)
    targets.push({ pageId: page.id, panelId: panel.id, originalActiveId: panel.activeId,
      initialCandidates: panel.candidates.map(item => item.id) })
    const visible = panel.candidates.find(c => c.id === panel.activeId)
    const originalSeeds = [visible, ...panel.candidates.filter(c => !c.edit && c.source === 'novelai'
      && c.scriptRevision === panel.scriptRevision && c.id !== visible?.id)]
      .flatMap(candidate => candidate?.settings?.seed === null || candidate?.settings?.seed === undefined ? [] : [candidate.settings.seed])
    const used = new Set<number>()
    const historical = new Set(panel.candidates.flatMap(c => c.settings?.seed === null || c.settings?.seed === undefined ? [] : [c.settings.seed]))
    for (let n = 0; n < job.count; n++) {
      const base = options.mode === 'redraw' ? options.reuseSeed ? originalSeeds[0] ?? job.request.settings.seed : null : job.request.settings.seed
      let seed = options.mode === 'redraw' && options.reuseSeed && originalSeeds[n] !== undefined
        ? originalSeeds[n]! : base === null ? nextSeed() >>> 0 : (base + n) >>> 0
      while (used.has(seed) || (options.mode === 'redraw' && !options.reuseSeed && historical.has(seed))) seed = (seed + 1) >>> 0
      used.add(seed)
      tasks.push({
        id: newId(), projectId: project.id, batchId: id, pageId: page.id, panelId: panel.id, pageOrder: position,
        pageName: page.name, panelOrder: panelPosition, readingOrder: job.order, panelsOnPage: panelCount, index: n + 1, count: job.count,
        revision: job.scriptRevision, fingerprint, request: { ...job.request, settings: { ...job.request.settings, seed, samples: 1 } }, state: 'pending',
      })
    }
  }
  return { id, projectId: project.id, startedAt: Date.now(), options: { ...options },
    pageIds: preview.pages.map(page => page.id), tasks, targets, state: 'ready' }
}

export function sameTarget(project: Project | undefined, task: BatchTask, batch: GenerationBatch) {
  if (project?.id !== task.projectId) return false
  const page = project.pages.find(item => item.id === task.pageId)
  const panel = page?.panels.find(item => item.id === task.panelId)
  if (!page || !panel || targetFingerprint(project, page, panel, task.request.sourceAssetId) !== task.fingerprint) return false
  const target = batch.targets.find(item => item.pageId === page.id && item.panelId === panel.id)
  if (!target) return false
  // Permit only the queue's own writes. A manual selection or an extra single
  // generation while paused needs review before a frozen task can replace it.
  const saved = batch.tasks.filter(item => item.pageId === page.id && item.panelId === panel.id && item.state === 'saved')
  if (target.initialCandidates) {
    const expected = new Set([...target.initialCandidates, ...saved.map(item => item.id)])
    if (panel.candidates.length !== expected.size || panel.candidates.some(item => !expected.has(item.id))) return false
  }
  const last = saved.at(-1)
  if (!last) return panel.activeId === target.originalActiveId
  return last.activeAfterSave === undefined || panel.activeId === last.activeAfterSave
}

export function applyBatchCandidate(batch: GenerationBatch, task: BatchTask, panel: Panel) {
  const item = task.candidate
  if (!item || panel.candidates.some(candidate => candidate.id === item.id)) return
  const fresh = !panel.candidates.some(candidate => candidate.batchId === batch.id)
  const active = panel.candidates.find(candidate => candidate.id === panel.activeId)
  const firstOfRevision = task.revision !== undefined && !panel.candidates.some(candidate =>
    candidate.source === item.source && candidate.scriptRevision === task.revision && !candidate.edit)
  panel.candidates.push(item)
  if (batch.options.mode === 'redraw') {
    if (fresh && !batch.options.appendOnly) panel.activeId = item.id
  } else if (!active || active.source === 'mock' || firstOfRevision) {
    panel.activeId = item.id
  }
}
