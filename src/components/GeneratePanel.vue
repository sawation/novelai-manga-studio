<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { PhCheck, PhDownloadSimple, PhGear, PhSparkle } from '@phosphor-icons/vue'
import { useGenerationQueue } from '../stores/GenerationQueue'
import BatchGenerationPanel from './BatchGenerationPanel.vue'
import { useMangaEditor } from '../stores/MangaEditor'
import { defaultGeneration, imageModes, models, negativePresets, qualityPresets, recommendedGeneration, samplers, type Candidate, type GenerationSettings } from '../core/model'
import { modelLabels, samplerLabels, NovelAIProvider, compatibleSettings } from '../core/NovelAIProvider'
import { hasGallery, nativeBridge } from '../core/NativeBridge'
import { buildPrompt } from '../core/PromptBuilder'
import { generatedCandidate } from '../core/candidates'
import { estimateJobs, pageGenerationJobs, panelGenerationSettings, validateGenerationJobs, type PanelJob } from '../core/PageGeneration'
import { maximumReferences, panelPreciseReferences, preciseReferenceLabels, supportsPreciseReferences } from '../core/PreciseReferences'
import { hasOpusUsage, opusEligible, type NovelAIAccount } from '../core/NovelAICost'
import { generateMockPreview, type GenerationResult } from '../core/GenerationProvider'
import type { PreviewAssets } from '../core/previews'
import FormNumber from './FormNumber.vue'
import ProjectStyleEditor from './ProjectStyleEditor.vue'
import ProjectGenerationEditor from './ProjectGenerationEditor.vue'
import InpaintWorkspace from './InpaintWorkspace.vue'

const props = defineProps<{ assets: PreviewAssets; tokenSaved: boolean; account?: NovelAIAccount; accountLoading: boolean; batchImportRequest: number }>()
const emit = defineEmits<{ settings: []; result: [text: string]; error: [error: unknown]; busy: [value: boolean];
  refresh: [report: boolean]; export: []; saveImage: [assetId: string, name: string] }>()
const editor = useMangaEditor()
const queue = useGenerationQueue()
const native = nativeBridge()
const loading = ref(false)
const approval = shallowRef<{ job: PanelJob; selectNew: boolean; opusOnly: boolean }>()
const opusOnly = ref(true)
watch(() => editor.project?.id, () => { opusOnly.value = true; approval.value = undefined })
watch(() => [editor.page?.id, editor.panel?.id, opusOnly.value, queue.busy], () => { approval.value = undefined })
const progress = ref('')
const inspected = ref('')
const imageMenu = ref('')
const inpaintOpen = ref(false)
let press: { id: number; x: number; y: number; timer: ReturnType<typeof setTimeout> } | undefined
let suppressSelection = false
const saveLabel = hasGallery() ? '保存到相册' : '保存图片'
function stopPress() {
  if (press) clearTimeout(press.timer)
  press = undefined
}
function pressImage(event: PointerEvent, id: string) {
  stopPress()
  suppressSelection = false
  if (event.pointerType !== 'touch' || !event.isPrimary) return
  const timer = setTimeout(() => {
    suppressSelection = true
    imageMenu.value = id
  }, 480)
  press = { id: event.pointerId, x: event.clientX, y: event.clientY, timer }
}
function checkPress(event: PointerEvent) {
  if (press?.id === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) stopPress()
}
function selectImage(id: string) {
  if (suppressSelection) { suppressSelection = false; return }
  imageMenu.value = ''
  const item = editor.panel?.candidates.find(candidate => candidate.id === id)
  if (item?.edit) inspected.value = id
  else editor.changePanel(panel => { panel.activeId = id })
}
function applyEdited(id: string) {
  editor.changePanel(panel => {
    if (panel.candidates.some(item => item.id === id && item.edit)) panel.activeId = id
  })
}
function saveCandidate(assetId: string, id: string, index: number) {
  imageMenu.value = ''
  const number = (editor.page?.panels.findIndex(panel => panel.id === editor.panel?.id) ?? -1) + 1
  emit('saveImage', assetId, (editor.page?.name ?? '分镜') + '-格' + number + '-候选' + (index + 1) + '-' + id.slice(0, 8))
}
watch(() => editor.panel?.id, () => { stopPress(); imageMenu.value = ''; suppressSelection = false })
onBeforeUnmount(stopPress)
const setup = computed(() => compatibleSettings(editor.panel?.generation ?? defaultGeneration()))
const effective = computed(() => editor.panel && editor.page ? panelGenerationSettings(editor.page, editor.panel) : setup.value)
const medium = computed(() => setup.value.model === models[2])
const qualityLabels = { none: '关', standard: '标准', light: '轻量' }
const negativeLabels = { none: '无', 'v5-light': 'V5 轻量', heavy: '重度', light: '旧版轻量', human: '人物', furry: '兽人' }
const imageModeLabels = { text: '文生图', img2img: '图生图', infill: '局部重绘' }
const prompt = computed(() => editor.project && editor.panel ? buildPrompt(editor.project, editor.panel) : undefined)
const references = computed(() => editor.project && editor.panel ? panelPreciseReferences(editor.project, editor.panel) : [])
const canUseReferences = computed(() => supportsPreciseReferences(effective.value))
const pageJobs = computed(() => editor.project && editor.page ? pageGenerationJobs(editor.project, editor.page) : [])
const panelJobs = computed(() => editor.project && editor.page && editor.panel
  ? pageGenerationJobs(editor.project, editor.page, editor.panel.id) : [])
