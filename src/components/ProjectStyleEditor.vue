<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { newId } from '../core/model'
import { libraryLabel } from '../core/SharedLibrary'
import { useMangaEditor } from '../stores/MangaEditor'

defineProps<{ disabled?: boolean }>()
const editor = useMangaEditor()
const name = ref('')
const presets = computed(() => editor.project?.stylePresets.filter(item => !item.archived || item.id === editor.project?.stylePresetId) ?? [])
const selected = computed(() => presets.value.find(item => item.id === editor.project?.stylePresetId))
const normalizedName = computed(() => name.value.trim().toLowerCase())
const nameTaken = computed(() => presets.value.some(item => item.name.toLowerCase() === normalizedName.value))
const renameConflict = computed(() => nameTaken.value && selected.value?.name.toLowerCase() !== normalizedName.value)
const dirty = computed(() => !!selected.value && (selected.value.positive !== editor.project?.style
  || selected.value.negative !== editor.project?.styleNegative))
watch([() => editor.project?.id, () => selected.value?.id, () => selected.value?.name], () => {
  name.value = selected.value?.name ?? ''
}, { immediate: true })

function applyPreset(id: string) {
  editor.commit(project => {
    const preset = project.stylePresets.find(item => item.id === id)
    project.stylePresetId = preset?.id ?? null
    if (preset) {
      project.style = preset.positive
      project.styleNegative = preset.negative
    }
  })
}
function editPrompt(key: 'style' | 'styleNegative', event: Event) {
  const value = (event.target as HTMLTextAreaElement).value
  editor.commit(project => { project[key] = value })
}
function savePreset(update: boolean) {
  const label = name.value.trim()
  if (!label || (update ? renameConflict.value : nameTaken.value)) return
  editor.commit(project => {
    const preset = project.stylePresets.find(item => item.id === project.stylePresetId)
    const prompts = { name: label, positive: project.style, negative: project.styleNegative }
    if (update) {
      if (preset) Object.assign(preset, prompts)
    } else {
      const id = newId()
      project.stylePresets.push({ id, ...prompts })
      project.stylePresetId = id
    }
  })
}
</script>

<template>
  <section v-if="editor.project" class="inspector-section dialog-form" aria-label="项目画风">
    <label class="field"><span>画风预设</span>
      <select :value="selected?.id ?? ''" :disabled="disabled" @change="applyPreset(($event.target as HTMLSelectElement).value)">
        <option value="">自定义画风</option>
        <option v-for="item in presets" :key="item.id" :value="item.id">{{ libraryLabel(presets, item) }}</option>
      </select>
    </label>
    <label class="field"><span>项目画风提示词</span>
      <textarea :value="editor.project.style" :disabled="disabled" rows="2" maxlength="12000"
        placeholder="monochrome, detailed ink linework" @change="editPrompt('style', $event)"/>
    </label>
    <label class="field"><span>项目画风负面提示词</span>
      <textarea :value="editor.project.styleNegative" :disabled="disabled" rows="2" maxlength="12000"
        placeholder="watercolor, color bleed" @change="editPrompt('styleNegative', $event)"/>
    </label>
    <label class="field"><span>画风预设名称</span>
      <input v-model="name" :disabled="disabled" maxlength="120" placeholder="例如 黑白墨线">
    </label>
    <p v-if="renameConflict" class="warning">已有同名画风，请换一个名称。</p>
    <p v-else-if="dirty" class="muted">当前项目提示词与共享预设不同。</p>
    <div class="button-row wrap">
      <button :disabled="disabled || !name.trim() || nameTaken" @click="savePreset(false)">另存为画风预设</button>
      <button v-if="selected" :disabled="disabled || !name.trim() || renameConflict
        || (!dirty && name.trim() === selected.name)" @click="savePreset(true)">更新当前画风预设</button>
      <button v-if="selected && dirty" :disabled="disabled" @click="applyPreset(selected.id)">载入预设内容</button>
    </div>
  </section>
</template>
