<script setup lang="ts">
import { computed, onUnmounted, ref, shallowRef } from 'vue'
import { useMangaEditor } from '../stores/MangaEditor'
import { clone, newId, type Candidate, type GenerationSettings } from '../core/model'
import type { PreviewAsset } from '../core/previews'
import { makeAsset, projectStorage } from '../core/ProjectStorage'
import { nativeBridge, saveImage, saveOutput } from '../core/NativeBridge'
import { modelLabels, novelPayload, NovelAIProvider, validateNovelRequest } from '../core/NovelAIProvider'
import { randomSeed, type GenerationRequest } from '../core/GenerationProvider'
import { generatedCandidate } from '../core/candidates'
import { prepareInpaintSource, type PreparedSource } from '../core/ImageGenerationSource'
import { buildPrompt } from '../core/PromptBuilder'
import { contextGeometry, contextRanges, drawSelection, inpaintRequest, inpaintSize, pngBlob, selectionBounds, surface, usingImage,
  type ContextRange, type InpaintGeometry } from '../core/Inpaint'
import { matchLevels, type ColorOptions } from '../core/InpaintColor'
import type { InpaintTrace } from '../core/ImageGenerationSource'
import { blendPresets, type BlendMode } from '../core/InpaintMasks'
import { edgeMessages, inpaintDiagnosticZip, reviewInpaintEdges, type EdgeReport } from '../core/InpaintDiagnostics'
import { estimateNovelAI, type NovelAIAccount } from '../core/NovelAICost'
import StudioDialog from './StudioDialog.vue'
import InpaintMaskEditor from './InpaintMaskEditor.vue'
import FormNumber from './FormNumber.vue'

const props = defineProps<{
  source: Candidate; preview: PreviewAsset; base: GenerationSettings; tokenSaved: boolean; account?: NovelAIAccount
}>()
const emit = defineEmits<{ close: []; busy: [value: boolean]; refresh: [] }>()
const editor = useMangaEditor()
const native = nativeBridge()
const documentId = editor.project!.id
const pageId = editor.page!.id
const panelId = editor.panel!.id
const sourceAssetId = props.source.assetId
const original = clone(props.source.settings || props.source.prompt || props.source.negative
  ? { positive: props.source.prompt, negative: props.source.negative, characters: props.source.characters }
  : buildPrompt(editor.project!, editor.panel!))
const appearance = editor.project!.characters
  .filter(character => editor.panel!.cast.some(slot => slot.characterId === character.id))
  .map(({ id, name, appearance, hair, eyes, body, clothing }) => ({
    id, name, description: [appearance, hair, eyes, body, clothing].filter(Boolean).join(', '),
  })).filter(character => character.description)
const mode = ref<'custom' | 'style' | 'copy' | 'original'>('custom')
const drafts = ref({
  custom: { positive: '', negative: '' }, style: { positive: '', negative: editor.project!.styleNegative },
  copy: { positive: original.positive, negative: original.negative },
  original: { positive: original.positive, negative: original.negative },
  remove: { positive: 'seamless continuation of the surrounding background, matching nearby surfaces and lighting', negative: '' },
})
const style = ref(editor.project!.style)
const draft = computed(() => drafts.value[mode.value === 'custom' && blendMode.value === 'remove' ? 'remove' : mode.value])
const positive = computed(() => mode.value === 'style'
  ? [style.value.trim(), draft.value.positive.trim()].filter(Boolean).join(', ') : draft.value.positive)
