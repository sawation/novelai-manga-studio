<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { PhCornersOut, PhHand, PhMinus, PhPlus, PhSquaresFour } from '@phosphor-icons/vue'
import PageArtwork from './PageArtwork.vue'
import type { Bubble, Page } from '../core/model'
import { clone } from '../core/model'
import type { PreviewAssets } from '../core/previews'
import { bounds, clamp, dragCorner, moveQuad, resizeQuad, shapeIn, snap, type Point, type Quad } from '../core/PanelLayoutEngine'
import { dialogueLayout, toPixels } from '../core/DialogueEngine'
import { useMangaEditor } from '../stores/MangaEditor'

const props = defineProps<{
  page: Page; assets: PreviewAssets; mode: 'select' | 'draw' | 'crop' | 'hand'; preview: boolean;
  grid: boolean; guides: boolean;
}>()
const emit = defineEmits<{
  context: [event: { x: number; y: number }]
  mode: [mode: 'select' | 'draw' | 'crop' | 'hand']
  grid: []
}>()
const editor = useMangaEditor()
const stage = ref<HTMLDivElement>()
const paper = ref<SVGSVGElement>()
const viewport = ref({ width: 640, height: 700 })
const pan = ref<Point>({ x: 0, y: 0 })
const zoom = ref(1)
const space = ref(false)
const draft = shallowRef<Page>()
const drawn = ref<Quad>()
const active = computed(() => draft.value ?? props.page)
const initialScale = computed(() => {
  const padding = viewport.value.width < 520 ? 24 : 64
  return Math.max(0.02, Math.min((viewport.value.width - padding) / props.page.width,
    (viewport.value.height - padding) / props.page.height))
})
const scale = computed(() => initialScale.value * zoom.value)
const size = computed(() => ({ width: props.page.width * scale.value, height: props.page.height * scale.value }))
const handles = computed(() => active.value.panels.filter(panel => editor.selected.includes(panel.id)))
const currentBubble = computed(() => handles.value.find(panel => panel.id === editor.panel?.id)?.bubbles.find(bubble => bubble.id === editor.bubbleId))
const screenPoints = (points: Point[]) => points.map(({ x, y }) => (x * props.page.width) + ',' + (y * props.page.height)).join(' ')
const thumb = computed(() => 6 / scale.value)
const frameEdges = [{ a: 1, b: 2, type: 'resize-x', title: '调整分镜宽度' },
  { a: 2, b: 3, type: 'resize-y', title: '调整分镜高度' }]
const bleed = computed(() => props.page.bleed)
const margin = computed(() => props.page.margin)
let observer: ResizeObserver | undefined
const touch = new Map<number, Point>()
let pinch: { distance: number; focus: Point; zoom: number } | undefined
interface Gesture {
  id: number
  type: string
  start: Point
  screen: Point
  pan: Point
  page: Page
  panelId?: string
  bubbleId?: string
  corner?: number
  moved: boolean
}
let gesture: Gesture | undefined
let hold: ReturnType<typeof setTimeout> | undefined

