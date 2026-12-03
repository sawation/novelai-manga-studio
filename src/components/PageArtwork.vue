<script setup lang="ts">
import { computed } from 'vue'
import { bounds } from '../core/PanelLayoutEngine'
import { bubbleGeometry, dialogueLayout, mangaFonts, toPixels } from '../core/DialogueEngine'
import type { Page } from '../core/model'
import type { PreviewAssets } from '../core/previews'

const props = defineProps<{ page: Page; assets: PreviewAssets; prefix: string; editing?: boolean }>()
const frames = computed(() => [...props.page.panels].sort((a, b) => a.layer - b.layer).map(panel => {
  const rect = toPixels(bounds(panel.points), props.page)
  const candidate = panel.candidates.find(item => item.id === panel.activeId)
  const asset = candidate && props.assets[candidate.assetId]
  const crop = panel.crop
  const center = { x: rect.x + rect.width * (0.5 + crop.x), y: rect.y + rect.height * (0.5 + crop.y) }
  const ratio = asset ? Math.max(rect.width / asset.width, rect.height / asset.height) * crop.zoom : 1
  const width = (asset?.width ?? 0) * ratio
  const height = (asset?.height ?? 0) * ratio
  const points = panel.points.map(point => [point.x * props.page.width, point.y * props.page.height].join(',')).join(' ')
  return {
    panel, rect, asset, points, center, width, height,
    clip: props.prefix + '-clip-' + panel.id,
    filter: props.prefix + '-light-' + panel.id,
    transform: 'translate(' + center.x + ' ' + center.y + ') rotate(' + crop.rotation + ') scale('
      + (crop.flipX ? -1 : 1) + ' ' + (crop.flipY ? -1 : 1) + ')',
  }
}))
const bubbles = computed(() => props.page.panels.flatMap(panel => panel.bubbles.map(bubble => ({ panel, bubble })))
  .sort((a, b) => a.bubble.layer - b.bubble.layer)
  .map(({ panel, bubble }) => ({ panel, bubble, geo: bubbleGeometry(bubble, props.page), text: dialogueLayout(bubble, props.page) })))
const stroke = computed(() => Math.max(2, props.page.width * 0.0018))
</script>

<template>
  <g>
    <defs>
      <clipPath v-for="frame in frames" :id="frame.clip" :key="frame.clip"><polygon :points="frame.points"/></clipPath>
      <filter v-for="frame in frames.filter(item => item.panel.crop.brightness !== 1 || item.panel.crop.contrast !== 1)"
        :id="frame.filter" :key="frame.filter" color-interpolation-filters="sRGB">
        <feComponentTransfer>
          <feFuncR type="linear" :slope="frame.panel.crop.brightness * frame.panel.crop.contrast" :intercept="0.5 * (1 - frame.panel.crop.contrast)"/>
          <feFuncG type="linear" :slope="frame.panel.crop.brightness * frame.panel.crop.contrast" :intercept="0.5 * (1 - frame.panel.crop.contrast)"/>
          <feFuncB type="linear" :slope="frame.panel.crop.brightness * frame.panel.crop.contrast" :intercept="0.5 * (1 - frame.panel.crop.contrast)"/>
        </feComponentTransfer>
      </filter>
    </defs>
    <rect :width="page.width" :height="page.height" fill="#ffffff"/>
    <g v-for="frame in frames" :key="frame.panel.id" :data-panel="editing ? frame.panel.id : undefined">
      <polygon :points="frame.points" fill="#ffffff"/>
      <g v-if="frame.asset && !frame.panel.crop.bleed" :clip-path="'url(#' + frame.clip + ')'">
        <image :href="frame.asset.src" :transform="frame.transform" :x="-frame.width / 2" :y="-frame.height / 2"
          :width="frame.width" :height="frame.height" preserveAspectRatio="none"
          :filter="frame.panel.crop.brightness !== 1 || frame.panel.crop.contrast !== 1 ? 'url(#' + frame.filter + ')' : undefined"/>
      </g>
      <polygon :points="frame.points" fill="none" pointer-events="all" :stroke="frame.panel.ink"
        :stroke-width="frame.panel.border" stroke-linejoin="round"/>
      <image v-if="frame.asset && frame.panel.crop.bleed" :href="frame.asset.src" :transform="frame.transform"
        :x="-frame.width / 2" :y="-frame.height / 2" :width="frame.width" :height="frame.height" preserveAspectRatio="none"
        :filter="frame.panel.crop.brightness !== 1 || frame.panel.crop.contrast !== 1 ? 'url(#' + frame.filter + ')' : undefined"/>
    </g>
    <g v-for="{ panel, bubble, geo, text } in bubbles" :key="bubble.id"
      :data-panel="editing ? panel.id : undefined" :data-bubble="editing ? bubble.id : undefined">
      <g :stroke-width="stroke" stroke="#171720" stroke-linejoin="round" :fill="bubble.fill">
        <polygon v-if="geo.hasTail && ['dialogue','shout'].includes(bubble.kind)" :points="geo.tail"/>
        <circle v-for="(dot, index) in geo.hasTail && bubble.kind === 'thought' ? geo.thought : []"
          :key="index" :cx="dot.x" :cy="dot.y" :r="dot.r"/>
        <ellipse v-if="bubble.kind === 'dialogue' || bubble.kind === 'thought'"
          :cx="geo.cx" :cy="geo.cy" :rx="geo.rx" :ry="geo.ry"/>
        <polygon v-else-if="bubble.kind === 'shout'" :points="geo.spikes"/>
        <rect v-else-if="bubble.kind === 'narration'" :x="geo.x" :y="geo.y" :width="geo.width" :height="geo.height"/>
        <rect v-else-if="editing" :x="geo.x" :y="geo.y" :width="geo.width" :height="geo.height" fill="transparent" stroke="none"/>
      </g>
      <g :font-family="mangaFonts[bubble.font]" :font-size="bubble.size" :font-weight="text.fontWeight" :fill="bubble.color"
        text-anchor="middle" dominant-baseline="central" :letter-spacing="bubble.direction === 'horizontal' ? bubble.spacing : undefined"
        :stroke="page.dialogueMode === 'vertical-text' && bubble.kind === 'plain' ? '#ffffff' : undefined"
        :stroke-width="Math.max(1, bubble.size * 0.12)" stroke-linejoin="round" paint-order="stroke"
        pointer-events="none" xml:space="preserve">
        <text v-for="(part, index) in text.parts" :key="index" :x="part.x" :y="part.y"
          :transform="part.rotation ? 'rotate(' + part.rotation + ' ' + part.x + ' ' + part.y + ')' : undefined">{{ part.value }}</text>
      </g>
    </g>
  </g>
</template>