const strength = ref<number>(props.base.imageStrength)
const coordinate = ref(false)
const subject = ref('')
const x = ref(50)
const y = ref(50)
const busy = ref(false)
const message = ref('')
const error = ref('')
const maskEditor = ref<InstanceType<typeof InpaintMaskEditor>>()
const blendMode = ref<BlendMode>('natural')
const context = ref<ContextRange>('large')
const matching = ref<ColorOptions>({ color: 'off', environment: 'off' })
const expansion = ref<number>(blendPresets.natural.expansion)
const feather = ref<number>(blendPresets.natural.feather)
const debug = ref(false)
const edgeCheck = ref(false)
const warnings = ref<string[]>([])
const stages = shallowRef<Record<string, { label: string; blob: Blob; url: string }>>({})
const stage = ref('blend-mask')
const result = shallowRef<{ item: Candidate; blob: Blob; url: string }>()
const direction = ref<'original' | 'result'>('result')
const actual = shallowRef<object>()
const comparison = shallowRef<Parameters<NonNullable<InpaintTrace['metrics']>>[0]>()
type RepaintOptions = NonNullable<NonNullable<Candidate['edit']>['blend']> & ColorOptions
const pending = shallowRef<{ request: GenerationRequest; source: PreparedSource; blend: RepaintOptions }>()
const target = ref(inpaintSize(props.preview))
const legacy = computed(() => {
  const mask = props.base.mask
  if (props.base.imageMode === 'infill'
    && (mask.x !== .25 || mask.y !== .25 || mask.width !== .5 || mask.height !== .5 || mask.rotation)) return mask
})
onUnmounted(() => {
  if (result.value) URL.revokeObjectURL(result.value.url)
  clearStages()
})
function clearStages() {
  for (const image of Object.values(stages.value)) URL.revokeObjectURL(image.url)
  stages.value = {}
  actual.value = undefined
  comparison.value = undefined
  warnings.value = []
}
function record(key: string, label: string, blob: Blob) {
  const old = stages.value[key]
  if (old) URL.revokeObjectURL(old.url)
  stages.value = { ...stages.value, [key]: { label, blob, url: URL.createObjectURL(blob) } }
}
function setBlendMode(value: BlendMode) {
  blendMode.value = value
  expansion.value = blendPresets[value].expansion
  feather.value = blendPresets[value].feather
  strength.value = blendPresets[value].strength
  if (value === 'remove') {
    mode.value = 'custom'
    coordinate.value = false
  }
  clearStages()
}
async function exportTrace() {
  await work(async () => {
    const images = Object.fromEntries(Object.entries(stages.value).map(([key, item]) => [key, item.blob]))
    if (await saveOutput('inpaint-diagnostic.zip', await inpaintDiagnosticZip(images, actual.value))) {
      message.value = '已导出局部重绘诊断'
    }
  })
}

