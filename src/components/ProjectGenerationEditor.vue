<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { defaultProjectGeneration, models, type ProjectGenerationDefaults } from '../core/model'
import { modelLabels } from '../core/NovelAIProvider'
import { useMangaEditor } from '../stores/MangaEditor'
import FormNumber from './FormNumber.vue'

const props = defineProps<{ disabled?: boolean }>()
const emit = defineEmits<{ result: [text: string] }>()
const editor = useMangaEditor()
const labels = { samples: '每格生成张数', model: '生图模型', steps: '采样步数', guidance: 'Guidance' } as const
const field = ref<keyof ProjectGenerationDefaults>('samples')
const values = ref({ ...defaultProjectGeneration })
const count = computed(() => editor.project?.pages.reduce((total, page) => total + page.panels.length, 0) ?? 0)

watch(() => editor.project?.id, () => { field.value = 'samples' })
watch(() => editor.project?.generationDefaults, defaults => {
  values.value = { ...(defaults ?? defaultProjectGeneration) }
}, { immediate: true })

function apply() {
  if (!editor.project || props.disabled) return
  const key = field.value
  editor.changeProjectGeneration(key, values.value[key])
  emit('result', '已应用「' + labels[key] + '」到当前项目')
}
</script>

<template>
  <details class="inspector-section" aria-label="项目批量生图设置">
    <summary>项目批量生图设置</summary>
    <div class="field-grid">
      <label class="field"><span>批量设置项</span>
        <select v-model="field" aria-label="批量设置项" :disabled="disabled">
          <option v-for="(label, key) in labels" :key="key" :value="key">{{ label }}</option>
        </select>
      </label>
      <label v-if="field === 'samples'" class="field"><span>每格生成张数</span>
        <select v-model="values.samples" :disabled="disabled">
          <option v-for="number in 4" :key="number" :value="number">{{ number }} 张</option>
        </select>
      </label>
      <label v-else-if="field === 'model'" class="field"><span>项目生图模型</span>
        <select v-model="values.model" :disabled="disabled">
          <option v-for="model in models" :key="model" :value="model">{{ modelLabels[model] }}</option>
        </select>
      </label>
      <FormNumber v-else-if="field === 'steps'" label="项目采样步数" :value="values.steps" :disabled="disabled"
        :minimum="1" :maximum="50" :step="1" integer @change="values.steps = $event ?? defaultProjectGeneration.steps"/>
      <FormNumber v-else label="项目 Guidance" :value="values.guidance" :disabled="disabled"
        :minimum="0" :maximum="10" :step=".1" @change="values.guidance = $event ?? defaultProjectGeneration.guidance"/>
    </div>
    <p v-if="field === 'steps'" class="muted">V5 Full Medium 的实际步数固定为 14。</p>
    <p class="muted">{{ count ? '更新本项目的 ' + count + ' 格，并作为新画格的默认设置。' : '设为当前项目新画格的默认设置。' }}</p>
    <div class="button-row">
      <button type="button" :disabled="disabled" @click="apply">应用到全项目</button>
    </div>
  </details>
</template>
