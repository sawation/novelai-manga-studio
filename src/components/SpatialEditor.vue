<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { matchLibraryId } from '../core/SharedLibrary'
import { useMangaEditor } from '../stores/MangaEditor'
import { clone, newId } from '../core/model'
import { buildPrompt } from '../core/PromptBuilder'
import { mangaOrder } from '../core/PanelLayoutEngine'
import { actorId, depthNames, facing, facingOrder, manageSpace, movePoint, poses, relations, reverseShot,
  spatialWarnings, syncScreenFacing, takeSpace, type ScreenPoint, type Space, type SpaceRelation } from '../core/SpatialLayout'
import FormNumber from './FormNumber.vue'
import SpatialPlot from './SpatialPlot.vue'

const editor = useMangaEditor()
const mode = ref<'w' | 's'>('s')
const selected = ref(0)
const idField = ref('')
const roleField = ref('')
const error = ref('')
const from = ref('')
const to = ref('')
const relationKind = ref<SpaceRelation[1]>('near')
const moving = shallowRef<Space>()
const panels = computed(() => {
  const page = editor.page
  if (!page) return []
  return page.manualOrder ? page.panels : mangaOrder(page.panels, panel => panel.points[0])
})
const panel = computed(() => editor.panel ?? panels.value[0])
const space = computed(() => moving.value ?? (panel.value && takeSpace(panel.value)))
const entry = computed(() => space.value?.[mode.value][selected.value])
const screen = computed(() => mode.value === 's' ? space.value?.s[selected.value] : undefined)
const world = computed(() => mode.value === 'w' ? space.value?.w[selected.value] : undefined)
const ids = computed(() => [...new Set([...(space.value?.w ?? []), ...(space.value?.s ?? [])].map(point => point[0]))])
const warnings = computed(() => space.value ? spatialWarnings(space.value, panel.value?.space ? panel.value.cast : undefined, panel.value?.points) : [])
const prompt = computed(() => {
  if (!editor.project || !panel.value) return
  if (!moving.value) return buildPrompt(editor.project, panel.value)
  const draft = clone(panel.value)
  manageSpace(draft, moving.value)
  return buildPrompt(editor.project, draft)
})
const read = (event: Event) => (event.target as HTMLSelectElement).value
watch(() => panel.value?.id, reset)
watch(mode, reset)
function reset() {
  selected.value = 0
  moving.value = undefined
  error.value = ''
}
function selectPanel(id: string) {
  editor.select(id)
}
function save(next: Space, role?: { id: string; name: string }, removedId?: string) {
  if (!editor.project || !panel.value) return
  const project = editor.project
  const previous = buildPrompt(project, panel.value)
  const movedOnScreen = JSON.stringify(takeSpace(panel.value).s) !== JSON.stringify(next.s)
  editor.changePanel(draft => {
    const usedCoordinates = draft.generation.useCoordinates
    manageSpace(draft, next)
    if (removedId && ![...next.w, ...next.s].some(point => point[0] === removedId)) {
      draft.cast = draft.cast.filter(item => item.spatialId !== removedId)
    }
    if (movedOnScreen && next.s.length) draft.generation.useCoordinates = true
    if (role?.name) {
      const actor = draft.cast.find(item => item.spatialId === role.id)
      if (actor) {
        actor.role = role.name
        actor.characterId = matchLibraryId(project, 'characters', role.name)
      }
    }
    if (JSON.stringify(previous) !== JSON.stringify(buildPrompt(project, draft))
      || usedCoordinates !== draft.generation.useCoordinates) draft.scriptRevision = newId()
  }, panel.value.id)
}
function change(edit: (draft: Space) => void) {
  if (!panel.value) return
  const draft = clone(takeSpace(panel.value))
  edit(draft)
  save(draft)
}
function shifted(index: number, x: number, y: number) {
  const original = panel.value && takeSpace(panel.value)
  if (!original) return
  const draft = clone(original)
  if (mode.value === 'w' && draft.w[index]) draft.w[index] = movePoint(draft.w[index], x, y)
  if (mode.value === 's' && draft.s[index]) draft.s[index] = movePoint(draft.s[index], x, y)
  return draft
}
function move(index: number, x: number, y: number) { moving.value = shifted(index, x, y) }
function drop(index: number, x: number, y: number) {
  const next = shifted(index, x, y)
  moving.value = undefined
  if (next) save(next)
}
function turn(index: number) {
  selected.value = index
  change(draft => {
    if (mode.value === 'w') {
      const point = draft.w[index]
      if (point) point[3] = point[3] === undefined ? 0 : (point[3] + 90) % 360
    } else {
      const point = draft.s[index]
      if (point) point[3] = facingOrder[(facingOrder.indexOf(point[3] ?? '-') + 1) % facingOrder.length]
    }
  })
}
function setScreen<K extends 3 | 4 | 5>(key: K, value: ScreenPoint[K]) {
  change(draft => {
    const point = draft.s[selected.value]
    if (!point) return
    // Fill skipped tuple positions to keep JSON compact and unambiguous on round-trip.
    if (key >= 4) point[3] ??= '-'
    if (key === 5) point[4] ??= '-'
    point[key] = value
  })
}
function add() {
  if (!panel.value || !space.value) return
  const parsed = actorId.safeParse(idField.value)
  if (!parsed.success) { error.value = '角色 ID 使用 1～24 个字母、汉字、数字、下划线或连字符。'; return }
  const id = parsed.data
  const base = clone(takeSpace(panel.value))
  if (base[mode.value].some(point => point[0] === id)) { error.value = '这个 ID 已在当前点位图中。'; return }
  if (base[mode.value].length >= 44 || (mode.value === 's' && panel.value.cast.length >= 22
    && !panel.value.cast.some(item => item.spatialId === id))) {
    error.value = '已达到这张图的角色上限。'
    return
  }
  const other = base[mode.value === 's' ? 'w' : 's'].find(point => point[0] === id)
  if (mode.value === 'w') base.w.push([id, 50, 50, 0])
  else base.s.push([id, 50, 50])
  save(base, { id, name: roleField.value.trim() || (!other ? id : '') })
  selected.value = base[mode.value].length - 1
  error.value = ''
  idField.value = ''
  roleField.value = ''
}
function remove() {
  if (!entry.value || !panel.value) return
  const id = entry.value[0]
  const draft = clone(takeSpace(panel.value))
  draft[mode.value].splice(selected.value, 1)
  save(draft, undefined, id)
  selected.value = Math.max(0, selected.value - 1)
}
function camera(key: 0 | 1 | 2, value: number) {
  change(draft => { (draft.cam ??= [50, 100, 0])[key] = value })
}
function addRelation() {
  if (!from.value || !to.value || from.value === to.value) { error.value = '请选择两个不同的角色。'; return }
  if (!space.value || space.value.rel.length >= 44) return
  const next: SpaceRelation = [from.value, relationKind.value, to.value]
  if (space.value.rel.some(item => item.every((value, index) => value === next[index]))) {
    error.value = '这条互动已经存在。'
    return
  }
  change(draft => { draft.rel.push(next) })
  error.value = ''
}
</script>