function setMode(event: Event) {
  mode.value = (event.target as HTMLSelectElement).value as typeof mode.value
}
function addAppearance(event: Event) {
  const select = event.target as HTMLSelectElement
  const character = appearance.find(item => item.id === select.value)
  if (character) draft.value.positive = [draft.value.positive, character.description].filter(Boolean).join(', ')
  select.value = ''
}
function setError(problem: unknown) {
  error.value = problem instanceof Error ? problem.message : String(problem)
}
function request(geometry: InpaintGeometry) {
  const request = inpaintRequest(props.base, sourceAssetId, props.preview, positive.value, draft.value.negative, strength.value,
    coordinate.value ? { text: subject.value, center: { x: x.value / 100, y: y.value / 100 } } : undefined, geometry)
  return { ...request, inpaintServerColorCorrection: false }
}
function targetPanel() {
  if (editor.project?.id !== documentId) return
  const panel = editor.project.pages.find(page => page.id === pageId)?.panels.find(item => item.id === panelId)
  return panel?.candidates.some(item => item.assetId === sourceAssetId) ? panel : undefined
}
async function work(action: () => Promise<void>) {
  if (busy.value) return
  error.value = ''
  message.value = ''
  busy.value = true
  emit('busy', true)
  try { await action() } catch (problem) { setError(problem) } finally {
    busy.value = false
    emit('busy', false)
  }
}
function selectedMask() {
  const canvas = maskEditor.value?.maskCanvas()
  if (!canvas) throw new Error('请先画出选区')
  return canvas
}
function mappingReport({ geometry, work: workSize, selection }: NonNullable<PreparedSource['local']>) {
  const { frame, source, api, crop } = geometry
  const sx = source.width / workSize.width, sy = source.height / workSize.height
  return {
    source, api, mask: { width: api.width / 8, height: api.height / 8 }, workSize,
    canvas: maskEditor.value?.displayRect(), selection,
    sourceSelection: { x: selection.x * sx, y: selection.y * sy, width: selection.width * sx, height: selection.height * sy },
    crop, padding: { left: frame.x, top: frame.y, right: api.width - frame.x - frame.width, bottom: api.height - frame.y - frame.height },
    apiFrame: frame, resize: { x: frame.width / crop.width, y: frame.height / crop.height },
    destination: crop,
  }
}
function planGeometry(mask: HTMLCanvasElement) {
  const selection = selectionBounds(mask.getContext('2d')!)
  if (!selection) throw new Error('请先画出选区')
  return contextGeometry(props.preview, mask, selection, expansion.value, context.value)
}
async function prepareMasks(mask: HTMLCanvasElement, geometry: InpaintGeometry) {
  clearStages()
  const asset = await projectStorage.asset(sourceAssetId)
  if (!asset) throw new Error('找不到原图')
  const blend = { mode: blendMode.value, expansion: expansion.value, feather: feather.value, context: context.value, ...matching.value }
  target.value = geometry.api
  const source = await prepareInpaintSource(asset, mask, geometry.api.width, geometry.api.height, blend, geometry)
  const data = source.local!
  actual.value = { ...mappingReport(data), blend, strength: strength.value }
  record('generation-mask', '实际发送的黑白蒙版', data.apiMask)
  record('blend-mask', '合成羽化蒙版', data.blendMask)
  stage.value = 'generation-mask'
  if (debug.value) {
    record('original', '编辑原图', data.source)
    record('original-mask', '手绘原始蒙版', data.originalMask)
    record('expanded-mask', '扩张后的生成范围', data.expandedMask)
    record('api-image', '实际发送的底图', data.apiImage)
  }
  return { source, blend }
}
function showMask() {
  void work(async () => { const mask = selectedMask(); await prepareMasks(mask, planGeometry(mask)) })
}
function review() {
  if (!native || !props.tokenSaved) return
  void work(async () => {
    if (coordinate.value && !subject.value.trim()) throw new Error('开启角色坐标时，请填写本次坐标对应的角色描述')
    const mask = selectedMask()
    const geometry = planGeometry(mask)
    const current = request(geometry)
    current.settings.seed ??= randomSeed()
    validateNovelRequest(current)
    pending.value = { request: current, ...await prepareMasks(mask, geometry) }
  })
}
async function saveResult(item: Candidate, image: Blob) {
  if (!targetPanel()) throw new Error('分镜或原图已移除')
  editor.changePanel(panel => { panel.candidates.push(item) }, panelId, pageId)
  if (result.value) URL.revokeObjectURL(result.value.url)
  result.value = { item, blob: image, url: URL.createObjectURL(image) }
  direction.value = 'result'
  message.value = '已保存候选，点击「应用此候选」提交到分镜。'
}
function applyResult() {
  const item = result.value?.item
  if (!item || !targetPanel()?.candidates.some(candidate => candidate.id === item.id)) return
  editor.changePanel(panel => { panel.activeId = item.id }, panelId, pageId)
  message.value = '已应用候选，可在主编辑器撤销或重做。'
}
function restoreOriginal() {
  if (!targetPanel()?.candidates.some(candidate => candidate.id === props.source.id)) return
  editor.changePanel(panel => { panel.activeId = props.source.id }, panelId, pageId)
  direction.value = 'original'
  message.value = '已恢复本次编辑的原图。'
}
function exportResult() {
  const current = result.value
  if (!current) return
  void work(async () => {
    if (await saveImage('局部编辑-' + current.item.id.slice(0, 8) + '.png', current.blob)) message.value = '已保存局部编辑结果'
  })
}
async function storeMask(blob: Blob, name: string) {
  return projectStorage.putAsset(await makeAsset(blob, name))
}
function generate() {
  const job = pending.value
  if (!job || !native || !job.source.local) return
  pending.value = undefined
  void work(async () => {
    const payload = novelPayload(job.request, job.request.settings.seed!, 1, job.source)
    const { image, mask, ...parameters } = payload.parameters
    const data = job.source.local!
    const metadata = {
      ...mappingReport(data), blend: job.blend,
      uiModel: modelLabels[props.base.model], model: payload.model, input: payload.input,
      negative: parameters.negative_prompt, strength: job.request.settings.imageStrength, useCoordinates: parameters.v4_prompt.use_coords,
      request: { ...payload, parameters: { ...parameters, image: '[PNG 已省略]', mask: '[PNG 已省略]' } },
    }
    actual.value = metadata
    try {
      const trace: InpaintTrace | undefined = debug.value ? {
        raw: (blob: Blob) => {
          record('api-raw', 'API 原始返回', blob)
          actual.value = { ...metadata, responseBytes: blob.size }
        },
        aligned: (blob: Blob) => record('aligned', '合成前有效图像', blob),
        blendOnly: blob => record('blend-only', '未校色的融合预览', blob),
        matched: blob => record('matched', '校色后的生成图', blob),
        metrics: result => { comparison.value = result; actual.value = { ...actual.value, comparison: result } },
        responseSize: (size: { width: number; height: number }) => { actual.value = { ...actual.value, responseSize: size } },
      } : undefined
      const [output] = await new NovelAIProvider(native).generateBatch(job.request, 1, job.source, trace, job.blend)
      if (!output) throw new Error('NovelAI 没有返回候选图')
      const item = await generatedCandidate(job.request, output)
      const apiMask = await storeMask(data.apiMask, '发送的重绘蒙版')
      const blendMask = await storeMask(data.blendMask, '合成蒙版')
      const originalMask = await storeMask(data.originalMask, '手绘原始蒙版')
      item.edit = { kind: 'inpaint', maskAssetId: apiMask.id, blendMaskAssetId: blendMask.id, originalMaskAssetId: originalMask.id,
        blend: job.blend, model: payload.model }
      await saveResult(item, output.image)
      if (trace) {
        record('final', '合成后及最终图像', output.image)
        actual.value = { ...actual.value, outputSize: data.geometry.source }
      }
      if (edgeCheck.value) {
        let edge: EdgeReport | undefined
        try { edge = await reviewInpaintEdges(data.source, output.image, data.blendMask, data.work) }
        catch { warnings.value = ['边缘检查未完成，候选仍可查看。'] }
        if (edge) {
          warnings.value = edgeMessages(edge)
          actual.value = { ...actual.value, edge }
        }
      }
    } finally { emit('refresh') }
  })
}
function useLocal(kind: 'transform' | 'erase') {
  void work(async () => {
    const mask = selectedMask()
    const selection = maskEditor.value!.selection()
    const asset = await projectStorage.asset(sourceAssetId)
    if (!asset) throw new Error('找不到原图')
    if (kind === 'transform' && !selection.transform.x && !selection.transform.y && !selection.transform.angle
      && selection.transform.scale === 1 && !selection.transform.flip) throw new Error('先平移、旋转、缩放或翻转选区')
    const canvas = surface(asset.width, asset.height)
    try {
      await usingImage(asset.blob, image => drawSelection(canvas.context, image, mask, asset, selection.center,
        kind === 'transform' ? selection.transform : undefined))
      const output = await pngBlob(canvas.canvas)
      const saved = await projectStorage.putAsset(await makeAsset(output, kind === 'erase' ? '透明擦除' : '人物变换'))
      const savedMask = await storeMask(await pngBlob(mask), '人物选区')
      await saveResult({ id: newId(), assetId: saved.id, sourceAssetId, source: 'local', date: new Date().toISOString(),
        prompt: '', negative: '', characters: [], settings: null,
        edit: { kind, maskAssetId: savedMask.id, ...(kind === 'transform' ? { transform: selection.transform } : {}) } }, output)
    } finally { canvas.canvas.width = canvas.canvas.height = 1 }
  })
}
function backgroundRepair() {
  setBlendMode('remove')
  message.value = '已切到删除物体。请圈住旧物及残留阴影，并写清想补成什么背景。'
}
function confirmCost() {
  if (!pending.value) return ''
  const { minimum, maximum } = estimateNovelAI(pending.value.request.settings, 1, props.account)
  return (minimum === maximum ? maximum : minimum + '–' + maximum) + ' Anlas'
}
</script>

