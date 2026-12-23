
<script setup>
import {
  computed
} from 'vue'

import {
  Handle,
  Position
} from '@vue-flow/core'

const props = defineProps({
  data: {
    type: Object,
    required: true
  }
})

const nodeLevel = computed(() => {
  const level = Number(props.data.level ?? 1)

  return Number.isFinite(level)
    ? Math.max(0, Math.min(2, level))
    : 1
})

const nodeTypeLabel = computed(() => {
  const type = String(
    props.data.nodeType || 'concept'
  ).toLowerCase()

  if (type === 'topic') {
    return '主題'
  }

  return '概念'
})

const isHighlighted = computed(() =>
  props.data.isSearchHighlighted === true
)
</script>

<template>
  <div
    class="mind-node"
    :class="[
      `level-${nodeLevel}`,
      {
        'is-search-highlighted': isHighlighted
      }
    ]"
  >
    <Handle
      type="target"
      :position="Position.Top"
    />

    <!-- 節點類型與搜尋定位狀態 -->
    <div class="node-meta">
      <span class="node-type">
        {{ nodeTypeLabel }}
      </span>

      <span
        v-if="isHighlighted"
        class="search-tag"
      >
        <span class="search-dot"></span>
        搜尋定位
      </span>
    </div>

    <!-- 概念名稱 -->
    <div class="node-title">
      {{ data.label || '未命名概念' }}
    </div>

    <!-- 概念描述 -->
    <div
      v-if="data.description"
      class="node-description"
    >
      {{ data.description }}
    </div>

    <!-- 關鍵字 -->
    <div
      v-if="Array.isArray(data.keywords) && data.keywords.length"
      class="node-keywords"
    >
      <span
        v-for="(keyword, index) in data.keywords.slice(0, 4)"
        :key="`${keyword}-${index}`"
        class="keyword-tag"
      >
        {{ keyword }}
      </span>
    </div>

    <Handle
      type="source"
      :position="Position.Bottom"
    />
  </div>
</template>

<style scoped>
.mind-node {
  position: relative;
  min-width: 180px;
  max-width: 260px;
  padding: 14px;

  border: 2px solid #cbd5e1;
  border-radius: 14px;

  background: #ffffff;

  box-shadow:
    0 4px 12px rgba(0, 0, 0, 0.08);

  text-align: center;

  transition:
    border-color 0.2s ease,
    background 0.2s ease,
    box-shadow 0.2s ease,
    transform 0.2s ease;

  overflow-wrap: anywhere;
}

/* 節點層級 */
.level-0 {
  border: 3px solid #4f46e5;
  background: #eef2ff;
}

.level-1 {
  border-color: #3b82f6;
}

.level-2 {
  border-color: #10b981;
}

/* 節點資訊 */
.node-meta {
  display: flex;
  justify-content: center;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;

  margin-bottom: 8px;
}

.node-type {
  padding: 3px 7px;

  border-radius: 5px;

  background: #f1f5f9;
  color: #475569;

  font-size: 10px;
  font-weight: 600;
}

.search-tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;

  padding: 3px 7px;

  border-radius: 5px;

  background: #fef3c7;
  color: #92400e;

  font-size: 10px;
  font-weight: 700;
}

.search-dot {
  width: 7px;
  height: 7px;

  border-radius: 50%;

  background: #f59e0b;
}

/* 概念名稱 */
.node-title {
  color: #1e293b;

  font-size: 16px;
  font-weight: 700;
  line-height: 1.5;
}

/* 概念描述 */
.node-description {
  margin-top: 8px;

  color: #64748b;

  font-size: 12px;
  line-height: 1.6;

  white-space: pre-wrap;
}

/* 關鍵字 */
.node-keywords {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 5px;

  margin-top: 10px;
}

.keyword-tag {
  padding: 3px 6px;

  border-radius: 5px;

  background: #f1f5f9;
  color: #475569;

  font-size: 10px;
}

/* 搜尋命中節點本身的高亮 */
.mind-node.is-search-highlighted {
  border: 4px solid #f59e0b;

  background: #fffbeb;

  box-shadow:
    0 0 0 5px rgba(245, 158, 11, 0.2),
    0 0 20px rgba(245, 158, 11, 0.55);

  transform: scale(1.04);

  z-index: 1000;
}

/* Vue Flow Handle */
.mind-node :deep(.vue-flow__handle) {
  width: 8px;
  height: 8px;

  border: 2px solid white;
  background: #64748b;
}

.mind-node.is-search-highlighted :deep(.vue-flow__handle) {
  background: #f59e0b;
}
</style>
