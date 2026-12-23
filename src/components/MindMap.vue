
<script setup>
import {
  computed,
  nextTick,
  ref,
  watch
} from 'vue'

import {
  VueFlow,
  useVueFlow
} from '@vue-flow/core'

import { Background } from '@vue-flow/background'
import { Controls } from '@vue-flow/controls'
import { MiniMap } from '@vue-flow/minimap'

import '@vue-flow/core/dist/style.css'
import '@vue-flow/core/dist/theme-default.css'

import MindMapNode from './MindMapNode.vue'

const props = defineProps({
  nodes: {
    type: Array,
    default: () => []
  },
  edges: {
    type: Array,
    default: () => []
  }
})

const emit = defineEmits([
  'nodes-change',
  'edges-change'
])

const highlightedNodeId = ref(null)

const nodeTypes = {
  mindNode: MindMapNode
}

const flowNodes = computed(() =>
  props.nodes.map(node => {
    const nodeId = String(node.id)
    const isHighlighted =
      nodeId === highlightedNodeId.value

    return {
      ...node,
      id: nodeId,
      type: 'mindNode',

      class: isHighlighted
        ? 'search-highlighted'
        : '',

      position: {
        x: Number(node.position?.x ?? 0),
        y: Number(node.position?.y ?? 0)
      },

      data: {
        ...(node.data || {}),
        label:
          node.data?.label ??
          node.label ??
          '',
        description:
          node.data?.description ??
          node.description ??
          '',
        isSearchHighlighted: isHighlighted
      }
    }
  })
)

const flowEdges = computed(() =>
  props.edges.map((edge, index) => ({
    ...edge,
    id: String(edge.id ?? `edge-${index}`),
    source: String(edge.source),
    target: String(edge.target)
  }))
)

const {
  fitView,
  getNode,
  setCenter
} = useVueFlow()

/**
 * 從搜尋結果取得「前端心智圖節點 ID」。
 *
 * 可接受：
 * 1. focusNode('node-123')
 * 2. focusNode({ nodeId: 'node-123' })
 * 3. focusNode({ originalNodeId: 'node-123' })
 *
 * 注意：
 * 不使用 branchId、Neo4j internal ID 作為定位依據。
 */
function getRequestedNodeId(value) {
  if (
    typeof value === 'string' ||
    typeof value === 'number'
  ) {
    return String(value)
  }

  if (!value || typeof value !== 'object') {
    return null
  }

  const id =
    value.originalNodeId ??
    value.graphNodeId ??
    value.frontendNodeId ??
    value.nodeId ??
    value.id

  return id === undefined || id === null
    ? null
    : String(id)
}

/**
 * 將傳入的 ID 對應到目前心智圖中的實際節點 ID。
 *
 * 優先比對 node.id。
 * 其次比對節點資料中明確保存的前端 ID。
 */
function resolveFrontendNodeId(requestedId) {
  if (!requestedId) {
    return null
  }

  const matchedNode = props.nodes.find(node => {
    const candidates = [
      node.id,
      node.data?.originalNodeId,
      node.data?.graphNodeId,
      node.data?.frontendNodeId
    ]

    return candidates.some(
      id =>
        id !== undefined &&
        id !== null &&
        String(id) === requestedId
    )
  })

  return matchedNode
    ? String(matchedNode.id)
    : null
}

/**
 * 等待 Vue Flow 完成節點註冊與尺寸計算。
 */
async function waitForFlowNode(nodeId, maxAttempts = 8) {
  for (let i = 0; i < maxAttempts; i++) {
    await nextTick()

    const node = getNode(nodeId)

    if (node) {
      return node
    }
  }

  return null
}

/**
 * 將畫面移動至指定節點並高亮。
 *
 * 傳入的必須是搜尋結果對應的前端節點 ID，
 * 不能使用 Neo4j 的 branchId 或內部資料庫 ID。
 */
