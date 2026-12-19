import type { GenerationBatch } from '../core/GenerationBatch'
import { defineStore } from 'pinia'
import { computed, ref, shallowRef } from 'vue'
import { clone, newId, newPanel, newProject, type Asset, type Page, type Panel, type Project, type ProjectGenerationDefaults } from '../core/model'
import { type Layout, mangaOrder, moveQuad } from '../core/PanelLayoutEngine'
import { projectStorage } from '../core/ProjectStorage'
import { applyLibraryChanges, emptyLibrary, emptyPreferences, libraryDiff, type LibraryChange } from '../core/SharedLibrary'

function moveItem<T>(items: T[], index: number, by: number) {
  const next = index + by
  if (index >= 0 && next >= 0 && next < items.length) {
    const [item] = items.splice(index, 1)
    items.splice(next, 0, item!)
  }
}

function copyPanel(panel: Panel, offset = false): Panel {
  const copy = clone(panel)
  const oldActiveId = copy.activeId
  copy.id = newId()
  for (const item of copy.candidates) {
    const oldId = item.id
    item.id = newId()
    if (oldActiveId === oldId) copy.activeId = item.id
  }
  for (const bubble of copy.bubbles) bubble.id = newId()
  if (offset) copy.points = moveQuad(copy.points, { x: 0.025, y: 0.025 })
  return copy
}

interface HistoryEntry { project: Project; changes: LibraryChange[] }

interface Workspace {
  project: Project
  pageId: string
  selected: string[]
  bubbleId: string
  history: HistoryEntry[]
  future: HistoryEntry[]
  saveFailed: boolean
}

