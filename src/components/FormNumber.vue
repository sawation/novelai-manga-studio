<script setup lang="ts">
import { clamp } from '../core/PanelLayoutEngine'

const props = withDefaults(defineProps<{
  label: string; value: number | null; minimum: number; maximum: number; step?: number | string;
  integer?: boolean; disabled?: boolean; placeholder?: string;
}>(), { step: 'any' })
const emit = defineEmits<{ change: [value: number | null] }>()

function change(event: Event) {
  const input = event.target as HTMLInputElement
  const value = input.valueAsNumber
  if (props.value === null || props.placeholder) {
    if (!input.value) { emit('change', null); return }
  }
  if (!Number.isFinite(value)) { input.value = String(props.value ?? ''); return }
  const bounded = clamp(props.integer ? Math.round(value) : value, props.minimum, props.maximum)
  input.value = String(bounded)
  emit('change', bounded)
}
</script>

<template>
  <label class="field">
    <span>{{ label }}</span>
    <input type="number" :value="value ?? ''" :min="minimum" :max="maximum" :step="step"
      :disabled="disabled" :placeholder="placeholder" @change="change">
  </label>
</template>
