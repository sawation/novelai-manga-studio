<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { clamp, type Point, type Rect } from '../core/PanelLayoutEngine'
import { drawTransformedSelection, editingSize, identityTransform, paintRectangle, pointerPosition, refineMask, selectionBounds, surface,
  type SelectionTransform } from '../core/Inpaint'
import type { GenerationSettings } from '../core/model'
import FormNumber from './FormNumber.vue'

const props = defineProps<{
  src: string; width: number; height: number; disabled: boolean; legacy?: GenerationSettings['mask']
}>()
const emit = defineEmits<{ mask: []; error: [message: string] }>()
const size = editingSize(props)
const image = ref<HTMLImageElement>()
const overlay = ref<HTMLCanvasElement>()
const bitmap = shallowRef<ReturnType<typeof surface>>()
const bounds = shallowRef<Rect>()
const transform = ref(identityTransform())
const tools = { brush: '画笔', eraser: '橡皮擦', rectangle: '矩形', lasso: '自由套索', transform: '平移人物' } as const
type Tool = keyof typeof tools
const tool = ref<Tool>('brush')
const brush = ref(28)
const radius = ref(8)
const angle = ref(0)
const moving = computed(() => tool.value === 'transform' && !!bounds.value)
const center = computed(() => {
  const area = bounds.value
  return area ? { x: (area.x + area.width / 2) / size.width, y: (area.y + area.height / 2) / size.height } : { x: .5, y: .5 }
})
let drag: { id: number; points: Point[] } | undefined
const pointers = new Map<number, Point>()
let gesture: { midpoint: Point; distance: number; angle: number; initial: SelectionTransform } | undefined
let layers: { base: HTMLCanvasElement; object: HTMLCanvasElement } | undefined

onMounted(() => {
  bitmap.value = surface(size.width, size.height)
  if (props.legacy) {
    paintRectangle(bitmap.value.context, props.legacy, size)
    changed()
  }
})
watch(tool, render)
watch(transform, render)

function point(event: PointerEvent) {
  const position = pointerPosition(overlay.value!.getBoundingClientRect(), event.clientX, event.clientY)
  return { x: position.x * size.width, y: position.y * size.height }
}
function metrics() {
  const [a, b] = [...pointers.values()]
  if (!a) return
  if (!b) return { midpoint: a, distance: 0, angle: 0 }
  return {
    midpoint: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    distance: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)), angle: Math.atan2(b.y - a.y, b.x - a.x),
  }
}
function startGesture() {
  const metric = metrics()
  gesture = metric && { ...metric, initial: { ...transform.value } }
}
function begin(event: PointerEvent) {
  if (props.disabled || !bitmap.value || event.button !== 0) return
  if (tool.value === 'transform' ? !bounds.value || pointers.size >= 2 : !!drag) return
  overlay.value?.setPointerCapture(event.pointerId)
  const at = point(event)
  if (tool.value === 'transform') {
    pointers.set(event.pointerId, at)
    startGesture()
    return
  }
  drag = { id: event.pointerId, points: [at] }
  if (tool.value === 'brush' || tool.value === 'eraser') stroke(at, at)
  render()
}
function update(event: PointerEvent) {
  if (pointers.has(event.pointerId) && gesture) {
    pointers.set(event.pointerId, point(event))
    const now = metrics()!
    const initial = gesture.initial
    const rotation = initial.angle + (now.angle - gesture.angle) * 180 / Math.PI
    transform.value = {
      ...initial,
      x: clamp(initial.x + (now.midpoint.x - gesture.midpoint.x) / size.width, -1, 1),
      y: clamp(initial.y + (now.midpoint.y - gesture.midpoint.y) / size.height, -1, 1),
      angle: gesture.distance ? ((rotation % 360 + 540) % 360) - 180 : initial.angle,
      scale: gesture.distance ? clamp(initial.scale * now.distance / gesture.distance, .1, 4) : initial.scale,
    }
    return
  }
  if (drag?.id !== event.pointerId) return
  const at = point(event)
  if (tool.value === 'brush' || tool.value === 'eraser') {
    stroke(drag.points[0]!, at)
    drag.points = [at]
  } else if (tool.value === 'rectangle') {
    drag.points[1] = at
  } else {
    drag.points.push(at)
  }
  render()
}
function end(event: PointerEvent, commit: boolean) {
  if (pointers.has(event.pointerId)) {
    if (commit) update(event)
    pointers.delete(event.pointerId)
    startGesture()
    return
  }
  if (drag?.id !== event.pointerId || !bitmap.value) return
  if (commit) {
    update(event)
    if (tool.value === 'rectangle' || tool.value === 'lasso') trace(bitmap.value.context)
  }
  drag = undefined
  changed()
}

