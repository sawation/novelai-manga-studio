<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { ZodError } from 'zod'
import {
  PhArrowClockwise, PhArrowCounterClockwise, PhBooks, PhCheckCircle, PhCopy,
  PhCursor, PhDownloadSimple, PhEye, PhFilePlus, PhFolderOpen, PhGearSix, PhImage,
  PhList, PhMapPin, PhMoon, PhPlus, PhRectangle, PhSlidersHorizontal, PhSparkle, PhSun, PhTextT,
  PhTrashSimple, PhX,
} from '@phosphor-icons/vue'
import MangaCanvas from './components/MangaCanvas.vue'
import PanelInspector from './components/PanelInspector.vue'
import GeneratePanel from './components/GeneratePanel.vue'
import ProjectSidebar from './components/ProjectSidebar.vue'
import StudioDialog from './components/StudioDialog.vue'
import StudioLibrary from './components/StudioLibrary.vue'
import ProjectStyleEditor from './components/ProjectStyleEditor.vue'
import SpatialEditor from './components/SpatialEditor.vue'
import FormNumber from './components/FormNumber.vue'
import { useGenerationQueue } from './stores/GenerationQueue'
import { useMangaEditor } from './stores/MangaEditor'
import { clone, newId, newPage, newPanel, type LayoutTemplate, type Page, type ProjectGenerationDefaults } from './core/model'
import { layouts, layoutRows, moveQuad, type Layout } from './core/PanelLayoutEngine'
import { useAssetPreviews } from './core/previews'
import { importedCandidate, useCandidate } from './core/candidates'
import { importProjectZip, pagePng, pagesZip, projectZip } from './core/ExportEngine'
import { hasGallery, nativeBridge, saveImage, saveOutput } from './core/NativeBridge'
import { NovelAIProvider } from './core/NovelAIProvider'
import { parseScript, revisePageScript, scriptDirector, scriptForRevision, storyboardVersion } from './core/ScriptDirector'
import { storyboardGuide } from './core/StoryboardGuide'
import type { NovelAIAccount } from './core/NovelAICost'
import { newBubble } from './core/DialogueEngine'
import { projectStorage } from './core/ProjectStorage'

type Tab = 'panel' | 'dialogue' | 'image' | 'generation'
type Modal = 'projects' | 'new-page' | 'page' | 'library' | 'script' | 'settings' | 'export' | 'space' | ''
const editor = useMangaEditor()
const generationQueue = useGenerationQueue()
const batchImportRequest = ref(0)
const native = nativeBridge()
const ready = ref(false)
const theme = ref(localStorage.getItem('manga.theme') === 'dark' ? 'dark' : 'light')
const modal = ref<Modal>('')
const mobile = ref<'sidebar' | 'tools' | ''>('')
const mode = ref<'select' | 'draw' | 'crop' | 'hand'>('select')
const tab = ref<Tab>('panel')
const preview = ref(false)
const grid = ref(false)
const guides = ref(false)
const name = ref('')
const layout = ref('six')
const fileName = ref('')
const templateName = ref('')
const addPreset = ref<Layout>('six')
const token = ref('')
const tokenSaved = ref(false)
const tokenMessage = ref('')
const tokenBusy = ref(false)
const account = ref<NovelAIAccount>()
const accountLoading = ref(false)
let accountRevision = 0
const process = ref('')
const generating = ref(false)
const projectTabs = ref<HTMLElement>()
const exportType = ref<'page' | 'pages' | 'project'>('page')
const exportRatio = ref(1)
const script = ref('')
const importingScript = ref(false)
const scriptDrafts = new Map<string, string>()
const revisionSource = ref('')
const scriptExample = JSON.stringify({ version: storyboardVersion, name: '教室里的信', next: '翻页后揭开信封内的字条。', panels: [
    { frame: [5, 5, 95, 31], shot: { shotSize: '远景', cameraHeight: '眼平', action: '小遥挡在门口。' },
      cast: [{ role: '小遥', at: [52, 54], action: 'Stands across the doorway with one hand on the jamb.' }],
      prompt: '1girl in a classroom doorway at sunset, uncluttered upper right.',
      say: [['小遥', '等一下。']] },
    { frame: [[49, 34], [95, 34], [95, 66], [56, 63]], shot: { shotSize: '大特写', cameraPrompt: 'extreme close-up cropped to a sealed envelope and fingertips', action: '指尖攥住信封。' },
      cast: [{ role: '小遥', action: 'Grips the envelope tightly with her fingertips.', detail: 'only one hand is visible' }],
      prompt: 'Amber backlight catches the paper fibers along the envelope seal.' },
    { frame: [5, 70, 95, 95], shot: { shotSize: '中景', cameraPrompt: 'medium two-shot', action: '同桌伸出手。', purpose: '在接信前收页。' },
      cast: [{ role: '小遥', at: [27, 53], action: 'Holds the sealed envelope out at chest height.' },
        { role: '同桌', at: [71, 53], action: 'Reaches for the envelope with one open hand.', expression: 'raised eyebrows' }],
      prompt: 'An empty classroom at sunset. The sealed envelope is centered. Open space in the upper right.',
      say: [['同桌', '给我的？'], ['小遥', '嗯。']] },
  ],
}, null, 2)
const context = ref<{ x: number; y: number }>()
const message = ref('')
const error = ref('')
let toastTimer: ReturnType<typeof setTimeout> | undefined
const uploadProject = ref<HTMLInputElement>()
const uploadImage = ref<HTMLInputElement>()