function fit() { zoom.value = 1; pan.value = { x: 0, y: 0 } }
watch(() => [props.page.id, props.page.width, props.page.height], fit)
function globalDown(event: KeyboardEvent) {
  if (event.code === 'Space' && !/INPUT|SELECT|TEXTAREA|BUTTON/.test((event.target as Element)?.tagName ?? '')) {
    event.preventDefault()
    space.value = true
  }
}
function globalUp(event: KeyboardEvent) { if (event.code === 'Space') space.value = false }
function clearSpace() { space.value = false }
onMounted(() => {
  observer = new ResizeObserver(([entry]) => {
    if (entry) viewport.value = { width: entry.contentRect.width, height: entry.contentRect.height }
  })
  if (stage.value) observer.observe(stage.value)
  window.addEventListener('keydown', globalDown)
  window.addEventListener('keyup', globalUp)
  window.addEventListener('blur', clearSpace)
})
onUnmounted(() => {
  observer?.disconnect()
  clearTimeout(hold)
  window.removeEventListener('keydown', globalDown)
  window.removeEventListener('keyup', globalUp)
  window.removeEventListener('blur', clearSpace)
})
function relative(point: Point): Point {
  const rect = paper.value!.getBoundingClientRect()
  return { x: (point.x - rect.left) / rect.width, y: (point.y - rect.top) / rect.height }
}
function stageCenter(): Point {
  const rect = stage.value!.getBoundingClientRect()
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
}
function keepAt(focus: Point, screen: Point, value: number) {
  const center = stageCenter()
  zoom.value = clamp(value, 0.35, 5)
  pan.value = {
    x: screen.x - center.x - (focus.x - 0.5) * size.value.width,
    y: screen.y - center.y - (focus.y - 0.5) * size.value.height,
  }
}
function zoomTo(value: number, screen = stageCenter()) { keepAt(relative(screen), screen, value) }
function wheel(event: WheelEvent) {
  if (event.ctrlKey || event.metaKey) {
    zoomTo(zoom.value * Math.exp(-event.deltaY * 0.002), { x: event.clientX, y: event.clientY })
  } else {
    pan.value = { x: pan.value.x - event.deltaX, y: pan.value.y - event.deltaY }
  }
}
function metrics() {
  const [a, b] = [...touch.values()]
  if (!a || !b) return
  return { center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, distance: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)) }
}
function begin(event: PointerEvent) {
  if (event.button !== 0 && event.button !== 1) return
  const screen = { x: event.clientX, y: event.clientY }
  if (event.pointerType === 'touch') {
    touch.set(event.pointerId, screen)
    if (touch.size > 1) {
      clearTimeout(hold)
      gesture = undefined
      draft.value = undefined
      drawn.value = undefined
      const metric = metrics()!
      pinch = { distance: metric.distance, focus: relative(metric.center), zoom: zoom.value }
      stage.value?.setPointerCapture(event.pointerId)
      return
    }
  }
  if (pinch) return
  const target = (event.target as Element).closest<SVGElement>('[data-panel]')
  const panelId = target?.dataset.panel
  const bubbleId = target?.dataset.bubble
  const start = relative(screen)
  const onPaper = start.x >= 0 && start.x <= 1 && start.y >= 0 && start.y <= 1
  const navigating = space.value || event.button === 1 || props.mode === 'hand' || props.preview
  let type = 'pan'
  if (!navigating && props.mode === 'draw' && onPaper) type = 'draw'
  else if (!navigating && panelId) {
    if (!editor.selected.includes(panelId) || bubbleId || editor.bubbleId || event.shiftKey) {
      editor.select(panelId, event.shiftKey && !bubbleId, bubbleId)
    }
    type = target?.dataset.handle ?? (bubbleId ? 'bubble' : props.mode === 'crop' ? 'crop' : 'panel')
  } else if (!navigating) editor.select('')
  gesture = {
    id: event.pointerId, type, start, screen, pan: pan.value, panelId, bubbleId,
    corner: target?.dataset.corner === undefined ? undefined : Number(target.dataset.corner),
    page: props.page, moved: false,
  }
  stage.value?.setPointerCapture(event.pointerId)
  if (event.pointerType === 'touch' && panelId && !navigating && type !== 'draw') {
    hold = setTimeout(() => {
      gesture = undefined
      emit('context', screen)
    }, 550)
  }
}