async function focusNode(value) {
  const requestedId = getRequestedNodeId(value)

  if (!requestedId) {
    console.warn(
      '[MindMap] focusNode：搜尋結果沒有可用的節點 ID',
      value
    )
    return false
  }

  const targetId =
    resolveFrontendNodeId(requestedId)

  if (!targetId) {
    console.warn(
      `[MindMap] 心智圖中找不到對應節點：${requestedId}`,
      {
        requestedId,
        availableNodeIds: props.nodes.map(node =>
          String(node.id)
        )
      }
    )
    return false
  }

  // 先更新高亮狀態。
  highlightedNodeId.value = targetId

  await nextTick()

  // 等待 Vue Flow 註冊節點。
  const node = await waitForFlowNode(targetId)

  if (!node) {
    console.warn(
      `[MindMap] Vue Flow 尚未取得節點：${targetId}`
    )
    return false
  }

  const width =
    node.dimensions?.width ||
    node.width ||
    160

  const height =
    node.dimensions?.height ||
    node.height ||
    60

  const x =
    (node.position?.x ?? 0) + width / 2

  const y =
    (node.position?.y ?? 0) + height / 2

  // 將指定節點移至畫面中央。
  await setCenter(x, y, {
    zoom: 1.2,
    duration: 700
  })

  return true
}

/**
 * 清除搜尋節點高亮。
 */
function clearHighlight() {
  highlightedNodeId.value = null
}

/**
 * 提供 App.vue 呼叫。
 */
defineExpose({
  focusNode,
  clearHighlight
})

/**
 * 只有心智圖結構或節點位置改變時才重新 fitView。
 *
 * 搜尋高亮只會改變 class/data，
 * 不會因為高亮而重新縮放整張心智圖。
 */
const graphSignature = computed(() => {
  const nodeSignature = props.nodes
    .map(node => {
      const position = node.position || {}

      return [
        node.id,
        position.x ?? 0,
        position.y ?? 0
      ].join(':')
    })
    .join('|')

  const edgeSignature = props.edges
    .map(edge =>
      `${edge.id ?? ''}:${edge.source}:${edge.target}`
    )
    .join('|')

  return `${nodeSignature}##${edgeSignature}`
})

let hasInitialFit = false

watch(
  graphSignature,
  async () => {
    await nextTick()

    if (flowNodes.value.length === 0) {
      hasInitialFit = false
      return
    }

    await fitView({
      padding: 0.2,
      duration: hasInitialFit ? 300 : 500
    })

    hasInitialFit = true
  },
  {
    immediate: true,
    flush: 'post'
  }
)
</script>

<template>
  <div class="mind-map-container">
    <VueFlow
      :nodes="flowNodes"
      :edges="flowEdges"
      :node-types="nodeTypes"
      :min-zoom="0.05"
      :max-zoom="2"
      class="mind-map-flow"
      @nodes-change="emit('nodes-change', $event)"
      @edges-change="emit('edges-change', $event)"
    >
      <Background />
      <Controls />
      <MiniMap />
    </VueFlow>

    <div
      v-if="flowNodes.length === 0"
      class="empty-state"
    >
      <p>尚無心智圖資料</p>
      <span>請先上傳文件並完成分析。</span>
    </div>
  </div>
</template>

<style scoped>
.mind-map-container {
  position: relative;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 500px;
  overflow: hidden;
}

.mind-map-flow {
  width: 100%;
  height: 100%;
  min-height: 500px;
}

/* 搜尋命中的節點 */
.mind-map-flow :deep(.vue-flow__node.search-highlighted) {
  outline: 4px solid #f59e0b;
  outline-offset: 5px;
  border-radius: 12px;
  z-index: 1000 !important;
  filter: drop-shadow(
    0 0 8px rgba(245, 158, 11, 0.7)
  );
}

.empty-state {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  gap: 8px;
  color: #64748b;
  pointer-events: none;
  text-align: center;
}

.empty-state p {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}

.empty-state span {
  font-size: 13px;
}
</style>