const wanted = computed(() => new Set(editor.page?.panels.flatMap(panel => panel.candidates
  .filter(item => item.id === panel.activeId || editor.panel?.id === panel.id)
  .flatMap(item => [item.assetId, ...(editor.panel?.id === panel.id && item.edit
    ? [item.sourceAssetId, item.edit.maskAssetId, item.edit.blendMaskAssetId].filter((id): id is string => !!id) : [])])) ?? []))
const assets = useAssetPreviews(wanted, fail)
const tabs = [
  { id: 'panel', title: '分镜', icon: PhSlidersHorizontal },
  { id: 'dialogue', title: '台词', icon: PhTextT },
  { id: 'image', title: '图片', icon: PhImage },
  { id: 'generation', title: '生图', icon: PhSparkle },
] as const
const labels = { projects: '项目管理', 'new-page': '新建页面', page: '页面设置', library: '人物与场景', script: '导入分镜脚本', settings: 'NovelAI 设置', export: '导出', space: '人物点位图' }

watch(theme, next => {
  document.documentElement.dataset.theme = next
  localStorage.setItem('manga.theme', next)
}, { immediate: true })
watch(() => editor.bubble?.id, id => { if (id) tab.value = 'dialogue' })
watch(() => editor.project?.id, (id, previous) => {
  if (previous && editor.openProjects.some(item => item.id === previous)) scriptDrafts.set(previous, script.value)
  script.value = id ? scriptDrafts.get(id) ?? '' : ''
  preview.value = false
  mode.value = 'select'
  context.value = undefined
  mobile.value = ''
  tab.value = editor.bubble ? 'dialogue' : 'panel'
  projectTabs.value?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}, { flush: 'post' })
const valueOf = (event: Event) => (event.target as HTMLInputElement).value

function fail(problem: unknown) {
  clearTimeout(toastTimer)
  const detail = problem instanceof Error ? problem.message : String(problem)
  const text = detail.replace(/^Error invoking remote method '[^']+': Error: /, '')
  error.value = text.startsWith('[') ? '文件字段格式不正确，请核对项目版本或脚本结构' : text
  message.value = ''
}
function announce(text: string) {
  clearTimeout(toastTimer)
  error.value = ''
  message.value = text
  toastTimer = setTimeout(() => { message.value = '' }, 3400)
}
function hideDialog() {
  if (process.value || tokenBusy.value) return
  modal.value = ''
  error.value = ''
  token.value = ''
}
function openDialog(next: Modal) {
  error.value = ''
  message.value = ''
  mobile.value = ''
  context.value = undefined
  if (next === 'new-page') { layout.value = 'six'; fileName.value = '' }
  if (next === 'projects') { name.value = ''; layout.value = 'six' }
  if (next === 'settings') { token.value = ''; tokenMessage.value = '' }
  if (next === 'script') revisionSource.value = ''
  modal.value = next
}
function showTools(next: Tab) { tab.value = next; mobile.value = 'tools'; context.value = undefined }
function setMode(next: typeof mode.value) {
  mode.value = next
  preview.value = false
  if (next === 'crop') mobile.value = ''
  context.value = undefined
}

