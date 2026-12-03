<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { PhX } from '@phosphor-icons/vue'
defineProps<{ title: string; roomy?: boolean }>()
const emit = defineEmits<{ close: [] }>()
const element = ref<HTMLDialogElement>()
onMounted(() => element.value?.showModal())
</script>
<template>
  <dialog ref="element" class="studio-dialog" :class="{ roomy }" :aria-label="title" @cancel.prevent="emit('close')">
    <header class="dialog-title"><h2>{{ title }}</h2><button type="button" aria-label="关闭" class="icon-button" @click="emit('close')"><PhX/></button></header>
    <div class="dialog-body"><slot/></div>
  </dialog>
</template>