export const useMangaEditor = defineStore('manga-editor', () => {
  const currentProject = shallowRef<Project>()
  const library = shallowRef(emptyLibrary())
  const project = computed(() => currentProject.value ? { ...currentProject.value, ...library.value } : undefined)
  let savedLibrary = library.value
  const pageId = ref('')
  const selected = ref<string[]>([])
  const bubbleId = ref('')
  const history = shallowRef<HistoryEntry[]>([])
  const future = shallowRef<HistoryEntry[]>([])
  const projects = ref<Awaited<ReturnType<typeof projectStorage.list>>>([])
  const openIds = ref<string[]>([])
  const parked = new Map<string, Workspace>()
  const openProjects = computed(() => openIds.value.map(id => ({
    id, name: id === project.value?.id ? project.value.name : parked.get(id)!.project.name,
  })))
  const status = ref('未打开项目')
  const saveFailed = ref(false)
  let writes: Promise<void> = Promise.resolve()
  let revision = 0
  let lastGroup: { name: string; at: number } | undefined

  const page = computed(() => project.value?.pages.find(item => item.id === pageId.value) ?? project.value?.pages[0])
  const panel = computed(() => page.value?.panels.find(item => item.id === selected.value.at(-1)))
  const bubble = computed(() => panel.value?.bubbles.find(item => item.id === bubbleId.value))

  async function refresh() { projects.value = await projectStorage.list() }

  function persist(next: Project, batch?: GenerationBatch) {
    const targetLibrary = library.value
    const ticket = ++revision
    status.value = '保存中…'
    saveFailed.value = false
    const write = writes.then(async () => {
      try {
        const stored = await projectStorage.save(next, libraryDiff(savedLibrary, targetLibrary), batch)
        savedLibrary = targetLibrary
        if (ticket === revision) {
          savedLibrary = stored
          if (libraryDiff(library.value, stored).length) library.value = stored
          status.value = '已保存到本机'
          const summary = { id: next.id, name: next.name, updatedAt: next.updatedAt }
          projects.value = [summary, ...projects.value.filter(item => item.id !== next.id)]
        }
      } catch (problem) {
        if (ticket === revision) {
          status.value = problem instanceof Error && problem.message.startsWith('共享库')
            ? problem.message : '保存失败，请重试或导出备份'
          saveFailed.value = true
        }
        if (batch) throw problem
      }
    })
    writes = write.catch(() => {})
    return write
  }

  function commit(edit: (draft: Project) => void, group?: string, batch?: GenerationBatch) {
    const previous = project.value
    if (!previous) return
    const prior = batch ? { document: currentProject.value, history: history.value, future: future.value } : undefined
    const next = clone(previous)
    edit(next)
    // Capture progress after the mutation records the per-panel selection.
    if (batch) batch = clone(batch)
    if (JSON.stringify(next) === JSON.stringify(previous)) return batch ? persist(previous, batch) : undefined
    const changes = libraryDiff(previous, next)
    for (const change of changes) {
      if (change.before || !change.after) continue
      change.after.librarySource ??= next.name
      const preferences = (next.libraryPreferences ??= emptyPreferences())[change.kind]
      if (!preferences.includes(change.id)) preferences.push(change.id)
    }
    next.updatedAt = new Date().toISOString()
    const now = Date.now()
    if (changes.length || !group || lastGroup?.name !== group || now - lastGroup.at > 850) {
      history.value = [...history.value.slice(-49), { project: previous, changes }]
    }
    lastGroup = !changes.length && group ? { name: group, at: now } : undefined
    future.value = []
    if (changes.length) library.value = { characters: next.characters, scenes: next.scenes, stylePresets: next.stylePresets }
    currentProject.value = { ...next, ...emptyLibrary() }
    const snapshot = currentProject.value
    const write = persist(next, batch)
    if (!prior) return write
    return write.catch(error => {
      // The image is already staged separately. If the atomic project + progress
      // transaction aborts, leave the old selection in place for a save-only retry.
      if (currentProject.value === snapshot) {
        currentProject.value = prior.document
        history.value = prior.history
        future.value = prior.future
        lastGroup = undefined
      }
      throw error
    })
  }

  function changePage(edit: (draft: Page) => void) {
    const id = page.value?.id
    commit(draft => {
      const page = draft.pages.find(item => item.id === id)
      if (page) edit(page)
    })
  }

  function changePanel(edit: (draft: Panel) => void, id = panel.value?.id, targetPage = page.value?.id, group?: string) {
    commit(draft => {
      const panel = draft.pages.find(item => item.id === targetPage)?.panels.find(item => item.id === id)
      if (panel) edit(panel)
    }, group)
  }

  function changeProjectGeneration<K extends keyof ProjectGenerationDefaults>(field: K, value: ProjectGenerationDefaults[K]) {
    const change = { [field]: value }
    commit(draft => {
      Object.assign(draft.generationDefaults, change)
      for (const page of draft.pages) for (const panel of page.panels) Object.assign(panel.generation, change)
    })
  }

  function selectPage(id: string) {
    pageId.value = id
    selected.value = []
    bubbleId.value = ''
  }

  function select(id: string, extend = false, dialogue = '') {
    if (extend && id) {
      selected.value = selected.value.includes(id) ? selected.value.filter(item => item !== id) : [...selected.value, id]
    } else selected.value = id ? [id] : []
    bubbleId.value = dialogue
  }

  function activate(id: string, doc?: Project) {
    if (project.value?.id === id) return
    if (project.value) parked.set(project.value.id, {
      project: currentProject.value!, pageId: page.value!.id, selected: selected.value, bubbleId: bubbleId.value,
      history: history.value, future: future.value, saveFailed: saveFailed.value,
    })
    const session = parked.get(id)
    const next = session?.project ?? doc
    lastGroup = undefined
    currentProject.value = next
    pageId.value = session?.pageId ?? next?.pages[0]?.id ?? ''
    selected.value = session?.selected ?? []
    bubbleId.value = session?.bubbleId ?? ''
    history.value = session?.history ?? []
    future.value = session?.future ?? []
    saveFailed.value = session?.saveFailed ?? false
    status.value = !next ? '未打开项目' : saveFailed.value ? '保存失败，请重试或导出备份' : '已保存到本机'
    parked.delete(id)
    if (next && !openIds.value.includes(id)) openIds.value.push(id)
    localStorage.setItem('manga.last', id)
  }

  async function open(id: string) {
    if (project.value?.id === id) return
    await writes
    const session = parked.get(id)
    if (session) {
      activate(id)
    } else {
      const doc = await projectStorage.load(id)
      if (!doc) throw new Error('找不到这个项目')
      await writes
      activate(id, doc)
    }
  }

  async function close(id: string) {
    await writes
    const index = openIds.value.indexOf(id)
    if (index < 0) return
    const active = project.value?.id === id
    if (active ? saveFailed.value : parked.get(id)?.saveFailed) {
      throw new Error('这个项目还有未保存的修改。请切回该项目，重试保存后再关闭。')
    }
    if (active) activate(openIds.value[index + 1] ?? openIds.value[index - 1] ?? '')
    openIds.value.splice(index, 1)
    parked.delete(id)
  }

  async function start(doc: Project, assets: Asset[] = []) {
    await writes
    if (libraryDiff(savedLibrary, library.value).length) throw new Error('共享库还有未保存的修改，请先重试保存。')
    const added = await projectStorage.add(doc, assets)
    library.value = savedLibrary = added.library
    activate(added.doc.id, added.doc)
    await refresh()
  }

  async function initialize() {
    library.value = savedLibrary = await projectStorage.sharedLibrary()
    await refresh()
    const id = localStorage.getItem('manga.last')
    if (id === '') return
    const last = projects.value.find(item => item.id === id) ?? projects.value[0]
    if (last) await open(last.id)
  }

  function restoreHistory(from: typeof history, to: typeof history) {
    lastGroup = undefined
    const target = from.value.at(-1)
    const current = currentProject.value
    if (!target || !current) return
    const restored = applyLibraryChanges(library.value, target.changes, true)
    to.value = [...to.value, { project: current, changes: libraryDiff(library.value, restored) }]
    from.value = from.value.slice(0, -1)
    library.value = restored
    const next = { ...target.project, ...emptyLibrary(), updatedAt: new Date().toISOString() }
    currentProject.value = next
    void persist(next)
  }
  const undo = () => restoreHistory(history, future)
  const redo = () => restoreHistory(future, history)

  function addPage(created: Page) {
    if (!project.value || project.value.pages.length >= 300) return
    commit(draft => draft.pages.push(created))
    selectPage(created.id)
  }

  function duplicatePage() {
    if (!page.value || !project.value || project.value.pages.length >= 300) return
    const copy = clone(page.value)
    const index = project.value.pages.findIndex(item => item.id === copy.id)
    copy.id = newId()
    copy.name += ' 副本'
    copy.panels = copy.panels.map(item => copyPanel(item))
    commit(draft => draft.pages.splice(index + 1, 0, copy))
    selectPage(copy.id)
  }

  function removePage() {
    if (!project.value || project.value.pages.length < 2 || !page.value) return
    const index = project.value.pages.findIndex(item => item.id === page.value?.id)
    commit(draft => draft.pages.splice(index, 1))
    selectPage(project.value.pages[Math.max(0, index - 1)]!.id)
  }

  function reorderPage(by: number) {
    const id = page.value?.id
    commit(draft => moveItem(draft.pages, draft.pages.findIndex(item => item.id === id), by))
  }

  function addPanel(points?: Panel['points']) {
    if (!page.value || page.value.panels.length >= 120) return
    const item = newPanel(points, Math.max(-1, ...page.value.panels.map(panel => panel.layer)) + 1, project.value?.generationDefaults)
    changePage(draft => {
      draft.panels.push(item)
      if (!draft.manualOrder) draft.panels = mangaOrder(draft.panels, panel => panel.points[0])
    })
    select(item.id)
  }

  function duplicateSelection() {
    if (bubble.value && panel.value) {
      const copy = { ...clone(bubble.value), id: newId(), layer: Math.max(...panel.value.bubbles.map(item => item.layer)) + 1 }
      changePanel(draft => draft.bubbles.push(copy))
      bubbleId.value = copy.id
      return
    }
    const members = page.value?.panels.filter(item => selected.value.includes(item.id)) ?? []
    if (!page.value || !members.length || page.value.panels.length + members.length > 120) return
    let layer = Math.max(-1, ...page.value.panels.map(item => item.layer))
    const copies = members.map(item => ({ ...copyPanel(item, true), layer: ++layer }))
    changePage(draft => draft.panels.push(...copies))
    selected.value = copies.map(item => item.id)
  }

  function removeSelection() {
    const id = bubble.value?.id
    if (id) {
      changePanel(draft => { draft.bubbles = draft.bubbles.filter(item => item.id !== id) })
      bubbleId.value = ''
      return
    }
    changePage(draft => { draft.panels = draft.panels.filter(item => !selected.value.includes(item.id)) })
    selected.value = []
  }

  function reorder(by: number, layers: boolean) {
    const id = panel.value?.id
    const dialogue = bubble.value?.id
    if (dialogue) {
      if (layers) {
        changePage(draft => {
          const items = draft.panels.flatMap(panel => panel.bubbles).sort((a, b) => a.layer - b.layer)
          moveItem(items, items.findIndex(item => item.id === dialogue), by)
          items.forEach((item, index) => { item.layer = index })
        })
      } else {
        changePanel(draft => moveItem(draft.bubbles, draft.bubbles.findIndex(item => item.id === dialogue), by))
      }
      return
    }
    changePage(draft => {
      const items = layers ? [...draft.panels].sort((a, b) => a.layer - b.layer) : draft.panels
      moveItem(items, items.findIndex(item => item.id === id), by)
      if (layers) items.forEach((item, index) => { item.layer = index })
      else draft.manualOrder = true
    })
  }

  return {
    project, page, panel, bubble, selected, bubbleId, projects, openProjects, status, saveFailed, history, future,
    initialize, open, close, start, create: (name: string, layout: Layout | null) => start(newProject(name, layout)),
    commit, waitForWrites: () => writes, changePage, changePanel, changeProjectGeneration, selectPage, select, undo, redo, addPage, duplicatePage, removePage,
    reorderPage, addPanel, duplicateSelection, removeSelection, reorder,
    retry: () => project.value && persist(project.value),
  }
})