async function withProcess(label: string, work: () => Promise<void>) {
  if (process.value) return
  process.value = label
  error.value = ''
  try { await work() } catch (problem) { fail(problem) } finally { process.value = '' }
}
function newProject() {
  const title = name.value.trim()
  if (!title || generating.value) return
  void withProcess('正在创建项目…', async () => {
    await editor.create(title, layout.value === 'blank' ? null : layout.value as Layout)
    name.value = ''
    modal.value = ''
  })
}
function selectProject(id: string) {
  if (generating.value) return
  void withProcess('正在打开项目…', async () => { await editor.open(id); modal.value = '' })
}
function closeProject(id: string) {
  if (generating.value) return
  void withProcess('正在关闭项目…', async () => {
    await editor.close(id)
    scriptDrafts.delete(id)
  })
}
function pageValues(template: LayoutTemplate, target: Page, defaults: ProjectGenerationDefaults) {
  target.manualOrder = true
  target.margin = template.margin
  target.gap = template.gap
  target.panels = template.panels.map(frame => ({ ...newPanel(frame.points, frame.layer, defaults), ...clone(frame) }))
}
function addPage() {
  const doc = editor.project
  const current = editor.page
  if (!doc || !current) return
  if (doc.pages.length >= 300) return fail(new Error('项目最多包含 300 页'))
  const chosen = layout.value
  const template = doc.templates.find(item => item.id === chosen)
  const page = newPage(fileName.value.trim() || '第 ' + (doc.pages.length + 1) + ' 页',
    chosen === 'blank' || template ? null : chosen as Layout, current.width, current.height, doc.generationDefaults)
  if (template) pageValues(template, page, doc.generationDefaults)
  editor.addPage(page)
  modal.value = ''
}
function applyPreset() {
  if (!editor.page || editor.page.panels.length) return
  const defaults = editor.project?.generationDefaults
  editor.changePage(page => {
    page.panels = layoutRows(layouts[addPreset.value].rows, page.margin, page.gap)
      .map((points, i) => newPanel(points, i, defaults))
  })
}
function saveTemplate() {
  const name = templateName.value.trim()
  const page = editor.page
  if (!name || !page?.panels.length) return
  editor.commit(draft => draft.templates.push({ id: newId(), name, margin: page.margin, gap: page.gap,
    panels: page.panels.map(({ points, layer, ink, border }) => ({ points: clone(points), layer, ink, border })) }))
  templateName.value = ''
  announce('版式已保存到项目模板')
}
function addDialogue() {
  if (!editor.page) return
  if (!editor.panel && editor.page.panels[0]) editor.select(editor.page.panels[0].id)
  if (!editor.panel) return announce('请先添加一个分镜')
  const bubble = newBubble(editor.panel, editor.page)
  editor.changePanel(panel => { panel.bubbles.push(bubble) })
  editor.select(editor.panel.id, false, bubble.id)
  showTools('dialogue')
}
function fileHandler(event: Event, handler: (file: File) => void) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) handler(file)
}
function restore(file: File) {
  if (generating.value) return
  void withProcess('正在读取项目备份…', async () => {
    const { doc, assets } = await importProjectZip(file)
    await editor.start(doc, assets)
    modal.value = ''
    announce('项目备份已恢复')
  })
}
function putImage(file: File) {
  const doc = editor.project?.id
  const page = editor.page?.id
  const panel = editor.panel?.id
  if (!panel) return fail(new Error('请先选中分镜'))
  void withProcess('正在读取图片…', async () => {
    const item = await importedCandidate(file)
    if (editor.project?.id !== doc) return
    editor.changePanel(target => useCandidate(target, item), panel, page)
    announce('图片已导入分镜')
  })
}
function exportFile() {
  const project = editor.project
  const page = editor.page
  if (!project || !page) return
  void withProcess('正在准备导出…', async () => {
    let blob: Blob
    let filename: string
    if (exportType.value === 'project') {
      blob = await projectZip(project)
      filename = project.name + '.manga.zip'
    } else if (exportType.value === 'pages') {
      blob = await pagesZip(project, exportRatio.value, page => { process.value = '渲染第 ' + page + ' 页…' })
      filename = project.name + '-PNG.zip'
    } else {
      blob = await pagePng(page, exportRatio.value)
      filename = page.name + '.png'
    }
    process.value = '选择文件保存位置…'
    if (await saveOutput(filename, blob)) { modal.value = ''; announce('文件已导出') }
  })
}
function exportReadyPage() {
  exportType.value = 'page'
  exportRatio.value = 1
  exportFile()
}
async function appendScript() {
  if (!editor.project || !script.value.trim() || importingScript.value) return
  importingScript.value = true
  try {
    const project = editor.project
    const projectId = project.id
    const parsed = parseScript(script.value)
    const pages: Page[] = []
    for (const input of Array.isArray(parsed) ? parsed : [parsed]) {
      pages.push(...scriptDirector.prepare(input, { ...project, pages: [...project.pages, ...pages] }))
    }
    if (!pages.length) throw new Error('没有可追加的页面')
    await editor.commit(draft => draft.pages.push(...pages))
    if (editor.project?.id !== projectId) return
    if (editor.saveFailed) {
      script.value = ''
      throw new Error('页面已读入但未保存，请重试项目保存，不要重复导入。')
    }
    generationQueue.recordImport(projectId, pages.map(page => page.id))
    editor.selectPage(pages[0]!.id)
    if (pages[0]!.panels[0]) editor.select(pages[0]!.panels[0].id)
    tab.value = 'panel'
    modal.value = ''
    script.value = ''
    announce('已追加 ' + pages.length + ' 页分镜')
  } catch (problem) {
    const issue = problem instanceof ZodError ? problem.issues[0] : undefined
    fail(issue ? new Error('脚本字段 ' + issue.path.join('.') + '：' + issue.message) : problem)
  } finally { importingScript.value = false }
}

function applyScriptRevision() {
  if (!editor.project || !editor.page || !script.value.trim() || generating.value) return
  try {
    const result = revisePageScript(parseScript(script.value), editor.project, editor.page)
    if (!result.changed.length) { announce('当前页没有需要更新的画格'); return }
    editor.commit(draft => {
      const index = draft.pages.findIndex(page => page.id === result.page.id)
      draft.pages[index] = result.page
    })
    modal.value = ''
    script.value = ''
    announce('已更新第 ' + result.changed.join('、') + ' 格'
      + (result.redraw.length ? '，补本页候选图时将重做第 ' + result.redraw.join('、') + ' 格' : ''))
  } catch (problem) {
    const issue = problem instanceof ZodError ? problem.issues[0] : undefined
    fail(issue ? new Error('修订字段 ' + issue.path.join('.') + '：' + issue.message) : problem)
  }
}