<template>
  <StudioDialog roomy title="局部重绘与人物变换" @close="!busy && emit('close')">
    <div class="inpaint-workspace">
      <p v-if="error" class="warning" role="alert">{{ error }}</p>
      <p v-if="message || busy" class="muted" role="status">{{ busy ? '正在处理候选…' : message }}</p>
      <InpaintMaskEditor ref="maskEditor" :src="preview.src" :width="preview.width" :height="preview.height"
        :disabled="busy || !!pending" :legacy="legacy" @mask="clearStages" @error="setError"/>
      <div class="button-row wrap">
        <button :disabled="busy || !!pending" @click="useLocal('transform')">保存人物变换候选</button>
        <button :disabled="busy || !!pending" @click="useLocal('erase')">透明擦除</button>
        <button :disabled="busy || !!pending" @click="backgroundRepair">背景修补</button>
      </div>
      <p class="muted">移动或擦除会留下透明空洞。应用后可重新打开局部重绘，单独圈出空洞或衣服、头发的接缝，再生成修补候选。</p>
      <div v-if="result" class="inpaint-review">
        <div class="button-row wrap">
          <button :aria-pressed="direction === 'original'" @click="direction = 'original'">查看原图</button>
          <button :aria-pressed="direction === 'result'" @click="direction = 'result'">查看候选</button>
          <button class="primary" :disabled="busy || !!pending" @click="applyResult">应用此候选</button>
          <button :disabled="busy || !!pending" @click="restoreOriginal">恢复原图</button>
          <button :disabled="busy || !!pending" @click="exportResult">保存候选图片</button>
        </div>
        <img :src="direction === 'original' ? preview.src : result.url"
          :alt="direction === 'original' ? '对比原图' : '编辑候选结果'" class="inpaint-compare">
      </div>
      <p v-if="warnings.length" class="warning" role="status">{{ warnings.join('；') }}。请对照原图核查。</p>
      <label class="field"><span>重绘模式</span>
        <select :value="blendMode" :disabled="busy || !!pending" @change="setBlendMode(($event.target as HTMLSelectElement).value as BlendMode)">
          <option v-for="(preset, key) in blendPresets" :key="key" :value="key">{{ preset.label }}</option>
        </select>
      </label>
      <label class="field"><span>上下文范围</span>
        <select v-model="context" :disabled="busy || !!pending" @change="clearStages">
          <option v-for="(label, key) in contextRanges" :key="key" :value="key">{{ label }}</option>
        </select>
      </label>
      <div class="field-grid">
        <label class="field"><span>颜色匹配</span>
          <select v-model="matching.color" :disabled="busy || !!pending" @change="clearStages">
            <option v-for="(label, key) in matchLevels" :key="key" :value="key">{{ label }}</option>
          </select>
        </label>
        <label class="field"><span>环境光匹配</span>
          <select v-model="matching.environment" :disabled="busy || !!pending" @change="clearStages">
            <option v-for="(label, key) in matchLevels" :key="key" :value="key">{{ label }}</option>
          </select>
        </label>
      </div>
      <details class="inspector-section">
        <summary>高级选区设置</summary>
        <div class="field-grid">
          <FormNumber label="生成范围扩展 px" :value="expansion" :minimum="0" :maximum="64" integer :disabled="busy || !!pending"
            @change="expansion = $event ?? 0; clearStages()"/>
          <FormNumber label="合成羽化 px" :value="feather" :minimum="0" :maximum="32" integer :disabled="busy || !!pending"
            @change="feather = $event ?? 0; clearStages()"/>
        </div>
        <p class="muted">单位是编辑蒙版像素，最长边最多 1600 px。手绘核心保留生成内容，羽化仅在外侧生成缓冲区内渐变。当前过渡 {{ Math.min(expansion, feather) }} px。</p>
        <p class="muted">转身、移动或删除时，先用套索圈全旧轮廓，再检查新姿势的空间和旧阴影是否都在选区内。</p>
        <div class="button-row wrap" aria-label="扩展快捷值">
          <button v-for="value in [0, 8, 16, 32]" :key="value" :aria-pressed="expansion === value" :disabled="busy || !!pending"
            @click="expansion = value; clearStages()">{{ value }} px</button>
        </div>
        <label class="check"><input v-model="edgeCheck" type="checkbox" :disabled="busy || !!pending">检查异常边缘</label>
      </details>
      <label class="field"><span>提示词来源</span><select aria-label="提示词来源" :value="mode" :disabled="busy || !!pending" @change="setMode">
        <option value="custom">完全自定义</option><option value="style">继承画风 + 自定义内容</option>
        <option value="copy">复制原提示词后编辑</option><option value="original">直接使用原提示词</option>
      </select></label>
      <label v-if="mode === 'style'" class="field"><span>局部画风、光照与画质</span>
        <textarea v-model="style" maxlength="12000" rows="2" :disabled="busy || !!pending"/>
      </label>
      <label class="field"><span>{{ mode === 'style' ? '自定义内容' : '正面提示词' }}</span>
        <textarea v-model="draft.positive" maxlength="12000" rows="3" :disabled="busy || !!pending" :readonly="mode === 'original'"
          placeholder="例：1girl, full body, back view, facing away, blue jacket"/>
      </label>
      <label v-if="mode === 'style'" class="field"><span>最终发送正面提示词</span><textarea :value="positive" readonly rows="2"/></label>
      <label class="field"><span>负面提示词</span><textarea v-model="draft.negative" maxlength="12000" rows="2" :disabled="busy || !!pending" :readonly="mode === 'original'"/></label>
      <label v-if="appearance.length && mode !== 'original' && blendMode !== 'remove'" class="field"><span>插入角色库外貌</span><select :disabled="busy || !!pending" @change="addAppearance">
        <option value="">选择角色</option><option v-for="item in appearance" :key="item.id" :value="item.id">{{ item.name }}</option>
      </select></label>
      <details class="inspector-section"><summary>查看原始提示词</summary>
        <pre class="metadata">{{ JSON.stringify(original, null, 2) }}</pre>
        <button :disabled="busy || !!pending" @click="drafts.copy = { positive: original.positive, negative: original.negative }; mode = 'copy'">
          重新复制原提示词
        </button>
      </details>
      <FormNumber label="重绘强度" :value="strength" :minimum="0" :maximum="1" :step=".01"
        :disabled="busy || !!pending" @change="strength = $event ?? .65"/>
      <input v-model.number="strength" type="range" min="0" max="1" step=".01" aria-label="调整修改幅度" :disabled="busy || !!pending">
      <p class="muted">换模式会载入可修改的参数起点。上下文和颜色设置单独控制。强度越高，原内容对模型的约束越弱。</p>
      <label class="check"><input v-model="coordinate" type="checkbox" :disabled="busy || !!pending">启用本次角色坐标</label>
      <template v-if="coordinate">
        <label class="field"><span>坐标对应的角色描述</span><input v-model="subject" maxlength="12000" :disabled="busy || !!pending"></label>
        <div class="field-grid">
          <FormNumber label="角色 X %" :value="x" :minimum="0" :maximum="100" :disabled="busy || !!pending" @change="x = $event ?? 50"/>
          <FormNumber label="角色 Y %" :value="y" :minimum="0" :maximum="100" :disabled="busy || !!pending" @change="y = $event ?? 50"/>
        </div>
      </template>
      <div class="button-row wrap">
        <button :disabled="busy || !!pending" @click="showMask">预览发送蒙版</button>
        <button class="primary" :disabled="busy || !!pending || !native || !tokenSaved" @click="review">生成候选</button>
      </div>
      <p v-if="!native || !tokenSaved" class="muted">连接 NovelAI 需在 Android 或 Windows 应用中保存 Token。本地变换和擦除可在浏览器执行。</p>
      <div v-if="pending" class="confirmation">
        <p>使用 V5 Full 局部重绘一次，预计 {{ confirmCost() }}。本次请求可能消耗额度。</p>
        <div class="button-row"><button class="primary" @click="generate">确认局部重绘</button>
          <button @click="pending = undefined">取消生成</button></div>
      </div>
      <details class="inspector-section" :open="!!stages['generation-mask'] || !!actual">
        <summary>开发者调试</summary>
        <p class="muted">界面模型 {{ modelLabels[base.model] }} · 请求模型 V5 Full Inpainting</p>
        <p class="muted">源图 {{ preview.width }} × {{ preview.height }} · 请求 {{ target.width }} × {{ target.height }}
          · 发送蒙版 {{ target.width / 8 }} × {{ target.height / 8 }} · 白色为重绘</p>
        <label class="check"><input v-model="debug" type="checkbox" :disabled="busy || !!pending"
          @change="clearStages">收集分阶段图像</label>
        <label v-if="Object.keys(stages).length" class="field"><span>调试预览</span>
          <select v-model="stage">
            <option v-for="(item, key) in stages" :key="key" :value="key">{{ item.label }}</option>
          </select>
        </label>
        <img v-if="stages[stage]" :src="stages[stage].url" :alt="stages[stage].label" class="inpaint-api-mask"
          :class="{ 'inpaint-alpha-preview': stage !== 'generation-mask' }">
        <button v-if="debug && Object.keys(stages).length" :disabled="busy || !!pending"
          @click="exportTrace">导出诊断 ZIP</button>
        <p v-if="comparison" class="muted">核心采样 {{ comparison.sampledCorePixels }} px · 原图到 API {{ comparison.originalToRaw }} · 原图到融合 {{ comparison.originalToFinal }} · API 到融合 {{ comparison.rawToFinal }} · 同类颜色参考 {{ comparison.colorSamples }} px。数值只反映像素差异。</p>
        <pre v-if="actual" class="metadata" data-testid="inpaint-request">{{ JSON.stringify(actual, null, 2) }}</pre>
      </details>
    </div>
  </StudioDialog>
</template>