function drag(event: PointerEvent) {
  const screen = { x: event.clientX, y: event.clientY }
  if (touch.has(event.pointerId)) touch.set(event.pointerId, screen)
  if (pinch) {
    const metric = metrics()
    if (metric) keepAt(pinch.focus, metric.center, pinch.zoom * metric.distance / pinch.distance)
    return
  }
  const g = gesture
  if (!g || event.pointerId !== g.id) return
  const dx = screen.x - g.screen.x
  const dy = screen.y - g.screen.y
  if (!g.moved && Math.hypot(dx, dy) < 3) return
  g.moved = true
  clearTimeout(hold)
  if (g.type === 'pan') {
    pan.value = { x: g.pan.x + dx, y: g.pan.y + dy }
    return
  }
  const delta = { x: dx / size.value.width, y: dy / size.value.height }
  const grid = props.grid && !event.altKey ? 0.02 : 0
  const position = relative(screen)
  if (g.type === 'draw') {
    const left = clamp(snap(Math.min(g.start.x, position.x), grid))
    const top = clamp(snap(Math.min(g.start.y, position.y), grid))
    const right = clamp(snap(Math.max(g.start.x, position.x), grid))
    const bottom = clamp(snap(Math.max(g.start.y, position.y), grid))
    drawn.value = right - left >= 0.025 && bottom - top >= 0.025
      ? shapeIn({ x: left, y: top, width: right - left, height: bottom - top }) : undefined
    return
  }
  const page = clone(g.page)
  const panel = page.panels.find(item => item.id === g.panelId)
  if (!panel) return
  if (g.type === 'corner' && g.corner !== undefined) {
    const original = panel.points[g.corner]!
    panel.points = dragCorner(panel.points, g.corner, { x: original.x + delta.x, y: original.y + delta.y }, grid)
  } else if (g.type === 'resize-x' || g.type === 'resize-y') {
    const frame = bounds(panel.points)
    const axis = g.type === 'resize-x' ? 'width' : 'height'
    const change = g.type === 'resize-x' ? delta.x : delta.y
    const edge = g.type === 'resize-x' ? frame.x : frame.y
    panel.points = resizeQuad(panel.points, { ...frame, [axis]: snap(edge + frame[axis] + change, grid) - edge })
  } else if (g.type === 'panel') {
    const selected = page.panels.filter(item => editor.selected.includes(item.id))
    if (!selected.length) return
    const group = bounds(selected.flatMap(item => item.points))
    const shift = {
      x: clamp(snap(group.x + delta.x, grid) - group.x, -group.x, 1 - group.width - group.x),
      y: clamp(snap(group.y + delta.y, grid) - group.y, -group.y, 1 - group.height - group.y),
    }
    for (const item of selected) item.points = moveQuad(item.points, shift)
  } else if (g.type === 'crop') {
    const frame = bounds(panel.points)
    panel.crop.x = clamp(panel.crop.x + delta.x / frame.width, -2, 2)
    panel.crop.y = clamp(panel.crop.y + delta.y / frame.height, -2, 2)
  } else {
    const bubble = panel.bubbles.find(item => item.id === g.bubbleId)
    if (!bubble) return
    editBubble(bubble, g.type, delta, grid)
  }
  draft.value = page
}
function editBubble(bubble: Bubble, action: string, delta: Point, grid: number) {
  const area = bubble.area
  if (action === 'tail') {
    bubble.tail = { x: clamp(bubble.tail.x + delta.x), y: clamp(bubble.tail.y + delta.y) }
  } else if (action === 'resize-bubble') {
    area.width = clamp(snap(area.width + delta.x, grid), 0.025, 1 - area.x)
    area.height = clamp(snap(area.height + delta.y, grid), 0.025, 1 - area.y)
  } else {
    const x = clamp(snap(area.x + delta.x, grid), 0, 1 - area.width)
    const y = clamp(snap(area.y + delta.y, grid), 0, 1 - area.height)
    bubble.tail = { x: clamp(bubble.tail.x + x - area.x), y: clamp(bubble.tail.y + y - area.y) }
    area.x = x
    area.y = y
  }
}
function end(event: PointerEvent, cancelled = false) {
  touch.delete(event.pointerId)
  if (touch.size === 0) pinch = undefined
  if (gesture?.id !== event.pointerId) return
  clearTimeout(hold)
  if (!cancelled) {
    if (drawn.value) {
      editor.addPanel(drawn.value)
      emit('mode', 'select')
    }
    const updated = draft.value
    const edit = gesture
    if (updated && edit && updated.id === editor.page?.id) editor.changePage(page => {
      for (const panel of page.panels) {
        const next = updated.panels.find(item => item.id === panel.id)
        if (!next) continue
        if (edit.type === 'panel' && editor.selected.includes(panel.id)) panel.points = next.points
        if (panel.id !== edit.panelId) continue
        if (edit.type === 'corner' || edit.type === 'resize-x' || edit.type === 'resize-y') panel.points = next.points
        if (edit.type === 'crop') {
          panel.crop.x = next.crop.x
          panel.crop.y = next.crop.y
        }
        if (edit.bubbleId) {
          const current = panel.bubbles.find(bubble => bubble.id === edit.bubbleId)
          const changed = next.bubbles.find(bubble => bubble.id === edit.bubbleId)
          if (current && changed) {
            current.area = changed.area
            current.tail = changed.tail
          }
        }
      }
    })
  }
  gesture = undefined
  draft.value = undefined
  drawn.value = undefined
}
function context(event: MouseEvent) {
  if (props.preview) return
  const target = (event.target as Element).closest<SVGElement>('[data-panel]')
  if (target?.dataset.panel) editor.select(target.dataset.panel, false, target.dataset.bubble)
  emit('context', { x: event.clientX, y: event.clientY })
}
</script>