async function savePanelImage(assetId: string, name: string) {
  if (process.value) return
  process.value = '正在保存图片…'
  try {
    const asset = await projectStorage.asset(assetId)
    if (!asset) throw new Error('找不到这张图片')
    const extension = asset.mime === 'image/jpeg' ? 'jpg' : asset.mime.split('/')[1]
    if (await saveImage(name + '.' + extension, asset.blob)) announce(hasGallery() ? '已保存到相册' : '图片已保存')
  } catch (problem) { fail(problem) } finally { process.value = '' }
}
function saveSelectedImage() {
  context.value = undefined
  const panel = editor.panel
  const item = panel?.candidates.find(candidate => candidate.id === panel.activeId)
  if (item) void savePanelImage(item.assetId, (editor.page?.name ?? '分镜') + '-当前格-' + item.id.slice(0, 8))
}
async function readScriptFiles(event: Event) {
  const input = event.target as HTMLInputElement
  const files = [...(input.files ?? [])].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
  input.value = ''
  if (!files.length) return
  if (files.some(file => file.size > 2 * 1024 * 1024) || files.reduce((sum, file) => sum + file.size, 0) > 12 * 1024 * 1024) {
    return fail(new Error('每个脚本文件最多 2 MB，本次合计最多 12 MB'))
  }
  try {
    if (files.length === 1) script.value = await files[0]!.text()
    else {
      const normalized = await Promise.all(files.map(async file => {
        try { return parseScript(await file.text()) }
        catch { throw new Error(file.name + ' 不是有效的 JSON，未添加任何页面') }
      }))
      script.value = JSON.stringify(normalized.flat(), null, 2)
    }
  } catch (error) { fail(error) }
}

async function refreshAccount(report = true) {
  const revision = ++accountRevision
  if (!native || !tokenSaved.value) {
    account.value = undefined
    accountLoading.value = false
    return
  }
  accountLoading.value = true
  try {
    const updated = await new NovelAIProvider(native).account()
    if (revision === accountRevision) account.value = updated
  } catch (problem) {
    if (revision === accountRevision) {
      account.value = undefined
      if (report) fail(problem)
    }
  } finally {
    if (revision === accountRevision) accountLoading.value = false
  }
}
async function tokenAction(action: 'save' | 'test' | 'clear') {
  if (!native || tokenBusy.value) return
  tokenBusy.value = true
  tokenMessage.value = ''
  error.value = ''
  try {
    if (action === 'save') {
      await native.setToken({ token: token.value.trim() })
      token.value = ''
      tokenMessage.value = 'Token 已加密保存到本机'
    } else if (action === 'clear') {
      await native.clearToken()
      tokenMessage.value = '已清除本机 Token'
    } else {
      await new NovelAIProvider(native).test()
      tokenMessage.value = '账户认证通过'
    }
    tokenSaved.value = (await native.tokenStatus()).saved
    if (action !== 'test') account.value = undefined
    void refreshAccount(false)
  } catch (problem) { fail(problem) } finally { tokenBusy.value = false }
}
function keydown(event: KeyboardEvent) {
  if (document.querySelector('dialog[open]')) return
  if (event.key === 'Escape') { context.value = undefined; mobile.value = ''; setMode('select'); return }
  if (modal.value || !editor.project || /INPUT|TEXTAREA|SELECT/.test((event.target as Element)?.tagName ?? '')) return
  const key = event.key.toLowerCase()
  if (event.ctrlKey || event.metaKey) {
    if (key === 'z') { event.preventDefault(); event.shiftKey ? editor.redo() : editor.undo() }
    if (key === 'y') { event.preventDefault(); editor.redo() }
    if (key === 'd') { event.preventDefault(); editor.duplicateSelection() }
    if (key === 's') { event.preventDefault(); void editor.retry() }
  } else if (key === 'delete') editor.removeSelection()
  else if (key === 'v') setMode('select')
  else if (key === 'r') setMode('draw')
  else if (key === 't') addDialogue()
  else if (['arrowleft', 'arrowright', 'arrowup', 'arrowdown'].includes(key) && editor.selected.length && !editor.bubble) {
    event.preventDefault()
    const step = event.shiftKey ? 0.02 : 0.002
    const x = key === 'arrowleft' ? -step : key === 'arrowright' ? step : 0
    const y = key === 'arrowup' ? -step : key === 'arrowdown' ? step : 0
    editor.changePage(page => {
      for (const panel of page.panels) if (editor.selected.includes(panel.id)) panel.points = moveQuad(panel.points, { x, y })
    })
  }
}
function showContext(point: { x: number; y: number }) {
  context.value = { x: Math.max(8, Math.min(window.innerWidth - 184, point.x)),
    y: Math.max(8, Math.min(window.innerHeight - 248, point.y)) }
}
onMounted(async () => {
  window.addEventListener('keydown', keydown)
  try { await editor.initialize() } catch (problem) { fail(problem) } finally { ready.value = true }
  if (native) try {
    tokenSaved.value = (await native.tokenStatus()).saved
    void refreshAccount(false)
  } catch (problem) { fail(problem) }
})
onUnmounted(() => { window.removeEventListener('keydown', keydown); clearTimeout(toastTimer) })
</script>