<template>
  <div v-if="panel && space" class="spatial-editor">
    <nav class="spatial-panels" aria-label="本页分镜点位缩略图">
      <button v-for="(item, index) in panels" :key="item.id" :aria-pressed="panel.id === item.id"
        :aria-label="'查看第 ' + (index + 1) + ' 格点位'" @click="selectPanel(item.id)">
        <SpatialPlot :space="panel.id === item.id ? space : takeSpace(item)" :frame="item.points" mode="s"/>
        <span>第 {{ index + 1 }} 格</span>
      </button>
    </nav>
    <div class="button-row wrap">
      <button :aria-pressed="mode === 's'" @click="mode = 's'">屏幕画面</button>
      <button :aria-pressed="mode === 'w'" @click="mode = 'w'">世界平面</button>
      <button :disabled="!editor.history.length" @click="moving = undefined; editor.undo()">撤销点位编辑</button>
      <button :disabled="!editor.future.length" @click="moving = undefined; editor.redo()">重做点位编辑</button>
    </div>
    <div class="spatial-columns">
      <div class="spatial-controls">
        <SpatialPlot :key="panel.id + ':' + mode" :space="space" :frame="panel.points" :mode="mode" :selected="selected"
          interactive @select="selected = $event" @move="move" @drop="drop" @turn="turn" @cancel="moving = undefined"/>
        <p class="muted">{{ mode === 's' ? '屏幕左上为 (0,0)，X 向画面右，Y 向画面下。' :
          '房间平面图左上为 (0,0)，X 向右，Y 向下。朝向 0° 向上，顺时针增加。' }} 拖圆点移动，轻点转向。</p>
        <div class="button-row wrap">
          <button v-if="space.s.length || space.cam" @click="save(reverseShot(space))">镜头反打 180°</button>
          <button v-if="mode === 'w' && !space.cam" @click="camera(0, 50)">添加镜头</button>
          <button v-if="mode === 'w' && space.cam && space.s.length && space.w.length"
            @click="save(syncScreenFacing(space))">按镜头同步画面朝向</button>
        </div>
      </div>
      <div class="spatial-controls">
        <div v-if="mode === 'w' && space.cam" class="field-grid">
          <FormNumber label="镜头 X" :value="space.cam[0]" :minimum="0" :maximum="100" @change="camera(0, $event ?? 50)"/>
          <FormNumber label="镜头 Y" :value="space.cam[1]" :minimum="0" :maximum="100" @change="camera(1, $event ?? 100)"/>
          <FormNumber label="镜头朝向 °" :value="space.cam[2]" :minimum="0" :maximum="360" @change="camera(2, ($event ?? 0) % 360)"/>
        </div>
        <label v-if="space[mode].length" class="field"><span>选择角色点位</span>
          <select :value="selected" @change="selected = Number(read($event))">
            <option v-for="(point, index) in space[mode]" :key="index" :value="index">{{ point[0] }}
              {{ panel.cast.find(actor => actor.spatialId === point[0])?.role ?? '' }} · {{ index + 1 }}</option>
          </select>
        </label>
        <div v-if="entry" class="field-grid">
          <FormNumber label="点位 X" :value="entry[1]" :minimum="0" :maximum="100"
            @change="drop(selected, $event ?? 50, entry[2])"/>
          <FormNumber label="点位 Y" :value="entry[2]" :minimum="0" :maximum="100"
            @change="drop(selected, entry[1], $event ?? 50)"/>
          <FormNumber v-if="world" label="世界朝向 °" :value="world[3] ?? 0" :minimum="0" :maximum="360"
            @change="change(draft => { if (draft.w[selected]) draft.w[selected][3] = ($event ?? 0) % 360 })"/>
          <template v-if="screen">
            <label class="field"><span>画面朝向</span><select :value="screen[3] ?? '-'" @change="setScreen(3, read($event) as ScreenPoint[3])">
              <option v-for="(name, key) in facing" :key="key" :value="key">{{ name }}</option></select></label>
            <label class="field"><span>姿势</span><select :value="screen[4] ?? '-'" @change="setScreen(4, read($event) as ScreenPoint[4])">
              <option v-for="(name, key) in poses" :key="key" :value="key">{{ name }}</option></select></label>
            <label class="field"><span>画面层级</span><select :value="screen[5] ?? 0" @change="setScreen(5, Number(read($event)) as ScreenPoint[5])">
              <option v-for="(name, key) in depthNames" :key="key" :value="key">{{ name }}</option></select></label>
          </template>
          <button @click="remove">删除选中点位</button>
        </div>
        <form class="spatial-controls" @submit.prevent="add">
          <div class="field-grid">
            <label class="field"><span>新点位 ID</span><input v-model="idField" maxlength="24" required placeholder="例如 A"></label>
            <label v-if="mode === 's'" class="field"><span>角色名称</span><input v-model="roleField" maxlength="120" placeholder="可选，同名匹配角色库"></label>
          </div>
          <div><button type="submit">添加{{ mode === 's' ? '画面' : '世界' }}点位</button></div>
        </form>
      </div>
    </div>
    <p v-if="error" class="warning" role="alert">{{ error }}</p>
    <details class="inspector-section" :open="warnings.length > 0">
      <summary>角色互动与检查<span v-if="warnings.length"> · {{ warnings.length }} 项请人工检查</span></summary>
      <ul v-if="warnings.length" class="warning spatial-warnings" aria-label="点位警告">
        <li v-for="warning in warnings" :key="warning">{{ warning }}</li>
      </ul>
      <div v-if="space.rel.length" class="spatial-controls">
        <div v-for="([a, kind, b], index) in space.rel" :key="index" class="button-row wrap">
          <span>{{ a }} · {{ relations[kind] }} · {{ b }}</span>
          <button :aria-label="'移除第 ' + (index + 1) + ' 条关系'" @click="change(draft => draft.rel.splice(index, 1))">移除</button>
        </div>
      </div>
      <form v-if="ids.length >= 2" class="spatial-controls" @submit.prevent="addRelation">
        <div class="spatial-relation-fields">
          <label class="field"><span>角色</span><select v-model="from"><option value="">选角色</option>
            <option v-for="id in ids" :key="id">{{ id }}</option></select></label>
          <label class="field"><span>关系</span><select v-model="relationKind">
            <option v-for="(name, key) in relations" :key="key" :value="key">{{ name }}</option></select></label>
          <label class="field"><span>对象</span><select v-model="to"><option value="">选对象</option>
            <option v-for="id in ids" :key="id">{{ id }}</option></select></label>
        </div>
        <div><button type="submit">添加关系</button></div>
      </form>
    </details>
    <section class="spatial-controls" aria-label="实时角色提示词">
      <strong>实时角色提示词</strong>
      <p v-if="prompt?.positive" class="prompt-review">{{ prompt.positive }}</p>
      <p class="muted">画面点位编辑会更新角色的位置和朝向。分镜正文里的叙事描述可在「分镜」中调整。</p>
      <div v-for="(actor, index) in prompt?.characters" :key="index" class="prompt-review">
        <strong>{{ actor.spatialId ?? '角色 ' + (index + 1) }} · {{ Math.round(actor.center.x * 1000) / 10 }}, {{ Math.round(actor.center.y * 1000) / 10 }}</strong>
        <p>{{ actor.positive }}</p>
      </div>
    </section>
  </div>
  <p v-else class="muted">这页还没有分镜。</p>
</template>