<template>
  <main class="canvas-zone" aria-label="漫画编辑画布">
    <div ref="stage" class="stage" :class="{ grabbing: mode === 'hand' || space, drawing: mode === 'draw' }"
      data-testid="stage" @pointerdown="begin" @pointermove="drag" @pointerup="end($event)"
      @pointercancel="end($event, true)" @wheel.prevent="wheel" @contextmenu.prevent="context">
      <svg ref="paper" class="paper" xmlns="http://www.w3.org/2000/svg" :viewBox="'0 0 ' + page.width + ' ' + page.height"
        :width="size.width" :height="size.height"
        :style="{ left: 'calc(50% + ' + pan.x + 'px)', top: 'calc(50% + ' + pan.y + 'px)' }"
        aria-label="漫画页面" data-testid="paper">
        <PageArtwork :page="active" :assets="assets" prefix="stage" :editing="!preview"/>
        <g v-if="!preview" pointer-events="none">
          <defs><pattern id="stage-grid" patternUnits="userSpaceOnUse" :width="page.width * 0.02" :height="page.height * 0.02">
            <path :d="'M ' + (page.width * .02) + ' 0 H 0 V ' + (page.height * .02)" fill="none" stroke="#7959df"
              opacity=".38" vector-effect="non-scaling-stroke"/>
          </pattern></defs>
          <rect v-if="grid" :width="page.width" :height="page.height" fill="url(#stage-grid)"/>
          <g v-if="guides" fill="none" stroke-dasharray="5 4" stroke-width="1">
            <rect :x="page.width * margin" :y="page.height * margin" :width="page.width * (1 - 2 * margin)"
              :height="page.height * (1 - 2 * margin)" stroke="#805ef3" vector-effect="non-scaling-stroke"/>
            <rect :x="page.width * bleed" :y="page.height * bleed" :width="page.width * (1 - 2 * bleed)"
              :height="page.height * (1 - 2 * bleed)" stroke="#ed7790" vector-effect="non-scaling-stroke"/>
          </g>
          <g v-for="(panel, index) in active.panels" :key="panel.id">
            <template v-if="!panel.activeId && !panel.bubbles.length">
              <text :x="(bounds(panel.points).x + bounds(panel.points).width / 2) * page.width"
                :y="(bounds(panel.points).y + bounds(panel.points).height / 2) * page.height"
                text-anchor="middle" dominant-baseline="central" :font-size="page.width * 0.026" fill="#c5bfd1">{{ index + 1 }}</text>
            </template>
          </g>
          <g v-for="panel in handles" :key="panel.id">
            <polygon :points="screenPoints(panel.points)" fill="none" stroke="#7959ed" stroke-width="2"
              vector-effect="non-scaling-stroke"/>
            <circle v-for="(point, index) in panel.points" v-show="!currentBubble && mode === 'select'"
              :key="index" :cx="point.x * page.width" :cy="point.y * page.height"
              :r="thumb * 1.7" fill="transparent" :data-panel="panel.id" data-handle="corner" :data-corner="index"
              class="corner-target" :aria-label="'顶点 ' + (index + 1)" pointer-events="all"/>
            <template v-if="!currentBubble && mode === 'select' && panel.id === editor.panel?.id">
              <circle v-for="edge in frameEdges"
                :key="edge.type" :cx="(panel.points[edge.a]!.x + panel.points[edge.b]!.x) * page.width / 2"
                :cy="(panel.points[edge.a]!.y + panel.points[edge.b]!.y) * page.height / 2" :r="thumb * .59"
                fill="#7959ed" stroke="#fff" stroke-width="2" vector-effect="non-scaling-stroke"/>
              <circle v-for="edge in frameEdges"
                :key="'hit-' + edge.type" :cx="(panel.points[edge.a]!.x + panel.points[edge.b]!.x) * page.width / 2"
                :cy="(panel.points[edge.a]!.y + panel.points[edge.b]!.y) * page.height / 2" :r="thumb * 1.7"
                fill="transparent" :data-panel="panel.id" :data-handle="edge.type" :aria-label="edge.title"
                class="corner-target" pointer-events="all"/>
            </template>
            <circle v-for="(point, index) in panel.points" v-show="!currentBubble && mode === 'select'"
              :key="'visible-' + index" :cx="point.x * page.width" :cy="point.y * page.height"
              :r="thumb * .68" fill="#fff" stroke="#7959ed" stroke-width="2" vector-effect="non-scaling-stroke"/>
          </g>
          <g v-if="currentBubble && editor.panel">
            <rect v-bind="toPixels(currentBubble.area, page)" rx="2" fill="none"
              :stroke="dialogueLayout(currentBubble, page).overflow ? '#e95b76' : '#7959ed'"
              stroke-dasharray="4 3" vector-effect="non-scaling-stroke"/>
            <circle :cx="(currentBubble.area.x + currentBubble.area.width) * page.width"
              :cy="(currentBubble.area.y + currentBubble.area.height) * page.height" :r="thumb"
              fill="#7959ed" stroke="#fff" vector-effect="non-scaling-stroke"
              :data-panel="editor.panel.id" :data-bubble="currentBubble.id" data-handle="resize-bubble"
              aria-label="缩放气泡" class="corner-target" pointer-events="all"/>
            <circle v-if="currentBubble.tailOn && ['dialogue','shout','thought'].includes(currentBubble.kind)"
              :cx="currentBubble.tail.x * page.width" :cy="currentBubble.tail.y * page.height" :r="thumb"
              fill="#fff" stroke="#7959ed" vector-effect="non-scaling-stroke" :data-panel="editor.panel.id"
              :data-bubble="currentBubble.id" data-handle="tail" aria-label="移动气泡尾尖" class="corner-target" pointer-events="all"/>
          </g>
          <polygon v-if="drawn" :points="screenPoints(drawn)" fill="#7959ed22" stroke="#7959ed"
            stroke-dasharray="4 3" vector-effect="non-scaling-stroke"/>
        </g>
      </svg>
    </div>
    <div class="canvas-status">
      <span>{{ page.width }} × {{ page.height }} px</span>
      <span v-if="mode === 'draw'">拖动画布绘制分镜</span><span v-else-if="mode === 'crop'">拖动分镜内图片</span>
      <div class="canvas-controls">
        <button class="icon-button" title="吸附网格" aria-label="吸附网格" :aria-pressed="grid" @click="emit('grid')"><PhSquaresFour/></button>
        <button class="icon-button" title="平移画布" aria-label="平移画布" :aria-pressed="mode === 'hand'" @click="emit('mode', mode === 'hand' ? 'select' : 'hand')"><PhHand/></button>
        <button class="icon-button" aria-label="缩小画布" @click="zoomTo(zoom / 1.2)"><PhMinus/></button>
        <output>{{ Math.round(zoom * 100) }}%</output>
        <button class="icon-button" aria-label="放大画布" @click="zoomTo(zoom * 1.2)"><PhPlus/></button>
        <button class="icon-button" aria-label="适应画布" @click="fit"><PhCornersOut/></button>
      </div>
    </div>
  </main>
</template>