<template>
  <div class="app" :class="{ workbench: editor.project && editor.page }">
    <header class="topbar">
      <button class="brand" aria-label="项目管理" title="项目管理" @click="openDialog('projects')">
        <img src="/mark.svg" alt=""><span>NovelAI <b>Manga Studio</b></span>
      </button>
      <div class="top-actions">
        <button class="icon-button" :aria-label="theme === 'dark' ? '切换浅色主题' : '切换深色主题'" @click="theme = theme === 'dark' ? 'light' : 'dark'">
          <PhSun v-if="theme === 'dark'"/><PhMoon v-else/>
        </button>
        <button class="icon-button" aria-label="设置" title="设置" @click="openDialog('settings')"><PhGearSix/></button>
        <button v-if="editor.project" class="primary export-top" @click="openDialog('export')"><PhDownloadSimple/>导出</button>
      </div>
    </header>

    <template v-if="editor.project && editor.page">
      <nav class="project-tabs" aria-label="已打开项目">
        <div ref="projectTabs" class="project-tab-list">
          <div v-for="item in editor.openProjects" :key="item.id" class="project-tab">
            <button type="button" class="project-tab-name" :aria-pressed="item.id === editor.project?.id" :title="item.name"
              :disabled="!!process || generating" @click="selectProject(item.id)"><span class="truncate">{{ item.name }}</span></button>
            <button type="button" class="icon-button" :aria-label="'关闭项目 · ' + item.name" :disabled="!!process || generating"
              @click="closeProject(item.id)"><PhX/></button>
          </div>
        </div>
        <button type="button" :disabled="!!process || generating" @click="openDialog('projects')"><PhPlus/>新建项目</button>
      </nav>
      <nav class="toolbar" aria-label="编辑工具">
        <div class="button-row">
          <button class="icon-button mobile-only" aria-label="打开页面" @click="mobile = 'sidebar'"><PhList/></button>
          <button class="icon-button" title="撤销 Ctrl+Z" aria-label="撤销" :disabled="!editor.history.length" @click="editor.undo()"><PhArrowCounterClockwise/></button>
          <button class="icon-button" title="重做 Ctrl+Shift+Z" aria-label="重做" :disabled="!editor.future.length" @click="editor.redo()"><PhArrowClockwise/></button>
          <span class="top-separator"></span>
          <button class="tool" title="选择 V" :aria-pressed="mode === 'select' && !preview" @click="setMode('select')"><PhCursor/><span>选择</span></button>
          <button class="tool" title="绘制分镜 R" :aria-pressed="mode === 'draw'" @click="setMode(mode === 'draw' ? 'select' : 'draw')"><PhRectangle/><span>绘制</span></button>
          <button class="tool" title="添加气泡 T" @click="addDialogue"><PhTextT/><span>气泡</span></button>
          <button class="tool desktop-only" title="导入分镜脚本" @click="openDialog('script')"><PhFilePlus/><span>脚本</span></button>
        </div>
        <div class="button-row toolbar-right">
          <button class="tool" aria-label="人物点位图" title="人物点位图" @click="openDialog('space')"><PhMapPin/><span>点位</span></button>
          <button v-if="editor.saveFailed" class="warning" @click="editor.retry()">重试保存</button>
          <span v-else class="save-status" role="status"><PhCheckCircle/>{{ editor.status }}</span>
          <button class="tool" aria-label="预览" :aria-pressed="preview" @click="mode = 'select'; preview = !preview"><PhEye/><span>预览</span></button>
        </div>
      </nav>
      <div class="workspace">
        <button v-if="mobile" class="drawer-scrim" aria-label="收起面板" @click="mobile = ''"></button>
        <aside class="sidebar" :class="{ 'mobile-open': mobile === 'sidebar' }" aria-label="页面和图层">
          <div class="drawer-title mobile-only"><strong>项目页面</strong><button class="icon-button" aria-label="关闭页面面板" @click="mobile = ''"><PhX/></button></div>
          <ProjectSidebar @page="openDialog('new-page')" @library="openDialog('library')" @projects="openDialog('projects')" @close="mobile = ''"/>
        </aside>
        <MangaCanvas :page="editor.page" :assets="assets" :mode="mode" :grid="grid" :guides="guides" :preview="preview"
          @mode="setMode" @grid="grid = !grid" @context="showContext"/>
        <aside class="inspector" :class="{ 'mobile-open': mobile === 'tools', 'generation-drawer': tab === 'generation' }" aria-label="编辑属性">
          <div class="drawer-title mobile-only"><strong>{{ tab === 'generation' ? '单格生图' : '分镜属性' }}</strong>
            <button class="icon-button" aria-label="关闭属性面板" @click="mobile = ''"><PhX/></button>
          </div>
          <div class="tabs inspector-tabs">
            <button v-for="item in tabs" :key="item.id" :aria-pressed="tab === item.id" @click="tab = item.id">
              <component :is="item.icon"/>{{ item.title }}
            </button>
          </div>
          <div v-if="!editor.panel" class="inspector-empty">
            <PhCursor :size="28"/><h2>选择一个分镜</h2><p>在画布上选择分镜，或绘制一个新分镜。</p>
            <button @click="openDialog('page')">页面设置</button>
            <button class="mobile-only" @click="openDialog('script')">导入分镜脚本</button>
          </div>
          <PanelInspector v-else-if="tab !== 'generation'" :tab="tab" :crop-mode="mode === 'crop'" @image="putImage"
            @crop="setMode(mode === 'crop' ? 'select' : 'crop')" @dialogue="showTools('dialogue')" @page="openDialog('page')" @library="openDialog('library')" @space="openDialog('space')"/>
          <button v-if="native && tab !== 'generation' && generationQueue.latestImportIds.length"
            :disabled="generationQueue.busy || generating" @click="showTools('generation'); batchImportRequest++"
            class="import-batch-launch">绘制本次导入的 {{ generationQueue.latestImportIds.length }} 页</button>
          <GeneratePanel v-show="tab === 'generation'" :assets="assets" :token-saved="tokenSaved" :batch-import-request="batchImportRequest"
            :account="account" :account-loading="accountLoading" @refresh="refreshAccount" @export="exportReadyPage"
            @settings="openDialog('settings')" @error="fail" @result="announce" @busy="generating = $event" @save-image="savePanelImage"/>
        </aside>
      </div>
      <nav class="mobile-tools" aria-label="手机工具栏">
        <button @click="mobile = 'sidebar'"><PhFolderOpen/>页面</button>
        <button @click="showTools('panel')"><PhSlidersHorizontal/>分镜</button>
        <button @click="showTools('dialogue')"><PhTextT/>台词</button>
        <button @click="showTools('image')"><PhImage/>图片</button>
        <button @click="showTools('generation')"><PhSparkle/>生图</button>
      </nav>
    </template>

    <main v-else class="start-screen">
      <section class="start-content">
        <p v-if="!ready" role="status">正在打开本机项目…</p>
        <template v-else>
          <h1>漫画工作室</h1>
          <p class="start-description">从分镜排版到对白和出稿，在本机完成你的漫画。</p>
          <form class="create-project" @submit.prevent="newProject">
            <label class="field"><span>项目名称</span><input v-model="name" placeholder="放学后的教室" required maxlength="120" autocomplete="off"></label>
            <label class="field"><span>首张页面</span><select v-model="layout">
              <option v-for="(value, key) in layouts" :key="key" :value="key">{{ value.label }}</option><option value="blank">空白页</option>
            </select></label>
            <div class="button-row wrap">
              <button class="primary" type="submit" :disabled="!name.trim() || !!process"><PhPlus/>创建项目</button>
              <button type="button" :disabled="!!process" @click="uploadProject?.click()"><PhFolderOpen/>导入项目 ZIP</button>
            </div>
          </form>
          <div v-if="editor.projects.length" class="entries recent">
            <button v-for="project in editor.projects" :key="project.id" @click="selectProject(project.id)">{{ project.name }}</button>
          </div>
        </template>
      </section>
      <div class="start-art" aria-hidden="true">
        <div class="graphic-paper">
          <div class="graphic-ink"><span></span></div><div class="graphic-shadow"></div>
          <div class="graphic-tones"></div><div class="graphic-ink graphic-horizon"><span></span></div>
          <div class="graphic-wide"><span></span></div>
        </div>
      </div>
    </main>

    <input ref="uploadProject" hidden type="file" accept=".zip,application/zip" aria-label="导入项目 ZIP 文件" @change="fileHandler($event, restore)">
    <input ref="uploadImage" hidden type="file" accept="image/*" aria-label="分镜图片文件" @change="fileHandler($event, putImage)">
    <div v-if="context" class="context-dismiss" @pointerdown.self="context = undefined">
      <div class="context-menu" :style="{ left: context.x + 'px', top: context.y + 'px' }" role="menu">
        <button role="menuitem" @click="setMode('draw')"><PhRectangle/>绘制分镜</button>
        <template v-if="editor.panel">
          <button role="menuitem" @click="addDialogue"><PhTextT/>添加气泡</button>
          <button role="menuitem" @click="context = undefined; uploadImage?.click()"><PhImage/>导入图片</button>
          <button v-if="editor.panel.activeId" role="menuitem" @click="saveSelectedImage"><PhImage/>{{ hasGallery() ? '保存当前格到相册' : '保存当前格图片' }}</button>
          <button role="menuitem" @click="editor.duplicateSelection(); context = undefined"><PhCopy/>复制对象</button>
          <button role="menuitem" @click="editor.removeSelection(); context = undefined"><PhTrashSimple/>删除对象</button>
        </template>
        <button role="menuitem" @click="openDialog('page')"><PhGearSix/>页面设置</button>
      </div>
    </div>
    <StudioDialog v-if="modal" :key="modal" :title="labels[modal]" :roomy="modal === 'library' || modal === 'script' || modal === 'space'" @close="hideDialog">
      <div v-if="error" class="warning dialog-notice" role="alert">{{ error }}</div>
      <div v-else-if="message" class="success dialog-notice" role="status">{{ message }}</div>
      <p v-if="process" class="muted" role="status">{{ process }}</p>
      <div v-if="modal === 'projects'" class="dialog-form">
        <template v-if="editor.project">
          <label class="field"><span>当前项目名称</span><input :value="editor.project.name" maxlength="120"
            @change="editor.commit(p => p.name = valueOf($event).trim() || p.name)"></label>
          <ProjectStyleEditor :disabled="generating"/>
        </template>
        <form class="dialog-form" @submit.prevent="newProject">
          <div class="field-grid">
            <label class="field"><span>新项目名称</span><input v-model="name" placeholder="放学后的教室" maxlength="120" required></label>
            <label class="field"><span>首张页面</span><select v-model="layout">
              <option v-for="(value, key) in layouts" :key="key" :value="key">{{ value.label }}</option><option value="blank">空白页</option>
            </select></label>
          </div>
          <div class="button-row wrap">
            <button class="primary" type="submit" :disabled="!!process || !name.trim() || generating"><PhPlus/>创建项目</button>
            <button type="button" :disabled="!!process || generating" @click="uploadProject?.click()"><PhFolderOpen/>导入项目 ZIP</button>
          </div>
        </form>
        <div v-if="editor.projects.length" class="entries">
          <strong class="body-4">本机项目</strong>
          <button v-for="item in editor.projects" :key="item.id" :aria-pressed="item.id === editor.project?.id"
            :disabled="!!process || generating" @click="selectProject(item.id)">
            <span class="truncate">{{ item.name }}</span>
            <small v-if="editor.openProjects.some(open => open.id === item.id)" class="muted">已打开</small>
          </button>
        </div>
        <div v-if="editor.project" class="button-row wrap">
          <button @click="openDialog('script')"><PhFilePlus/>导入分镜脚本</button>
          <button @click="openDialog('library')"><PhBooks/>人物与场景</button>
        </div>
      </div>
      <form v-else-if="modal === 'new-page'" class="dialog-form" @submit.prevent="addPage">
        <label class="field"><span>页面名称</span><input v-model="fileName" maxlength="120" placeholder="按顺序命名"></label>
        <label class="field"><span>页面版式</span><select v-model="layout">
          <option v-for="(value, key) in layouts" :key="key" :value="key">{{ value.label }}</option><option value="blank">空白页</option>
          <option v-for="item in editor.project?.templates" :key="item.id" :value="item.id">{{ item.name }}</option>
        </select></label>
        <button type="submit" class="primary"><PhPlus/>添加页面</button>
      </form>
      <div v-else-if="modal === 'page' && editor.page" class="dialog-form">
        <div class="field-grid">
          <label class="field"><span>页面名称</span><input :value="editor.page.name" maxlength="120"
            @change="editor.changePage(p => p.name = valueOf($event).trim() || p.name)"></label>
          <label class="field"><span>章节</span><input :value="editor.page.chapter" maxlength="120"
            @change="editor.changePage(p => p.chapter = valueOf($event))"></label>
          <FormNumber label="宽 px" :value="editor.page.width" :minimum="256" :maximum="8192" integer @change="editor.changePage(p => p.width = $event ?? 1600)"/>
          <FormNumber label="高 px" :value="editor.page.height" :minimum="256" :maximum="8192" integer @change="editor.changePage(p => p.height = $event ?? 2264)"/>
          <FormNumber label="安全边距 %" :value="editor.page.margin * 100" :minimum="0" :maximum="20" @change="editor.changePage(p => p.margin = ($event ?? 4.5) / 100)"/>
          <FormNumber label="出血线 %" :value="editor.page.bleed * 100" :minimum="0" :maximum="12" @change="editor.changePage(p => p.bleed = ($event ?? 1.8) / 100)"/>
          <FormNumber label="套版格间距 %" :value="editor.page.gap * 100" :minimum="0" :maximum="12" @change="editor.changePage(p => p.gap = ($event ?? 2.2) / 100)"/>
        </div>
        <label class="field"><span>下一页接续</span><textarea :value="editor.page.continuation" rows="3" maxlength="12000"
          @change="editor.changePage(p => p.continuation = valueOf($event))"/></label>
        <label class="field"><span>新增台词样式</span><select :value="editor.page.dialogueMode"
          @change="editor.changePage(p => p.dialogueMode = valueOf($event) as Page['dialogueMode'])">
          <option value="vertical-text">无气泡竖排字</option><option value="bubbles">气泡</option>
        </select></label>
        <label class="check"><input v-model="guides" type="checkbox">显示出血线与安全边距</label>
        <form v-if="editor.page.panels.length" class="dialog-form" @submit.prevent="saveTemplate">
          <label class="field"><span>模板名称</span><input v-model="templateName" maxlength="120" placeholder="例如 三行六格"></label>
          <button type="submit" :disabled="!templateName.trim()">保存当前版式为模板</button>
        </form>
        <div v-else class="dialog-form">
          <label class="field"><span>套用版式</span><select v-model="addPreset">
            <option v-for="(value, key) in layouts" :key="key" :value="key">{{ value.label }}</option>
          </select></label>
          <button @click="applyPreset">套用到空白页</button>
        </div>
      </div>
      <StudioLibrary v-else-if="modal === 'library'" @error="fail"/>
      <div v-else-if="modal === 'script'" class="dialog-form">
        <p class="muted">新脚本可追加页面，多选文件按文件名自然排序。AI 改好的整页脚本或定点修订可应用到当前页。</p>
        <details class="inspector-section">
          <summary>给分镜 AI 的格式提示词</summary>
          <label class="field"><span>复制给 DeepSeek 或其他分镜 AI</span>
            <textarea :value="storyboardGuide" class="script-input" readonly rows="8" @focus="($event.target as HTMLTextAreaElement).select()"/>
          </label>
        </details>
        <div class="button-row wrap">
          <label class="button file-button">选择 JSON 文件<input type="file" accept=".json,application/json" multiple @change="readScriptFiles"></label>
          <button @click="script = scriptExample">填入示例脚本</button>
          <button v-if="editor.page?.panels.length" @click="revisionSource = scriptForRevision(editor.page)">提取当前页给 AI</button>
        </div>
        <label v-if="revisionSource" class="field"><span>当前页 JSON（复制给 AI，保留 panelId）</span>
          <textarea :value="revisionSource" class="script-input" readonly rows="6" @focus="($event.target as HTMLTextAreaElement).select()"/></label>
        <label class="field"><span>分镜脚本 JSON</span><textarea v-model="script" class="script-input" spellcheck="false" rows="13"/></label>
        <div class="button-row wrap">
          <button class="primary" :disabled="!script.trim() || importingScript" @click="appendScript">导入并追加分镜</button>
          <button :disabled="!script.trim() || !editor.page?.panels.length || generating" @click="applyScriptRevision">应用修订到当前页</button>
        </div>
      </div>
      <div v-else-if="modal === 'settings'" class="dialog-form">
        <p v-if="!native" class="muted">请在安装的 Windows 或 Android 应用中保存 Token。浏览器可离线编辑并使用 Mock。</p>
        <template v-else>
          <span class="body-4">{{ tokenSaved ? '已保存本机 Token' : '尚未保存 Token' }}</span>
          <form class="dialog-form" @submit.prevent="tokenAction('save')">
            <label class="field"><span>Persistent API Token</span><input v-model="token" type="password" autocomplete="off" minlength="12" maxlength="4096"
              placeholder="在 NovelAI 账户设置中取得"></label>
            <div class="button-row wrap">
              <button class="primary" type="submit" :disabled="!token.trim() || tokenBusy">保存 Token</button>
              <button type="button" :disabled="!tokenSaved || tokenBusy" @click="tokenAction('test')">测试连接</button>
              <button type="button" :disabled="!tokenSaved || tokenBusy" @click="tokenAction('clear')">清除 Token</button>
            </div>
          </form>
          <p v-if="tokenBusy" class="muted" role="status">正在处理…</p>
          <p v-else-if="tokenMessage" class="success" role="status">{{ tokenMessage }}</p>
        </template>
      </div>
      <SpatialEditor v-else-if="modal === 'space'"/>
      <form v-else-if="modal === 'export'" class="dialog-form" @submit.prevent="exportFile">
        <label class="field"><span>导出内容</span><select v-model="exportType">
          <option value="page">当前页 PNG</option><option value="pages">所有页面 PNG（ZIP）</option><option value="project">完整项目备份（ZIP）</option>
        </select></label>
        <label v-if="exportType !== 'project'" class="field"><span>分辨率倍率</span><select v-model.number="exportRatio">
          <option :value=".5">50%</option><option :value="1">100%</option><option :value="1.5">150%</option><option :value="2">200%</option>
        </select></label>
        <p v-else class="muted">备份包含全部页面、台词、提示词和引用图片，可在另一台设备导入。</p>
        <button type="submit" class="primary" :disabled="!!process"><PhDownloadSimple/>{{ process || '导出文件' }}</button>
      </form>
    </StudioDialog>
    <div v-if="!modal && (message || error || process)" class="toast" :class="{ warning: error }" :role="error ? 'alert' : 'status'">
      <span>{{ error || message || process }}</span><button v-if="!process" class="icon-button" aria-label="关闭提示" @click="error = ''; message = ''"><PhX/></button>
    </div>
  </div>
</template>
