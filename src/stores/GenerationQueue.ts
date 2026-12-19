import { defineStore } from 'pinia'
import { computed, ref, shallowRef, watch } from 'vue'
import { clone, type Asset, type Candidate, type Project } from '../core/model'
import { batchPreview, freezeBatch, sameTarget, applyBatchCandidate,
  type BatchOptions, type BatchTask, type GenerationBatch } from '../core/GenerationBatch'
import { makeAsset, projectStorage } from '../core/ProjectStorage'
import { NovelAIBusyError, NovelAIPreflightCancelled, NovelAIProvider, NovelAIResponseError } from '../core/NovelAIProvider'
import { hasOpusUsage, estimateNovelAI, opusEligible } from '../core/NovelAICost'
import type { NativeBridge } from '../core/NativeBridge'
import { preciseReferenceCost } from '../core/PreciseReferences'
import { useMangaEditor } from './MangaEditor'

const lockName = 'manga-generation-batch'
const text = (error: unknown, fallback: string) => error instanceof Error
  ? error.message.replace(/\bBearer\s+\S+|\bpst-[\w.-]+/gi, '[凭据已省略]').slice(0, 300)
  : fallback
const settled = (job: BatchTask) => job.state === 'saved' || job.state === 'skipped'

export const useGenerationQueue = defineStore('generation-queue', () => {
  const editor = useMangaEditor()
  const selected = shallowRef<GenerationBatch>()
  const recent = shallowRef<{ id: string; startedAt: number; state: GenerationBatch['state'] }[]>([])
  const busy = ref(false)
  const ready = ref(false)
  const inFlight = ref('')
  const feedback = ref('')
  const intent = ref<'pause' | 'stop' | ''>('')
  const latestImported = shallowRef(new Map<string, string[]>())
  let working: GenerationBatch | undefined
  const retained = new Map<string, { batch: GenerationBatch; jobId: string; asset: Asset }>()
  let readVersion = 0
  const batch = computed(() => selected.value?.projectId === editor.project?.id ? selected.value : undefined)
  const latestImportIds = computed(() => {
    const project = editor.project
    const projectId = project?.id
    let prior: string[] = []
    if (projectId && !latestImported.value.has(projectId)) {
      try {
        const stored: unknown = JSON.parse(localStorage.getItem('manga.last-json-import.' + projectId) ?? '[]')
        if (Array.isArray(stored)) prior = stored.filter((id): id is string => typeof id === 'string')
      } catch { /* Without local preferences, the last-import scope is omitted. */ }
    }
    const ids = latestImported.value.get(projectId ?? '') ?? prior
    return project?.pages.filter(page => ids.includes(page.id)).map(page => page.id) ?? []
  })

  function recordImport(projectId: string, pageIds: string[]) {
    latestImported.value = new Map(latestImported.value).set(projectId, [...pageIds])
    try { localStorage.setItem('manga.last-json-import.' + projectId, JSON.stringify(pageIds)) } catch { /* Still available in this session. */ }
  }

  const publish = (value: GenerationBatch) => { selected.value = clone(value) }
  async function exclusive<T>(action: () => Promise<T>): Promise<T> {
    if (globalThis.navigator?.locks) {
      return navigator.locks.request(lockName, { ifAvailable: true }, lock => {
        if (!lock) throw new Error('另一个窗口正在运行绘制批次')
        return action()
      })
    }
    return action()
  }

  async function load(projectId?: string, batchId?: string) {
    const version = ++readVersion
    ready.value = false
    feedback.value = ''
    if (!projectId) { selected.value = undefined; recent.value = []; return }
    try {
      const data = await projectStorage.batches(projectId)
      const selectedOnDisk = batchId ? data.find(item => item.id === batchId) : data[0]
      const snapshot = selectedOnDisk ? retained.get(selectedOnDisk.id)?.batch ?? selectedOnDisk : undefined
      if (version !== readVersion || busy.value) return
      if (snapshot && !retained.has(snapshot.id) && (snapshot.state === 'running' || snapshot.tasks.some(job => job.state === 'sending'))) {
        try {
          await exclusive(async () => {
            const fromDisk = await projectStorage.batch(snapshot.id)
            if (!fromDisk || version !== readVersion || busy.value) return
            Object.assign(snapshot, fromDisk)
            if (snapshot.state === 'running') snapshot.state = 'paused'
            for (const job of snapshot.tasks) {
              if (job.state === 'sending') {
                job.state = 'unknown'
                job.error = '上次应用退出时请求仍在发送，无法确认服务端结果。'
              }
            }
            await projectStorage.saveBatch(snapshot)
          })
        } catch (e) { feedback.value = text(e, '读取上次进度失败') }
      }
      if (version !== readVersion || busy.value) return
      recent.value = data.map(({ id, startedAt, state }) => ({ id, startedAt, state }))
      selected.value = snapshot
      ready.value = true
    } catch (e) {
      if (version !== readVersion) return
      selected.value = undefined
      feedback.value = '无法读取本机绘制记录，请勿启动新批次。' + text(e, '')
    }
  }

  watch(() => editor.project?.id, id => {
    if (busy.value) {
      if (!intent.value) intent.value = 'pause'
      return
    }
    void load(id)
  }, { immediate: true, flush: 'sync' })

  function currentTarget(job: BatchTask) {
    try { return !!working && sameTarget(editor.project, job, working) } catch { return false }
  }

  function maySubmit(b: GenerationBatch, job: BatchTask) {
    if (intent.value) return false
    if (editor.saveFailed) {
      b.error = '本机保存失败，请先重试保存。'
      return false
    }
    if (!currentTarget(job)) {
      job.error = '目标已调整、移除或切换项目，请核对或跳过。'
      b.error = where(job) + '：' + job.error
      return false
    }
    return true
  }
  const where = (job: BatchTask) => job.pageName + ' · 第 ' + (job.readingOrder ?? job.panelOrder) + ' 格'

  async function persist(b: GenerationBatch, asset?: Asset) {
    publish(b)
    await projectStorage.saveBatch(b, asset)
  }

  async function saveReceived(b: GenerationBatch, job: BatchTask, forceAppend = false) {
    const buffered = retained.get(b.id)
    if (buffered?.jobId === job.id) {
      await persist(b, buffered.asset)
      retained.delete(b.id)
    }
    if (!currentTarget(job)) {
      const panelStillExists = editor.project?.id === job.projectId && editor.project.pages
        .find(page => page.id === job.pageId)?.panels.some(panel => panel.id === job.panelId)
      if (!forceAppend || !panelStillExists) {
        b.error = where(job) + '：已保留返回图片；目标已变化，未覆盖分镜。'
        return false
      }
    }
    job.state = 'saved'
    delete job.error
    try {
      const write = editor.commit(doc => {
        const panel = doc.pages.find(page => page.id === job.pageId)!.panels.find(item => item.id === job.panelId)!
        if (forceAppend) {
          if (job.candidate && !panel.candidates.some(item => item.id === job.id)) panel.candidates.push(job.candidate)
        } else applyBatchCandidate(b, job, panel)
        job.activeAfterSave = panel.activeId
      }, undefined, b)
      if (!write) throw new Error('无法保存到目标项目')
      await write
      publish(b)
      return true
    } catch (e) {
      job.state = 'received'
      job.error = '图片已收到，候选写入未完成。可重试保存，不会重新发送。'
      throw e
    }
  }

  async function run(b: GenerationBatch, bridge: NativeBridge, only?: Set<string>) {
    const novel = new NovelAIProvider(bridge)
    b.state = 'running'
    delete b.error
    await persist(b)
    await editor.waitForWrites()
    // Validate all source and reference files before requesting any image.
    const checkedAssets = new Set<string>()
    for (const job of b.tasks) {
      if (only ? !only.has(job.id) || job.state !== 'failed' : job.state !== 'pending') continue
      if (intent.value) break
      for (const id of [job.request.sourceAssetId, ...(job.request.preciseReferences ?? []).map(item => item.assetId)]) {
        if (!id || checkedAssets.has(id)) continue
        if (!await projectStorage.asset(id)) {
          job.state = 'failed'
          job.error = '底图或精准参考文件不存在；未发送该请求。'
          b.state = 'paused'
          b.error = where(job) + '：' + job.error
          await persist(b)
          return
        }
        checkedAssets.add(id)
      }
    }
    for (const job of b.tasks) {
      if (intent.value) break
      if (settled(job)) continue
      if (job.state === 'received') {
        inFlight.value = job.id
        if (!await saveReceived(b, job)) break
        continue
      }
      if (only && !only.has(job.id)) continue
      if (only && job.state === 'failed') { job.state = 'pending'; delete job.error }
      if (job.state !== 'pending') {
        b.error = where(job) + '：请先处理失败项或结果未知项。'
        break
      }
      if (!maySubmit(b, job)) break
      delete job.error
      inFlight.value = job.id
      let prepared: Awaited<ReturnType<NovelAIProvider['prepareSource']>>
      try {
        if (navigator.onLine === false) throw new Error('设备离线，尚未发送。')
        prepared = await novel.prepareSource(job.request)
        if (!maySubmit(b, job)) break
        if (b.options.opusOnly && (job.request.preciseReferences?.length || !opusEligible(job.request.settings))) {
          throw new Error('该任务不符合 Opus 单张条件，未发送。')
        }
        const account = await novel.account()
        if (b.options.opusOnly && !hasOpusUsage(account)) throw new Error('无法确认剩余 Opus 生图额度，未发送。')
        if (!b.options.opusOnly && account.anlas !== undefined) {
          const minimum = estimateNovelAI(job.request.settings, 1, job.request.preciseReferences?.length ? undefined : account).minimum
            + (job.request.preciseReferences?.length ?? 0) * preciseReferenceCost
          if (minimum > account.anlas) throw new Error('预估所需 Anlas 超过当前余额，未发送。')
        }
      } catch (error) {
        job.state = 'failed'
        job.error = text(error, '账户、网络或底图检查失败，未发送')
        b.error = where(job) + '：' + job.error
        break
      }
      if (!maySubmit(b, job)) break
      job.state = 'sending'
      try { await persist(b) }
      catch (error) { job.state = 'pending'; throw error }
      if (!maySubmit(b, job)) { job.state = 'pending'; break }
      try {
        // The source was prepared before marking the request in flight, and is fixed by asset ID.
        const [result] = await novel.generateBatch(job.request, 1, prepared ?? {}, undefined, undefined, () => maySubmit(b, job))
        if (!result) throw new Error('请求已发送但未返回有效图片')
        const asset = await makeAsset(result.image, 'Seed ' + result.seed)
        const item: Candidate = {
          id: job.id, batchId: b.id, assetId: asset.id, source: 'novelai',
          scriptRevision: job.revision, date: new Date().toISOString(),
          sourceAssetId: job.request.sourceAssetId, preciseReferences: job.request.preciseReferences,
          prompt: job.request.positive, negative: job.request.negative, settings: result.settings, characters: job.request.characters,
        }
        job.candidate = item
        job.state = 'received'
        retained.set(b.id, { batch: b, jobId: job.id, asset })
        if (!await saveReceived(b, job)) break
      } catch (error) {
        if (error instanceof NovelAIPreflightCancelled) { job.state = 'pending'; break }
        if (job.state !== 'received') {
          const knownRejection = error instanceof NovelAIBusyError
            || error instanceof NovelAIResponseError && [400, 401, 402, 403, 404, 422, 429].includes(error.status)
          job.state = knownRejection ? 'failed' : 'unknown'
          job.error = knownRejection ? text(error, '服务拒绝了请求')
            : '结果未知：传输中断或未能确认响应。请手动跳过，或承担可能重复扣费后重试。'
        } else job.error = '已收到图片，但存储失败。请重试保存，不会重新请求 NovelAI。'
        b.error = where(job) + '：' + job.error
        if (retained.get(b.id)?.jobId === job.id) {
          // Do not persist a received marker without the corresponding asset.
          b.state = 'paused'
          publish(b)
          return
        }
        break
      }
    }
    b.state = intent.value === 'stop' ? 'stopped' : b.tasks.every(settled) ? 'finished' : 'paused'
    await persist(b)
  }

  async function handle(action: () => Promise<void>) {
    if (busy.value) return
    busy.value = true
    intent.value = ''
    feedback.value = ''
    try { await exclusive(action) }
    catch (error) {
      feedback.value = '队列未继续：' + text(error, '本机存储不可用')
      if (working) {
        working.state = 'paused'
        // A restarted worker will recover the durable sending marker, if any, as unknown.
        publish(working)
      }
    } finally {
      working = undefined
      inFlight.value = ''
      intent.value = ''
      busy.value = false
      if (selected.value?.projectId !== editor.project?.id) void load(editor.project?.id)
      else if (selected.value && !retained.has(selected.value.id)) {
        // Keep the current diagnostic and batch visible when completion updates arrive.
        const id = selected.value.id
        try {
          const history = await projectStorage.batches(selected.value.projectId)
          if (selected.value?.id === id) recent.value = history.map(({ id, startedAt, state }) => ({ id, startedAt, state }))
        } catch { /* A storage failure is already reported by the operation. */ }
      }
    }
  }

  function start(project: Project, plan: ReturnType<typeof batchPreview>, options: BatchOptions, bridge: NativeBridge) {
    if (editor.project?.id !== project.id || !ready.value || busy.value || plan.issues.length || !plan.jobs.length
      || batch.value && ['ready', 'running', 'paused'].includes(batch.value.state)) return
    const b = freezeBatch(project, plan, options)
    return handle(async () => {
      const previous = (await projectStorage.batches(project.id)).find(entry => ['ready', 'running', 'paused'].includes(entry.state))
      if (previous) {
        publish(previous)
        throw new Error('该项目有尚未结束的批次，请先处理')
      }
      working = b
      await run(b, bridge)
    })
  }

  function resume(bridge: NativeBridge, failedOnly = false) {
    const b = batch.value
    if (!b || busy.value || !ready.value || b.rolledBack || b.state === 'finished' || b.state === 'running') return
    return handle(async () => {
      const saved = retained.get(b.id)?.batch ?? await projectStorage.batch(b.id) ?? b
      if (saved.state === 'finished' || saved.rolledBack) { publish(saved); return }
      if (saved.state === 'running' || saved.tasks.some(job => job.state === 'sending')) {
        throw new Error('批次状态已变化，请重新打开项目核对发送记录。')
      }
      const only = failedOnly ? new Set(saved.tasks.filter(job => job.state === 'failed').map(job => job.id)) : undefined
      working = saved
      await run(saved, bridge, only)
    })
  }

  function resolveTask(id: string, mode: 'retry' | 'skip' | 'append') {
    const b = batch.value
    if (!b || busy.value || b.rolledBack) return
    return handle(async () => {
      const saved = retained.get(b.id)?.batch ?? await projectStorage.batch(b.id) ?? b
      const job = saved.tasks.find(item => item.id === id)
      if (!job || settled(job)) return
      working = saved
      if (mode === 'append' && job.state === 'received') await saveReceived(saved, job, true)
      if (mode === 'retry' && job.state === 'unknown') { job.state = 'pending'; delete job.error }
      if (mode === 'skip' && ['unknown', 'failed', 'received', 'pending'].includes(job.state)) {
        const buffered = retained.get(b.id)
        if (buffered?.jobId === job.id) {
          await persist(saved, buffered.asset)
          retained.delete(b.id)
        }
        job.state = 'skipped'
        delete job.error
      }
      saved.state = saved.tasks.every(settled) ? 'finished' : 'paused'
      await persist(saved)
    })
  }

  function stop() {
    if (busy.value) { intent.value = 'stop'; return }
    const b = batch.value
    if (!b) return
    return handle(async () => {
      const saved = retained.get(b.id)?.batch ?? await projectStorage.batch(b.id) ?? b
      saved.state = 'stopped'
      await persist(saved, retained.get(b.id)?.asset)
      retained.delete(b.id)
    })
  }

  function rollback() {
    const b = batch.value
    if (!b || busy.value || b.options.mode !== 'redraw' || b.rolledBack || !b.tasks.some(task => task.state === 'saved')) return
    return handle(async () => {
      const saved = retained.get(b.id)?.batch ?? await projectStorage.batch(b.id) ?? b
      if (saved.rolledBack || editor.project?.id !== saved.projectId) return
      const buffered = retained.get(b.id)
      if (buffered) { await persist(saved, buffered.asset); retained.delete(b.id) }
      saved.state = 'stopped'
      saved.rolledBack = true
      const write = editor.commit(doc => {
        for (const target of saved.targets) {
          const panel = doc.pages.find(page => page.id === target.pageId)?.panels.find(item => item.id === target.panelId)
          if (panel?.candidates.some(item => item.batchId === saved.id)
            && (target.originalActiveId === null || panel.candidates.some(item => item.id === target.originalActiveId))) {
            panel.activeId = target.originalActiveId
          }
        }
      }, undefined, saved)
      if (!write) throw new Error('无法保存回退结果')
      await write
      publish(saved)
    })
  }

  return {
    batch, recent, busy, ready, inFlight, feedback, intent, latestImportIds,
    start, resume, resolveTask, stop, rollback, recordImport,
    pause: () => { if (busy.value && !intent.value) intent.value = 'pause' },
    selectBatch: (id: string) => load(editor.project?.id, id),
  }
})
