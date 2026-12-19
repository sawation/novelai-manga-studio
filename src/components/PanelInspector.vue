<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { PhArrowsClockwise, PhCopy, PhCrop, PhImage, PhPlus, PhTrashSimple } from '@phosphor-icons/vue'
import { bubbleLabels, dialogueLayout, newBubble } from '../core/DialogueEngine'
import { cameraCaption, cameraPresets } from '../core/Camera'
import { bubbleKinds, clone, defaultCrop, newId, type Bubble, type Panel, type Placement } from '../core/model'
import { bounds, mangaOrder, resizeQuad, shapeIn, type Rect, type Shape } from '../core/PanelLayoutEngine'
import { libraryLabel } from '../core/SharedLibrary'
import { bindRoleOnPage, isPersonSpeaker, setRememberedRole } from '../core/RoleBindings'
import { useMangaEditor } from '../stores/MangaEditor'
import FormNumber from './FormNumber.vue'

const props = defineProps<{ tab: 'panel' | 'dialogue' | 'image'; cropMode: boolean }>()
const emit = defineEmits<{ image: [file: File]; crop: []; dialogue: []; page: []; library: []; space: [] }>()
const editor = useMangaEditor()
const characters = computed(() => editor.project?.characters ?? [])
const rememberRole = ref(true)
watch(() => editor.page?.id, () => { rememberRole.value = true })
const missingCharacter = (id: string | null) => !!id && !characters.value.some(character => character.id === id)
const scenes = computed(() => editor.project?.scenes ?? [])
const frame = computed(() => editor.panel && bounds(editor.panel.points))
const crop = computed(() => editor.panel?.crop)
const overflow = computed(() => !!editor.bubble && !!editor.page && dialogueLayout(editor.bubble, editor.page).overflow)
const readNumber = computed(() => (editor.page?.panels.findIndex(item => item.id === editor.panel?.id) ?? -1) + 1)
const inputValue = (event: Event) => (event.target as HTMLInputElement).value
type CameraField = typeof cameraPresets[number]['key'] | 'cameraPrompt' | 'customCamera'
function changeCamera(key: CameraField, value: string) {
  editor.changePanel(panel => {
    const before = cameraCaption(panel.shot)
    panel.shot[key] = value
    if (before !== cameraCaption(panel.shot)) panel.scriptRevision = newId()
  })
}
function chooseCameraPreset(event: Event) {
  const select = event.target as HTMLSelectElement
  const option = select.selectedOptions[0]
  const field = cameraPresets.find(preset => preset.key === option?.dataset.field)
  if (field && option) changeCamera(field.key, option.value)
  select.selectedIndex = 0
}
const shotFields = { composition: '镜头构图', action: '人物动作', expression: '表情', background: '场景背景', purpose: '叙事作用', extra: '特殊要求' }
const areaLabels = { x: '横向位置 %', y: '纵向位置 %', width: '宽度 %', height: '高度 %' }
const cropFields = [{ key: 'x', label: '水平偏移', min: -2, max: 2, step: .02 },
  { key: 'y', label: '垂直偏移', min: -2, max: 2, step: .02 },
  { key: 'zoom', label: '图片倍率', min: .25, max: 5, step: .05 },
  { key: 'rotation', label: '旋转角度', min: -180, max: 180, step: 1 },
  { key: 'brightness', label: '亮度', min: .3, max: 2, step: .05 },
  { key: 'contrast', label: '对比度', min: .3, max: 2, step: .05 }] as const