function stroke(from: Point, to: Point) {
  const context = bitmap.value!.context
  context.save()
  if (tool.value === 'eraser') context.globalCompositeOperation = 'destination-out'
  context.fillStyle = context.strokeStyle = '#fff'
  context.lineWidth = brush.value
  context.lineCap = 'round'
  context.beginPath()
  if (from.x === to.x && from.y === to.y) {
    context.arc(to.x, to.y, brush.value / 2, 0, Math.PI * 2)
    context.fill()
  } else {
    context.moveTo(from.x, from.y)
    context.lineTo(to.x, to.y)
    context.stroke()
  }
  context.restore()
}
function trace(context: CanvasRenderingContext2D) {
  const list = drag?.points ?? []
  const a = list[0]
  const b = list.at(-1)
  if (!a || !b) return
  if (tool.value === 'rectangle') {
    paintRectangle(context, { x: Math.min(a.x, b.x) / size.width, y: Math.min(a.y, b.y) / size.height,
      width: Math.abs(a.x - b.x) / size.width, height: Math.abs(a.y - b.y) / size.height, rotation: angle.value }, size)
  } else if (list.length >= 3) {
    context.beginPath()
    context.moveTo(a.x, a.y)
    for (const item of list.slice(1)) context.lineTo(item.x, item.y)
    context.closePath()
    context.fillStyle = '#fff'
    context.fill()
  }
}

function changed() {
  if (!bitmap.value) return
  bounds.value = selectionBounds(bitmap.value.context)
  layers = undefined
  transform.value = identityTransform()
  render()
  emit('mask')
}
function maskAction(action: 'grow' | 'shrink' | 'invert' | 'clear') {
  if (!bitmap.value) return
  if (tool.value === 'transform') tool.value = 'brush'
  const context = bitmap.value.context
  if (action === 'clear') context.clearRect(0, 0, size.width, size.height)
  else refineMask(context, action, radius.value)
  changed()
}
function finishTouchControl(event: TouchEvent, action: () => void) {
  const touch = event.changedTouches[0]
  const button = event.currentTarget as HTMLButtonElement
  if (!touch || event.touches.length || button.disabled
    || !button.contains(document.elementFromPoint(touch.clientX, touch.clientY))) return
  event.preventDefault()
  action()
}
function toggleFlip() { transform.value = { ...transform.value, flip: !transform.value.flip } }

function chooseTool(value: Tool) {
  if (value === 'transform' && !bounds.value) {
    emit('error', '先用套索或矩形选中人物，再平移。')
    return
  }
  tool.value = value
}
function prepareLayers() {
  const base = surface(size.width, size.height)
  const object = surface(size.width, size.height)
  for (const layer of [base, object]) layer.context.drawImage(image.value!, 0, 0, size.width, size.height)
  base.context.globalCompositeOperation = 'destination-out'
  object.context.globalCompositeOperation = 'destination-in'
  for (const layer of [base, object]) layer.context.drawImage(bitmap.value!.canvas, 0, 0)
  return { base: base.canvas, object: object.canvas }
}
function render() {
  const context = overlay.value?.getContext('2d')
  if (!context || !bitmap.value) return
  context.clearRect(0, 0, size.width, size.height)
  if (moving.value && image.value?.naturalWidth) {
    layers ??= prepareLayers()
    context.drawImage(layers.base, 0, 0)
    drawTransformedSelection(context, layers.object, size, center.value, transform.value)
  } else {
    context.drawImage(bitmap.value.canvas, 0, 0)
    if (tool.value === 'rectangle' || tool.value === 'lasso') trace(context)
    context.save()
    context.globalCompositeOperation = 'source-in'
    context.fillStyle = '#7c54ee'
    context.fillRect(0, 0, size.width, size.height)
    context.restore()
  }
}

