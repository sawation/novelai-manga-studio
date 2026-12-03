<script setup lang="ts">
import { computed, ref } from 'vue'
import { bounds, clamp, type Point } from '../core/PanelLayoutEngine'
import { depthNames, facing, validPercent, vector, type Space } from '../core/SpatialLayout'

const props = defineProps<{
  space: Space; mode: 'w' | 's'; frame: Point[]; interactive?: boolean; selected?: number
}>()
const emit = defineEmits<{ select: [index: number]; move: [index: number, x: number, y: number];
  drop: [index: number, x: number, y: number]; turn: [index: number]; cancel: [] }>()
const svg = ref<SVGSVGElement>()
let drag: { pointer: number; index: number; x: number; y: number; moved: boolean } | undefined
const colors = ['#764ddb', '#236fa5', '#ad3b68', '#317556', '#a15a11', '#5348a3']
const frame = computed(() => {
  if (props.mode === 'w') return '0,0 100,0 100,100 0,100'
  const box = bounds(props.frame)
  return props.frame.map(p => (p.x - box.x) * 100 / box.width + ',' + (p.y - box.y) * 100 / box.height).join(' ')
})
const actors = computed(() => props.mode === 'w'
  ? props.space.w.map(([id, x, y, angle], i) => ({ id, x, y, direction: angle, i,
    label: angle === undefined ? '未指定' : Math.round(angle) + '°', layer: undefined }))
  : props.space.s.map(([id, x, y, face, , depth], i) => ({ id, x, y, direction: face === 'l' ? 270 : face === 'r' ? 90 : undefined, i,
    label: facing[face ?? '-'], layer: depth, marker: face === 'f' ? '⊙' : face === 'b' ? '⊗' : undefined }))
    .sort((a, b) => (a.layer ?? 0) - (b.layer ?? 0)))
const links = computed(() => !props.interactive ? [] : props.space.rel.flatMap(([id, kind, other]) => {
  if ((props.mode === 'w' && (kind === 'screen-left' || kind === 'in-front'))
    || (props.mode === 's' && (kind === 'actor-left' || kind === 'faces'))) return []
  const a = actors.value.find(item => item.id === id)
  const b = actors.value.find(item => item.id === other)
  return a && b ? [{ a, b }] : []
}))
function position(event: PointerEvent) {
  const matrix = svg.value?.getScreenCTM()
  return matrix ? new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse()) : null
}
function down(event: PointerEvent, index: number) {
  if (!props.interactive || drag || event.button !== 0 || !svg.value) return
  const at = position(event)
  if (!at) return
  drag = { pointer: event.pointerId, index, x: at.x, y: at.y, moved: false }
  emit('select', index)
  svg.value.setPointerCapture(event.pointerId)
}
function update(event: PointerEvent) {
  const at = position(event)
  if (!drag || event.pointerId !== drag.pointer || !at) return
  if (!drag.moved && Math.hypot(at.x - drag.x, at.y - drag.y) < 1.2) return
  drag.moved = true
  emit('move', drag.index, at.x, at.y)
}
function end(event: PointerEvent, cancelled: boolean) {
  if (!drag || event.pointerId !== drag.pointer) return
  const detail = drag
  const at = position(event)
  drag = undefined
  if (cancelled || !at) emit('cancel')
  else if (detail.moved || Math.hypot(at.x - detail.x, at.y - detail.y) >= 1.2)
    emit('drop', detail.index, at.x, at.y)
  else emit('turn', detail.index)
}
function arrow(angle: number, size = 9) {
  const v = vector(angle)
  const x = v.x * size, y = v.y * size
  return 'M 0 0 L ' + x + ' ' + y + ' M ' + (x - v.x * 3 - v.y * 2) + ' ' + (y - v.y * 3 + v.x * 2)
    + ' L ' + x + ' ' + y + ' L ' + (x - v.x * 3 + v.y * 2) + ' ' + (y - v.y * 3 - v.x * 2)
}
</script>

<template>
  <svg ref="svg" viewBox="-5 -5 110 110" class="spatial-plot" :class="{ 'spatial-interactive': interactive }"
    :aria-label="mode === 'w' ? '世界平面点位图' : '镜头画面点位图'" :data-testid="interactive ? 'spatial-plot' : undefined"
    @pointermove="update" @pointerup="end($event, false)" @pointercancel="end($event, true)" @lostpointercapture="end($event, true)">
    <polygon :points="frame" class="spatial-frame"/>
    <g v-if="interactive" class="spatial-grid" aria-hidden="true">
      <path d="M25 0V100 M50 0V100 M75 0V100 M0 25H100 M0 50H100 M0 75H100"/>
      <path class="spatial-axes" d="M0 11V0H11"/>
      <text x="12" y="5">X</text><text x="2" y="14">Y</text>
    </g>
    <line v-for="({ a, b }, index) in links" :key="index" class="spatial-relation"
      :x1="clamp(a.x, 0, 100)" :y1="clamp(a.y, 0, 100)" :x2="clamp(b.x, 0, 100)" :y2="clamp(b.y, 0, 100)"/>
    <g v-if="mode === 'w' && space.cam" :transform="'translate(' + clamp(space.cam[0], 0, 100) + ' ' + clamp(space.cam[1], 0, 100) + ')'"
      class="spatial-camera">
      <path :d="arrow(space.cam[2], 14)"/><rect x="-3" y="-2.5" width="6" height="5" rx="1"/>
      <text v-if="interactive" x="4" y="5">镜头</text>
    </g>
    <g v-for="actor in actors" :key="actor.i"
      :transform="'translate(' + clamp(actor.x, 0, 100) + ' ' + clamp(actor.y, 0, 100) + ')'"
      :style="{ color: colors[actor.i % colors.length] }" :role="interactive ? 'button' : undefined"
      :tabindex="interactive ? 0 : undefined" :data-actor="interactive ? actor.id : undefined"
      :aria-label="interactive ? actor.id + ' ' + actor.label + (actor.layer === undefined ? '' : ' ' + depthNames[actor.layer]) : undefined"
      :class="{ 'spatial-outside': !validPercent(actor.x) || !validPercent(actor.y) }"
      @pointerdown="down($event, actor.i)" @keydown.enter.prevent="interactive && emit('turn', actor.i)"
      @keydown.space.prevent="interactive && emit('turn', actor.i)">
      <circle v-if="interactive" r="7" fill="transparent"/>
      <circle :r="actor.layer === 1 ? 3.8 : actor.layer === -1 ? 2.4 : 3.1" class="spatial-dot"
        :class="{ 'spatial-selected': interactive && selected === actor.i }"/>
      <path v-if="actor.direction !== undefined" :d="arrow(actor.direction)" class="spatial-arrow"/>
      <text v-if="'marker' in actor && actor.marker" x="0" y="1.55" class="spatial-marker">{{ actor.marker }}</text>
      <text :text-anchor="actor.x > 78 ? 'end' : 'start'" :x="actor.x > 78 ? -4 : 4" :y="actor.y < 12 ? 7 : -3"
        class="spatial-id">{{ actor.id }}</text>
    </g>
  </svg>
</template>