function setFrame(key: keyof Rect, value: number) {
  if (!frame.value) return
  editor.changePanel(panel => { panel.points = resizeQuad(panel.points, { ...frame.value!, [key]: value / 100 }) })
}
function changeShape(event: Event) {
  const shape = inputValue(event) as Shape
  if (shape && frame.value) editor.changePanel(panel => {
    const next = shapeIn(frame.value!, shape)
    panel.points = resizeQuad(next, frame.value!)
  })
  ;(event.target as HTMLSelectElement).selectedIndex = 0
}
function appendCast() {
  editor.changePanel(panel => {
    if (panel.cast.length < 22) panel.cast.push({
      characterId: null, outfit: '', expression: '', positive: '', negative: '', center: { x: 0.5, y: 0.5 },
    })
  })
}
function removeCast(index: number) {
  editor.changePanel(panel => {
    const [item] = panel.cast.splice(index, 1)
    if (!item?.spatialId || !panel.space) return
    panel.space.w = panel.space.w.filter(point => point[0] !== item.spatialId)
    panel.space.s = panel.space.s.filter(point => point[0] !== item.spatialId)
  })
}
function changeCast(index: number, edit: (item: Placement) => void) {
  editor.changePanel(panel => { const item = panel.cast[index]; if (item) edit(item) })
}
function bindNamedRole(role: string, characterId: string | null) {
  const pageId = editor.page?.id
  editor.commit(draft => {
    const page = draft.pages.find(item => item.id === pageId)
    if (!page) return
    bindRoleOnPage(page, role, characterId)
    if (characterId !== null && rememberRole.value) setRememberedRole(draft, role, characterId)
  })
}
function bindRole(index: number, characterId: string | null) {
  const person = editor.panel?.cast[index]
  if (!person || person.kind === 'object') return
  if (!person.role) {
    changeCast(index, item => { item.characterId = characterId })
    return
  }
  bindNamedRole(person.role, characterId)
}
const bindableSpeaker = computed(() => !!editor.panel && !!editor.bubble && editor.bubble.kind !== 'sfx'
  && isPersonSpeaker(editor.panel, editor.bubble.speaker))
function bindSpeaker(characterId: string | null) {
  const speaker = editor.bubble?.speaker
  if (speaker && bindableSpeaker.value) bindNamedRole(speaker, characterId)
  else changeBubble(item => { item.speakerId = characterId })
}
function addBubble() {
  if (!editor.panel || !editor.page) return
  const item = newBubble(editor.panel, editor.page)
  editor.changePanel(panel => {
    panel.bubbles.push(item)
    panel.bubbles = mangaOrder(panel.bubbles, bubble => bubble.area)
  })
  editor.select(editor.panel.id, false, item.id)
  emit('dialogue')
}
function changeBubble(edit: (item: Bubble) => void, group?: string) {
  const id = editor.bubble?.id
  editor.changePanel(panel => {
    const item = panel.bubbles.find(bubble => bubble.id === id)
    if (item) edit(item)
  }, undefined, undefined, group && id ? group + ':' + id : undefined)
}
function editDialogue(event: Event) {
  if (event instanceof InputEvent && event.isComposing) return
  changeBubble(item => { item.text = inputValue(event) }, 'dialogue')
}
function inputFile(event: Event) {
  const input = event.target as HTMLInputElement
  if (input.files?.[0]) emit('image', input.files[0])
  input.value = ''
}

</script>