const mockJobs = computed(() => editor.project && editor.page
  ? pageGenerationJobs(editor.project, editor.page, undefined, 'mock') : [])
const readyPage = computed(() => Boolean(editor.page?.panels.length && editor.page.panels.every(panel => panel.activeId)))
const unbound = computed(() => editor.panel?.cast.filter(role =>
  role.kind !== 'object' && role.useAppearance !== false && role.role && !role.characterId).map(role => role.role).join('、'))
const canRun = (job?: PanelJob) => Boolean(native && props.tokenSaved && !loading.value && !queue.busy && job)
const estimate = (jobs: PanelJob[]) => estimateJobs(jobs, props.account)
const cost = (jobs: PanelJob[]) => {
  const { minimum, maximum } = estimate(jobs)
  return (minimum === maximum ? String(maximum) : minimum + '–' + maximum) + ' Anlas'
}
const candidate = computed(() => editor.panel?.candidates.find(item => item.id === inspected.value))
const sourceCandidate = computed(() => editor.panel?.candidates.find(item => item.id === editor.panel?.activeId))
const inpaintSource = shallowRef<Candidate>()
const source = computed(() => sourceCandidate.value ? props.assets[sourceCandidate.value.assetId] : undefined)
const inpaintPreview = computed(() => inpaintSource.value ? props.assets[inpaintSource.value.assetId] : undefined)
function openInpaint() {
  if (!source.value || !sourceCandidate.value || loading.value || queue.busy) return
  approval.value = undefined
  inpaintSource.value = sourceCandidate.value
  inpaintOpen.value = true
}
const panelAction = computed(() => {
  if (setup.value.imageMode === 'img2img') return '图生图当前格'
  return editor.panel?.candidates.length ? '重新生成当前格' : '生成当前格'
})
const rawSettings = computed(() => candidate.value?.settings ? JSON.stringify({
  positive: candidate.value.prompt, negative: candidate.value.negative, characters: candidate.value.characters,
  ...candidate.value.settings, edit: candidate.value.edit, preciseReferences: candidate.value.preciseReferences,
}, null, 2) : '')
watch(() => [editor.project?.id, editor.page?.id, editor.panel?.id, opusOnly.value, pageJobs.value, panelJobs.value], () => { approval.value = undefined })
const read = (event: Event) => (event.target as HTMLInputElement).value
function patch<K extends keyof GenerationSettings>(key: K, value: GenerationSettings[K]) {
  approval.value = undefined
  editor.changePanel(panel => { panel.generation[key] = value })
}
function applyToPage() {
  approval.value = undefined
  const settings = setup.value
  editor.changePage(page => {
    for (const panel of page.panels) {
      const { seed, useCoordinates, imageMode, imageStrength, mask, usePreciseReferences } = panel.generation
      panel.generation = { ...settings, seed, useCoordinates, imageMode, imageStrength, mask, usePreciseReferences }
    }
  })
  emit('result', '已应用本页生图设置')
}
function applyRecommended(entirePage: boolean) {
  approval.value = undefined
  const apply = (settings: GenerationSettings) => {
    const { guidance, qualityPreset } = recommendedGeneration
    Object.assign(settings, settings.model === models[2] ? { guidance, qualityPreset } : recommendedGeneration)
  }
  if (entirePage) editor.changePage(page => { for (const panel of page.panels) apply(panel.generation) })
  else editor.changePanel(panel => apply(panel.generation))
  emit('result', (entirePage ? '本页' : '当前格') + '已应用推荐设置')
}
function start(next?: PanelJob, selectNew = false) {
  if (!next || !canRun(next)) return
  const job = { ...next, count: 1 }
  try { validateGenerationJobs([job]) } catch (error) { emit('error', error); return }
  if (opusOnly.value && job.request.preciseReferences?.length) {
    emit('error', new Error('第 ' + job.order + ' 格使用精准参考，会消耗 Anlas。可关闭该格精准参考，或取消「仅按 Opus 条件发送」后确认费用。'))
    return
  }
  if (opusOnly.value && !opusEligible(job.request.settings)) {
    emit('error', new Error('第 ' + job.order + ' 格不符合 Opus 单张条件。请用文生图、最多 28 步、总像素不超过 1024 × 1024，或取消「仅按 Opus 条件发送」。'))
    return
  }
  approval.value = { job, selectNew, opusOnly: opusOnly.value }
}