defineExpose({
  maskCanvas: () => bounds.value ? bitmap.value?.canvas : undefined,
  displayRect: () => overlay.value?.getBoundingClientRect().toJSON(),
  selection: () => ({ center: center.value, transform: { ...transform.value } }),
})
</script>

<template>
  <div class="inpaint-edit-tools">
    <div class="button-row wrap" aria-label="选区工具">
      <button v-for="(label, value) in tools" :key="value" :aria-pressed="tool === value" :disabled="disabled"
        @click="chooseTool(value)" @touchend="finishTouchControl($event, () => chooseTool(value))">{{ label }}</button>
    </div>
    <div class="inpaint-surface" :style="{ aspectRatio: width + ' / ' + height, '--edit-ratio': width / height }">
      <img v-show="!moving" ref="image" :src="src" alt="局部重绘底图" draggable="false" @load="render">
      <canvas ref="overlay" :width="size.width" :height="size.height" :class="{ 'mask-overlay': !moving }"
        aria-label="局部重绘选区画布" data-testid="inpaint-mask"
        @pointerdown="begin" @pointermove="update" @pointerup="end($event, true)"
        @pointercancel="end($event, false)" @lostpointercapture="end($event, false)"/>
    </div>
    <template v-if="moving">
      <p class="muted">单指拖动平移。双指可同时旋转、缩放和平移。棋盘格表示透明空洞。</p>
      <div class="field-grid">
        <FormNumber label="水平平移 %" :value="Math.round(transform.x * 1000) / 10" :minimum="-100" :maximum="100"
          :disabled="disabled" @change="transform = { ...transform, x: ($event ?? 0) / 100 }"/>
        <FormNumber label="垂直平移 %" :value="Math.round(transform.y * 1000) / 10" :minimum="-100" :maximum="100"
          :disabled="disabled" @change="transform = { ...transform, y: ($event ?? 0) / 100 }"/>
        <FormNumber label="人物旋转 °" :value="Math.round(transform.angle * 10) / 10" :minimum="-180" :maximum="180"
          :disabled="disabled" @change="transform = { ...transform, angle: $event ?? 0 }"/>
        <FormNumber label="人物缩放倍率" :value="Math.round(transform.scale * 100) / 100" :minimum=".1" :maximum="4"
          :disabled="disabled" @change="transform = { ...transform, scale: $event ?? 1 }"/>
      </div>
      <div class="button-row wrap">
        <button :disabled="disabled" :aria-pressed="transform.flip" @click="toggleFlip"
          @touchend="finishTouchControl($event, toggleFlip)">水平翻转</button>
        <button :disabled="disabled" @click="transform = identityTransform()">重置变换</button>
      </div>
    </template>
    <div v-else class="field-grid">
      <FormNumber v-if="tool === 'rectangle'" label="矩形蒙版旋转 °" :value="angle" :minimum="-180" :maximum="180" :disabled="disabled"
        @change="angle = $event ?? 0"/>
      <FormNumber v-else label="画笔直径 px" :value="brush" :minimum="2" :maximum="220" :disabled="disabled" @change="brush = $event ?? 28"/>
      <FormNumber label="调整半径 px" :value="radius" :minimum="1" :maximum="32" integer :disabled="disabled" @change="radius = $event ?? 8"/>
    </div>
    <div class="button-row wrap">
      <button v-for="(label, action) in { grow: '扩大', shrink: '缩小', invert: '反选', clear: '清空' }"
        :key="action" :disabled="disabled || (!bounds && action !== 'invert')" @click="maskAction(action)">{{ label }}</button>
    </div>
  </div>
</template>
