
<script setup>
import { ref } from 'vue'
const emit = defineEmits(['file-selected'])
const file = ref(null)
const isDragging = ref(false)
const allowedExtensions = [
  '.pdf',
  '.docx',
  '.txt'
]
const allowedTypes = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain'
]

function handleFile(selectedFile) {
  if (!selectedFile) return

  const fileName = selectedFile.name?.toLowerCase() || ''

  const extensionValid = allowedExtensions.some(
    extension => fileName.endsWith(extension)
  )

  const typeValid = allowedTypes.includes(
    selectedFile.type
  )

  // 副檔名與 MIME Type 至少有一項符合即可。
  if (!extensionValid && !typeValid) {
    alert('目前只支援 PDF、DOCX、TXT')
    return
  }

  file.value = selectedFile

  // 傳遞原始 File 物件給 App.vue
  emit('file-selected', selectedFile)
}

function handleInput(event) {
  const selectedFile = event.target.files?.[0]

  handleFile(selectedFile)

  // 清空 input，讓使用者可以再次選擇相同檔案。
  event.target.value = ''
}

function handleDrop(event) {
  isDragging.value = false

  const selectedFile = event.dataTransfer.files?.[0]

  handleFile(selectedFile)
}
</script>


<template>
  <div
    class="upload-area"
    :class="{ dragging: isDragging }"
    @dragover.prevent="isDragging = true"
    @dragleave.prevent="isDragging = false"
    @drop.prevent="handleDrop"
  >
    <div class="upload-icon">
      📄
    </div>

    <h3>上傳文件</h3>

    <p>
      將 PDF、DOCX 或 TXT 文件拖曳到這裡
    </p>

    <label class="upload-button">
      選擇文件
      <input
        type="file"
        hidden
        accept=".pdf,.docx,.txt"
        @change="handleInput"
      />
    </label>

    <div v-if="file" class="file-info">
      <strong>{{ file.name }}</strong>
      <span>
        {{ (file.size / 1024).toFixed(1) }} KB
      </span>
    </div>
  </div>
</template>