function confirmGeneration() {
  const pending = approval.value
  approval.value = undefined
  if (!native || !pending || !canRun(pending.job)) return
  const novel = new NovelAIProvider(native)
  return run([pending.job], async job => {
    if (pending.opusOnly && !hasOpusUsage(await novel.account())) {
      throw new Error('没有可确认的 Opus 生图额度')
    }
    return novel.generate(job.request)
  }, pending.selectNew, true)
}

function generateMockPage() {
  approval.value = undefined
  const previews = mockJobs.value.flatMap(job => Array.from({ length: job.count }, (_, index) => {
    const settings = job.request.settings
    const seed = settings.seed === null ? null : (settings.seed + index) >>> 0
    return { ...job, request: { ...job.request, settings: { ...settings, seed } } }
  }))
  return run(previews, job => generateMockPreview(job.request, '第 ' + job.order + ' 格'))
}

async function run(jobs: PanelJob[], create: (job: PanelJob) => Promise<GenerationResult>, selectNew = false, online = false) {
  const page = editor.page
  const doc = editor.project
  if (!page || !doc || loading.value || queue.busy || !jobs.length) return
  loading.value = true
  emit('busy', true)
  let savedCount = 0
  let current: PanelJob | undefined
  const panelExists = (id: string) => editor.project?.id === doc.id
    && editor.project.pages.find(item => item.id === page.id)?.panels.some(item => item.id === id)
  try {
    for (const job of jobs) {
      current = job
      if (!panelExists(job.panelId)) throw new Error('目标分镜已被移除')
      progress.value = '第 ' + job.order + ' 格 · 已保存 ' + savedCount + ' 张'
      const result = await create(job)
      if (!panelExists(job.panelId)) throw new Error('目标分镜已被移除')
      const saved = await generatedCandidate(job.request, result)
      if (!panelExists(job.panelId)) throw new Error('目标分镜已被移除')
      editor.changePanel(draft => {
        const firstOfRevision = job.scriptRevision !== undefined && draft.scriptRevision === job.scriptRevision
          && !draft.candidates.some(item => item.source === saved.source && item.scriptRevision === job.scriptRevision)
        const active = draft.candidates.find(item => item.id === draft.activeId)
        saved.scriptRevision = job.scriptRevision
        draft.candidates.push(saved)
        if (!active || selectNew || (online && active.source === 'mock')
          || (firstOfRevision && (online || active.source === 'mock'))) draft.activeId = saved.id
      }, job.panelId, page.id)
      inspected.value = saved.id
      savedCount++
    }
    emit('result', '已保存 ' + savedCount + ' 张' + (online ? '候选图' : '离线预览'))
  } catch (error) {
    emit('error', new Error('第 ' + current?.order + ' 格：' + (error instanceof Error ? error.message : String(error))
      + '。本轮已保存 ' + savedCount + ' 张。'))
  } finally {
    loading.value = false
    emit('busy', false)
    if (online) emit('refresh', false)
  }
}
</script>

