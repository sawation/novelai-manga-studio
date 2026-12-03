<script setup lang="ts">
import { computed } from 'vue'
import { PhBooks, PhCaretDown, PhCaretUp, PhCopy, PhFilePlus, PhFolderOpen, PhStack, PhPlus, PhTrashSimple } from '@phosphor-icons/vue'
import { useMangaEditor } from '../stores/MangaEditor'
const editor = useMangaEditor()
const emit = defineEmits<{ page: []; library: []; projects: []; close: [] }>()
const index = computed(() => editor.project?.pages.findIndex(page => page.id === editor.page?.id) ?? -1)
const layerOrder = computed(() => [...editor.page?.panels ?? []].sort((a, b) => b.layer - a.layer))
</script>
<template>
  <div class="sidebar-body" v-if="editor.project">
    <div class="section-title"><strong>页面</strong><button class="icon-button" aria-label="新建页面" title="新建页面" @click="emit('page')"><PhFilePlus/></button></div>
    <div class="page-list">
      <button v-for="(page, i) in editor.project.pages" :key="page.id" class="page-item" :class="{ selected: page.id === editor.page?.id }"
        :aria-current="page.id === editor.page?.id ? 'page' : undefined" @click="editor.selectPage(page.id); emit('close')">
        <div class="mini-paper">
          <svg viewBox="0 0 100 100" aria-hidden="true">
            <rect x="0" y="0" width="100" height="100" fill="#fff"/>
            <polygon v-for="frame in page.panels" :key="frame.id" :points="frame.points.map(p => (p.x * 100) + ',' + (p.y * 100)).join(' ')"
              :fill="frame.activeId ? '#d7cbed' : '#fff'" stroke="#423b50" stroke-width="1.1"/>
          </svg>
        </div>
        <span class="page-summary"><b class="truncate">{{ page.name }}</b><small>{{ i + 1 }} / {{ editor.project.pages.length }} · {{ page.panels.length }} 格</small></span>
      </button>
    </div>
    <div class="button-row sidebar-actions">
      <button class="icon-button" aria-label="页面前移" title="页面前移" :disabled="index <= 0" @click="editor.reorderPage(-1)"><PhCaretUp/></button>
      <button class="icon-button" aria-label="页面后移" title="页面后移" :disabled="index >= editor.project.pages.length - 1" @click="editor.reorderPage(1)"><PhCaretDown/></button>
      <button class="icon-button" aria-label="复制页面" title="复制页面" @click="editor.duplicatePage()"><PhCopy/></button>
      <button class="icon-button" aria-label="删除页面" title="删除页面" :disabled="editor.project.pages.length <= 1" @click="editor.removePage()"><PhTrashSimple/></button>
    </div>
    <div class="sidebar-divider"></div>
    <div class="section-title"><strong><PhStack/> 图层</strong><button class="icon-button" aria-label="添加分镜" title="添加分镜" @click="editor.addPanel(); emit('close')"><PhPlus/></button></div>
    <div class="entries layers">
      <div v-for="panel in layerOrder" :key="panel.id">
        <button :class="{ selected: editor.selected.includes(panel.id) && !editor.bubbleId }"
          @click="editor.select(panel.id, $event.shiftKey); emit('close')">
          <span class="layer-symbol"></span>分镜 {{ (editor.page?.panels.indexOf(panel) ?? 0) + 1 }}
          <span class="layer-count" v-if="panel.bubbles.length">{{ panel.bubbles.length }} 台词</span>
        </button>
        <button v-for="bubble in [...panel.bubbles].sort((a, b) => b.layer - a.layer)" :key="bubble.id" class="layer-child"
          :class="{ selected: editor.bubbleId === bubble.id }" @click="editor.select(panel.id, false, bubble.id); emit('close')">
          <span class="truncate">{{ bubble.text || '空白气泡' }}</span>
        </button>
      </div>
    </div>
    <div class="sidebar-divider"></div>
    <div class="sidebar-links">
      <button @click="emit('library')"><PhBooks/>人物与场景</button>
      <button @click="emit('projects')"><PhFolderOpen/>项目管理</button>
    </div>
  </div>
</template>