<template>
  <div v-if="editor.panel && tab === 'panel'" class="inspector-body">
    <div class="section-title"><strong>分镜 {{ readNumber }}</strong><span>右 → 左</span></div>
    <div class="field-grid" v-if="frame">
      <FormNumber v-for="(label, key) in areaLabels" :key="key" :label="label"
        :value="Math.round(frame[key] * 1000) / 10" :minimum="0" :maximum="100" @change="setFrame(key, $event ?? 0)"/>
    </div>
    <label class="field"><span>快速变形</span>
      <select @change="changeShape"><option value="">选择分镜形状</option><option value="rectangle">矩形</option>
        <option value="trapezoid">梯形</option><option value="slanted">斜切四边形</option></select>
    </label>
    <div class="field-grid">
      <FormNumber label="边框 px" :value="editor.panel.border" :minimum="0" :maximum="40" @change="editor.changePanel(p => p.border = $event ?? 5)"/>
      <label class="field"><span>边框颜色</span><input type="color" :value="editor.panel.ink" @change="editor.changePanel(p => p.ink = inputValue($event))"></label>
    </div>
    <div class="order-row"><span>阅读排序</span><button @click="editor.reorder(-1, false)">提前</button><button @click="editor.reorder(1, false)">延后</button></div>
    <div class="order-row"><span>遮挡层级</span><button @click="editor.reorder(-1, true)">后移</button><button @click="editor.reorder(1, true)">前移</button></div>
    <div class="button-row wrap">
      <button @click="editor.duplicateSelection()"><PhCopy/>复制格</button>
      <button @click="editor.removeSelection()"><PhTrashSimple/>删除格</button>
      <button @click="emit('page')">页面设置</button>
    </div>
    <details open class="inspector-section"><summary>人物与场景</summary>
      <div class="button-row wrap">
        <button @click="emit('library')">打开角色库</button>
        <span v-if="!characters.some(item => !item.archived)" class="muted">先在角色库新建角色并填写默认英文提示词。</span>
      </div>
      <label v-if="editor.panel.cast.some(item => item.kind !== 'object' && item.role)" class="check">
        <input v-model="rememberRole" type="checkbox">本项目记住此绑定
      </label>
      <label class="field"><span>场景</span>
        <select :value="editor.panel.sceneId ?? ''" @change="editor.changePanel(p => p.sceneId = inputValue($event) || null)">
          <option value="">未指定</option><option v-for="scene in scenes.filter(item => !item.archived || item.id === editor.panel?.sceneId)" :key="scene.id" :value="scene.id">{{ libraryLabel(scenes, scene) }}</option>
        </select>
      </label>
      <fieldset v-for="(person, index) in editor.panel.cast" :key="index" class="cast">
        <legend>{{ person.role || '角色 ' + (index + 1) }}{{ person.kind === 'object' ? ' · 物件' : '' }}</legend>
        <div class="button-row">
          <label v-if="person.kind !== 'object'" class="field grow"><span>人物</span>
            <select :value="person.characterId ?? ''" @change="bindRole(index, inputValue($event) || null)">
              <option value="">{{ person.role ? '未绑定 · 选择库中角色' : '自定义角色' }}</option>
              <option v-if="missingCharacter(person.characterId)" :value="person.characterId">绑定已失效 · 请重新选择</option>
              <option v-for="character in characters.filter(item => !item.archived || item.id === person.characterId)" :key="character.id" :value="character.id">{{ libraryLabel(characters, character) }}</option>
            </select>
          </label>
          <button class="icon-button aligned" :aria-label="'移除角色 ' + (index + 1)" @click="removeCast(index)"><PhTrashSimple/></button>
        </div>
        <p v-if="person.kind !== 'object' && person.role && !person.characterId && editor.project?.characters.length" class="muted">可以选择名字不同的库中角色。</p>
        <p v-if="person.kind !== 'object' && person.role" class="muted">选择会同步到本页的同名角色和对白。</p>
        <label v-if="person.kind !== 'object'" class="check"><input type="checkbox" :checked="person.useAppearance !== false"
          @change="changeCast(index, p => { p.useAppearance = ($event.target as HTMLInputElement).checked })">带入角色库外貌和固定服装</label>
        <label v-if="person.kind !== 'object'" class="field"><span>服装</span><input :value="person.outfit" :list="'outfits-' + index" maxlength="12000" @change="changeCast(index, p => { p.outfit = inputValue($event) })">
          <datalist :id="'outfits-' + index"><option v-for="outfit in editor.project?.characters.find(c => c.id === person.characterId)?.outfits" :key="outfit" :value="outfit"/></datalist>
        </label>
        <label v-if="person.kind !== 'object'" class="field"><span>本格角色动作（英文）</span><textarea :value="person.action ?? ''" maxlength="12000" rows="2" @change="changeCast(index, p => { p.action = inputValue($event) })"/></label>
        <label v-if="person.kind !== 'object'" class="field"><span>表情</span><input :value="person.expression" :list="'expressions-' + index" maxlength="12000" @change="changeCast(index, p => { p.expression = inputValue($event) })">
          <datalist :id="'expressions-' + index"><option v-for="expression in editor.project?.characters.find(c => c.id === person.characterId)?.expressions" :key="expression" :value="expression"/></datalist>
        </label>
        <label class="field"><span>{{ person.kind === 'object' ? '物件正向提示词' : '角色正向提示词' }}</span><textarea :value="person.positive" maxlength="12000" rows="2" @change="changeCast(index, p => { p.positive = inputValue($event) })"/></label>
        <label class="field"><span>{{ person.kind === 'object' ? '物件负向提示词' : '角色负向提示词' }}</span><textarea :value="person.negative" maxlength="12000" rows="2" @change="changeCast(index, p => { p.negative = inputValue($event) })"/></label>
        <button v-if="editor.panel.space && person.spatialId" @click="emit('space')">编辑人物点位</button>
        <div v-else class="field-grid">
          <FormNumber label="位置 X %" :value="Math.round(person.center.x * 100)" :minimum="0" :maximum="100"
            @change="changeCast(index, p => { p.center.x = ($event ?? 50) / 100 })"/>
          <FormNumber label="位置 Y %" :value="Math.round(person.center.y * 100)" :minimum="0" :maximum="100"
            @change="changeCast(index, p => { p.center.y = ($event ?? 50) / 100 })"/>
        </div>
      </fieldset>
      <button :disabled="editor.panel.cast.length >= 22" @click="appendCast"><PhPlus/>加入人物</button>
    </details>
    <details class="inspector-section"><summary>镜头与剧本</summary>
      <label class="field"><span>英文镜头提示词</span>
        <textarea :value="editor.panel.shot.cameraPrompt ?? ''" maxlength="12000" rows="3"
          @change="changeCamera('cameraPrompt', inputValue($event))"/>
      </label>
      <p class="muted">有英文镜头提示词时使用该词。清空后按下方设置组合镜头。</p>
      <label class="field"><span>镜头快捷选项</span>
        <select @change="chooseCameraPreset">
          <option value="">选择一个常用设置</option>
          <optgroup v-for="{ key, label, options } in cameraPresets" :key="key" :label="label">
            <option v-for="item in options" :key="item" :value="item" :data-field="key">{{ item }}</option>
          </optgroup>
        </select>
      </label>
      <div class="field-grid">
        <label v-for="{ key, label } in cameraPresets" :key="key" class="field"><span>{{ label }}</span>
          <input :value="editor.panel.shot[key] ?? ''" maxlength="12000" @change="changeCamera(key, inputValue($event))">
        </label>
      </div>
      <label class="field"><span>自定义镜头补充</span>
        <textarea :value="editor.panel.shot.customCamera ?? ''" maxlength="12000" rows="2"
          @change="changeCamera('customCamera', inputValue($event))"/>
      </label>
      <label v-for="(label, key) in shotFields" :key="key" class="field"><span>{{ label }}</span>
        <textarea :value="editor.panel.shot[key]" maxlength="12000" rows="2" @change="editor.changePanel(p => p.shot[key] = inputValue($event))"/>
      </label>
      <label v-if="editor.panel.override" class="field"><span>当前格英文生图正文</span>
        <textarea :value="editor.panel.prompt" maxlength="12000" rows="3" @change="editor.changePanel(p => p.prompt = inputValue($event))"/>
      </label>
      <p v-if="editor.panel.override" class="muted">场景与镜头在这里修改。拆分后的角色动作和表情在「人物与场景」中编辑。</p>
    </details>
  </div>
  <div v-else-if="editor.panel && tab === 'dialogue'" class="inspector-body">
    <div class="section-title"><strong>台词图层</strong><button @click="addBubble"><PhPlus/>新气泡</button></div>
    <div class="entries">
      <button v-for="(item, index) in editor.panel.bubbles" :key="item.id" :class="{ selected: editor.bubbleId === item.id }"
        @click="editor.select(editor.panel.id, false, item.id)">
        <span class="index-pill">{{ index + 1 }}</span><span class="truncate">{{ item.text || bubbleLabels[item.kind] }}</span>
      </button>
    </div>
    <template v-if="editor.bubble">
      <label class="field"><span>台词</span>
        <textarea :value="editor.bubble.text" rows="4" maxlength="12000"
          @input="editDialogue" @compositionend="editDialogue" @change="editDialogue"/>
      </label>
      <p v-if="overflow" class="warning">文字超出气泡。请增大气泡、缩小字号或缩短台词。</p>
      <div class="field-grid">
        <label class="field"><span>类型</span><select :value="editor.bubble.kind" @change="changeBubble(b => b.kind = inputValue($event) as Bubble['kind'])">
          <option v-for="kind in bubbleKinds" :key="kind" :value="kind">{{ bubbleLabels[kind] }}</option></select></label>
        <label class="field"><span>书写方向</span><select :value="editor.bubble.direction" @change="changeBubble(b => b.direction = inputValue($event) as Bubble['direction'])">
          <option value="horizontal">横排</option><option value="vertical">日式竖排</option></select></label>
      </div>
      <label v-if="bindableSpeaker" class="check"><input v-model="rememberRole" type="checkbox">本项目记住此绑定</label>
      <label class="field"><span>说话人{{ editor.bubble.speaker ? ' · ' + editor.bubble.speaker : '' }}</span>
        <select :value="editor.bubble.speakerId ?? ''" :disabled="!!editor.bubble.speaker && !bindableSpeaker"
          @change="bindSpeaker(inputValue($event) || null)">
        <option v-if="missingCharacter(editor.bubble.speakerId)" :value="editor.bubble.speakerId">绑定已失效 · 请重新选择</option>
        <option value="">未指定</option><option v-for="item in characters.filter(entry => !entry.archived || entry.id === editor.bubble?.speakerId)" :key="item.id" :value="item.id">{{ libraryLabel(characters, item) }}</option>
      </select></label>
      <div class="field-grid">
        <label class="field"><span>字体</span><select :value="editor.bubble.font" @change="changeBubble(b => b.font = inputValue($event) as Bubble['font'])">
          <option value="sans">黑体</option><option value="serif">明朝体</option><option value="mono">等宽体</option></select></label>
        <FormNumber label="字号 px" :value="editor.bubble.size" :minimum="6" :maximum="180" @change="changeBubble(b => b.size = $event ?? 24)"/>
        <FormNumber label="行距" :value="editor.bubble.leading" :minimum="0.9" :maximum="3" :step="0.05" @change="changeBubble(b => b.leading = $event ?? 1.22)"/>
        <FormNumber label="字间距 px" :value="editor.bubble.spacing" :minimum="-2" :maximum="20" :step="0.25" @change="changeBubble(b => b.spacing = $event ?? 0)"/>
        <label class="field"><span>文字颜色</span><input type="color" :value="editor.bubble.color" @change="changeBubble(b => b.color = inputValue($event))"></label>
        <label class="field"><span>气泡颜色</span><input type="color" :value="editor.bubble.fill" @change="changeBubble(b => b.fill = inputValue($event))"></label>
      </div>
      <label class="check"><input type="checkbox" :checked="editor.bubble.tailOn" @change="changeBubble(b => b.tailOn = ($event.target as HTMLInputElement).checked)">显示尾巴</label>
      <div class="order-row"><span>阅读排序</span><button @click="editor.reorder(-1, false)">提前</button><button @click="editor.reorder(1, false)">延后</button></div>
      <div class="order-row"><span>气泡层级</span><button @click="editor.reorder(-1, true)">后移</button><button @click="editor.reorder(1, true)">前移</button></div>
      <button @click="editor.removeSelection()"><PhTrashSimple/>删除气泡</button>
    </template>
    <p v-else class="muted">添加气泡后，在这里编辑台词和排版。</p>
  </div>
  <div v-else-if="editor.panel && tab === 'image'" class="inspector-body">
    <div class="section-title"><strong>分镜图片</strong></div>
    <label class="button file-button"><PhImage/>导入图片<input type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" @change="inputFile"></label>
    <template v-if="editor.panel.activeId && crop">
      <button :aria-pressed="props.cropMode" @click="emit('crop')"><PhCrop/>{{ props.cropMode ? '退出裁切模式' : '在画布拖动图片' }}</button>
      <div class="field-grid">
        <FormNumber v-for="item in cropFields" :key="item.key" :label="item.label" :value="Math.round(crop[item.key] * 100) / 100"
          :minimum="item.min" :maximum="item.max" :step="item.step" @change="editor.changePanel(p => p.crop[item.key] = $event ?? 0)"/>
      </div>
      <div class="button-row wrap">
        <button :aria-pressed="crop.flipX" @click="editor.changePanel(p => p.crop.flipX = !p.crop.flipX)">水平翻转</button>
        <button :aria-pressed="crop.flipY" @click="editor.changePanel(p => p.crop.flipY = !p.crop.flipY)">垂直翻转</button>
        <button @click="editor.changePanel(p => p.crop = clone(defaultCrop()))"><PhArrowsClockwise/>重置</button>
      </div>
      <label class="check"><input type="checkbox" :checked="crop.bleed"
        @change="editor.changePanel(p => p.crop.bleed = ($event.target as HTMLInputElement).checked)">破格显示图片</label>
    </template>
    <p v-else class="muted">导入现有图片，或在「生图」中为当前分镜生成一张。</p>
  </div>
</template>