<template>
  <div v-if="editor.page" class="inspector-body generation">
    <div class="section-title"><strong>整页生图</strong><button class="icon-button" title="Token 设置" aria-label="Token 设置" @click="emit('settings')"><PhGear/></button></div>
    <div v-if="native" class="generation-account">
      <div><span>Anlas</span><strong>{{ account?.anlas ?? '—' }}</strong></div>
      <div><span>Opus 生图额度</span><strong>{{ account?.usagePercent === undefined ? '—' : account.usagePercent + '%' }}</strong></div>
      <button :disabled="!tokenSaved || accountLoading || loading" @click="emit('refresh', true)">{{ accountLoading ? '刷新中…' : '刷新账户' }}</button>
    </div>
    <label v-if="native" class="check"><input v-model="opusOnly" type="checkbox" :disabled="loading || queue.busy">仅按 Opus 条件发送</label>
    <p v-if="native" class="muted">单张入口每次确认提交一张；批量绘制只在开始时确认。</p>
    <p v-if="pageJobs.length" class="muted">{{ pageJobs.length }} 格待补图 · {{ estimate(pageJobs).count }} 张<span v-if="native"> · 预计 {{ cost(pageJobs) }}</span></p>
    <p v-else-if="native && readyPage" class="muted">本页候选图已齐，选格可继续生成新图。</p>
    <div class="button-row wrap">
      <button v-if="native" class="primary" :disabled="!canRun(pageJobs[0])" @click="start(pageJobs[0])"><PhSparkle/>补本页下一张</button>
      <button :disabled="loading || queue.busy || !mockJobs.length" @click="generateMockPage">生成整页离线预览</button>
      <button :disabled="!readyPage || loading" @click="emit('export')">导出整页 PNG</button>
      <button :disabled="!editor.page.panels.length || loading" @click="applyRecommended(true)">本页采用推荐设置</button>
    </div>
    <BatchGenerationPanel v-if="native" :bridge="native" :token-saved="tokenSaved" :account="account"
      :opus-only="opusOnly" :unavailable="loading || inpaintOpen" :import-request="batchImportRequest"
      @save-image="(id, name) => emit('saveImage', id, name)" @refresh="emit('refresh', false)"/>
    <ProjectGenerationEditor :disabled="loading" @result="emit('result', $event)"/>
    <ProjectStyleEditor :disabled="loading"/>
    <div v-if="loading" class="confirmation" role="status">
      <p>{{ progress || '准备生图…' }}</p>
    </div>
    <div v-if="approval" class="confirmation">
      <p>生成第 {{ approval.job.order }} 格的 1 张图。预计 {{ cost([approval.job]) }}。</p>
      <p v-if="estimate([approval.job]).referenceFee">精准参考附加费 {{ estimate([approval.job]).referenceFee }} Anlas，已计入上述预估。</p>
      <p v-if="account?.anlas !== undefined && estimate([approval.job]).maximum > account.anlas" class="warning">估算上限超过当前余额。</p>
      <div class="button-row"><button class="primary" @click="confirmGeneration">确认生成</button><button @click="approval = undefined">取消</button></div>
    </div>
    <template v-if="editor.panel">
    <label class="check"><input type="checkbox" :checked="editor.panel.generationLocked ?? false"
      @change="editor.changePanel(p => { p.generationLocked = ($event.target as HTMLInputElement).checked || undefined })">锁定此格（批量默认跳过）</label>
    <div class="section-title"><strong>当前格设置</strong><button :disabled="loading" @click="applyToPage">应用到本页</button></div>
    <div class="button-row"><button :disabled="loading" @click="applyRecommended(false)">当前格采用推荐设置</button></div>
    <div class="button-row wrap">
      <button v-if="native && setup.imageMode !== 'infill'" :disabled="!canRun(panelJobs[0])" @click="start(panelJobs[0], true)">
        <PhSparkle/>{{ panelAction }} · 1 张
      </button>
      <button :disabled="!source || loading || queue.busy" @click="openInpaint">局部重绘与人物变换</button>
    </div>
    <label class="field"><span>模型</span><select :value="setup.model" :disabled="loading"
      @change="patch('model', read($event) as GenerationSettings['model'])">
      <option v-for="model in models" :key="model" :value="model">{{ modelLabels[model] }}</option>
    </select></label>
    <label class="field"><span>生成方式</span><select :value="setup.imageMode" :disabled="loading"
      @change="patch('imageMode', read($event) as GenerationSettings['imageMode'])">
      <option v-for="item in imageModes" :key="item" :value="item">{{ imageModeLabels[item] }}</option>
    </select></label>
    <template v-if="references.length">
      <label class="check"><input type="checkbox" :checked="setup.usePreciseReferences" :disabled="loading"
        @change="patch('usePreciseReferences', ($event.target as HTMLInputElement).checked)">使用本格角色的精准参考</label>
      <p v-if="setup.usePreciseReferences && !canUseReferences" class="warning">精准参考适用于 V5 Full 和 V5 Curated 的文生图与图生图。</p>
      <template v-else-if="setup.usePreciseReferences">
        <p v-if="references.length > maximumReferences" class="warning">本格共 {{ references.length }} 张参考图，最多可发送 {{ maximumReferences }} 张。</p>
        <ul class="muted">
          <li v-for="(reference, index) in references" :key="index">{{ reference.name }} · {{ preciseReferenceLabels[reference.kind] }} · 强度 {{ reference.strength }}</li>
        </ul>
      </template>
    </template>
    <p v-if="setup.imageMode !== 'text' && !source" class="warning">请先在当前格选中一张底图。</p>
    <p v-if="setup.imageMode === 'infill'" class="muted">在「局部重绘与人物变换」中单独确认每次重绘。</p>
    <FormNumber v-if="setup.imageMode === 'img2img'" label="图生图强度" :value="setup.imageStrength" :minimum="0"
      :maximum="1" :step=".05" @change="patch('imageStrength', $event ?? 0.65)"/>
    <p v-if="!native" class="muted">请在桌面或 Android 应用中使用 NovelAI 生图。</p>
    <p v-else-if="!tokenSaved" class="warning">请先在 Token 设置中保存 Persistent API Token。</p>
    <p v-if="unbound" class="warning">角色待绑定：{{ unbound }}</p>
    <label class="check"><input type="checkbox" :checked="editor.panel.override"
      @change="editor.changePanel(p => p.override = ($event.target as HTMLInputElement).checked)">直接使用单格正文</label>
    <label class="field"><span>{{ editor.panel.override ? '正向提示词' : '附加正向提示词' }}</span>
      <textarea :value="editor.panel.prompt" rows="3" maxlength="12000" placeholder="classroom, afternoon sunlight"
        @change="editor.changePanel(p => p.prompt = read($event))"/>
    </label>
    <label class="field"><span>负面提示词</span><textarea :value="editor.panel.negative" :disabled="medium" rows="2" maxlength="12000"
      @change="editor.changePanel(p => p.negative = read($event))"/></label>
    <details class="inspector-section"><summary>查看最终提示词</summary>
      <p class="prompt-review">{{ prompt?.positive || '正文为空' }}</p>
      <p v-if="prompt?.negative" class="prompt-review">负面：{{ prompt.negative }}</p>
      <div v-for="(item, index) in prompt?.characters" :key="index" class="prompt-review"><strong>角色 {{ index + 1 }}</strong><p>{{ item.positive }}</p><p v-if="item.negative">负面：{{ item.negative }}</p></div>
    </details>
    <p v-for="warning in prompt?.warnings" :key="warning" class="warning">{{ warning }}</p>
    <label class="check"><input type="checkbox" :checked="setup.fitFrame" @change="patch('fitFrame', ($event.target as HTMLInputElement).checked)">按画格比例出图</label>
    <p v-if="setup.fitFrame" class="muted">当前格实际尺寸 {{ effective.width }} × {{ effective.height }} px</p>
    <div class="field-grid">
      <FormNumber label="宽 px" :value="setup.width" :minimum="64" :maximum="2048" :step="64" integer @change="patch('width', $event ?? 832)"/>
      <FormNumber label="高 px" :value="setup.height" :minimum="64" :maximum="2048" :step="64" integer @change="patch('height', $event ?? 1216)"/>
      <FormNumber label="步数" :value="setup.steps" :minimum="1" :maximum="50" :step="1" :disabled="medium" integer @change="patch('steps', $event ?? recommendedGeneration.steps)"/>
      <FormNumber label="Guidance" :value="setup.guidance" :minimum="0" :maximum="10" :step=".1" @change="patch('guidance', $event ?? recommendedGeneration.guidance)"/>
      <FormNumber label="每格候选张数" :value="setup.samples" :minimum="1" :maximum="4" :step="1" :disabled="loading" integer @change="patch('samples', $event ?? 2)"/>
    </div>
    <details class="inspector-section"><summary>高级参数</summary>
      <label class="field"><span>质量标签</span><select :value="setup.qualityPreset" @change="patch('qualityPreset', read($event) as GenerationSettings['qualityPreset'])">
        <option v-for="item in qualityPresets" :key="item" :value="item">{{ qualityLabels[item] }}</option>
      </select></label>
      <label class="field"><span>负面预设</span><select :value="setup.negativePreset" :disabled="medium" @change="patch('negativePreset', read($event) as GenerationSettings['negativePreset'])">
        <option v-for="item in negativePresets" :key="item" :value="item">{{ negativeLabels[item] }}</option>
      </select></label>
      <FormNumber label="种子" :value="setup.seed" :minimum="0" :maximum="4294967295" placeholder="随机" :step="1" integer @change="patch('seed', $event)"/>
      <label class="field"><span>采样器</span><select :value="setup.sampler" :disabled="medium" @change="patch('sampler', read($event) as GenerationSettings['sampler'])">
        <option v-for="item in samplers" :key="item" :value="item">{{ samplerLabels[item] }}</option>
      </select></label>
      <FormNumber label="CFG Rescale" :value="setup.cfgRescale" :minimum="0" :maximum="1" :step=".05" :disabled="medium" @change="patch('cfgRescale', $event ?? 0)"/>
      <label class="check"><input type="checkbox" :checked="setup.useCoordinates"
        @change="patch('useCoordinates', ($event.target as HTMLInputElement).checked)">使用人物坐标</label>
      <label class="check"><input type="checkbox" :checked="setup.transparency"
        @change="patch('transparency', ($event.target as HTMLInputElement).checked)">透明背景</label>
    </details>
    <div class="section-title"><strong>候选版本</strong><span>{{ editor.panel.candidates.length }} 张</span></div>
    <div v-if="editor.panel.candidates.length" class="candidate-list">
      <div v-for="(item, index) in editor.panel.candidates" :key="item.id" class="candidate-card">
        <button class="candidate-thumb" :aria-pressed="editor.panel.activeId === item.id" :aria-label="'使用候选 ' + (index + 1)"
          @pointerdown="pressImage($event, item.id)" @pointermove="checkPress" @pointerup="stopPress"
          @pointercancel="stopPress" @pointerleave="stopPress" @contextmenu.prevent="imageMenu = item.id; suppressSelection = true"
          @click="selectImage(item.id)">
          <img v-if="assets[item.assetId]" :src="assets[item.assetId]?.src" alt="" draggable="false">
          <PhCheck v-if="editor.panel.activeId === item.id"/>
        </button>
        <button class="candidate-meta" @click="inspected = item.id">{{ item.source === 'import' ? '本地导入' : item.source === 'mock' ? '离线预览' : item.source === 'local' ? '本地编辑' : item.edit ? 'NovelAI 重绘' : 'NovelAI' }}
          <span v-if="item.settings">Seed {{ item.settings.seed }}</span></button>
        <button v-if="imageMenu === item.id || !hasGallery()" class="candidate-meta"
          :aria-label="saveLabel + ' · 候选 ' + (index + 1)" @click="saveCandidate(item.assetId, item.id, index)">
          <PhDownloadSimple/>{{ saveLabel }}
        </button>
      </div>
    </div>
    <p v-if="hasGallery() && editor.panel.candidates.length" class="muted">长按候选图可保存到相册。</p>
    <p v-else class="muted">生成或导入的图片会保存在此处。</p>
    <div v-if="candidate?.edit" class="inpaint-review">
      <button :disabled="editor.panel.activeId === candidate.id" @click="applyEdited(candidate.id)">应用此候选</button>
      <details class="inspector-section">
        <summary>对比原图和候选，查看蒙版</summary>
        <div class="field-grid">
          <img v-if="candidate.sourceAssetId && assets[candidate.sourceAssetId]" class="inpaint-compare" :src="assets[candidate.sourceAssetId]?.src" alt="对比原图">
          <img v-if="assets[candidate.assetId]" class="inpaint-compare" :src="assets[candidate.assetId]?.src" alt="编辑候选结果">
        </div>
        <img v-if="assets[candidate.edit.maskAssetId]" class="inpaint-api-mask" :src="assets[candidate.edit.maskAssetId]?.src" alt="已保存的编辑蒙版">
        <img v-if="candidate.edit.blendMaskAssetId && assets[candidate.edit.blendMaskAssetId]" class="inpaint-api-mask"
          :src="assets[candidate.edit.blendMaskAssetId]?.src" alt="已保存的合成羽化蒙版">
      </details>
    </div>
    <pre v-if="candidate && rawSettings" class="metadata">{{ rawSettings }}</pre>
    <InpaintWorkspace v-if="inpaintOpen && inpaintSource && inpaintPreview" :source="inpaintSource" :preview="inpaintPreview"
      :base="setup" :token-saved="tokenSaved" :account="account" @close="inpaintOpen = false"
      @busy="emit('busy', $event)" @refresh="emit('refresh', false)"/>
    </template>
    <p v-else class="muted">选中分镜可调整生图设置或挑选候选。</p>
  </div>
</template>
