
import ELK from 'elkjs/lib/elk.bundled.js'

const elk = new ELK()

export async function layoutGraph(nodes, edges) {
  if (!Array.isArray(nodes) || nodes.length === 0) {
    throw new Error('心智圖沒有節點，無法進行版面配置')
  }

  if (!Array.isArray(edges)) {
    throw new Error('心智圖關係資料格式錯誤')
  }

  const nodeIds = new Set(nodes.map(node => node.id))

  // 檢查節點 ID 是否重複
  if (nodeIds.size !== nodes.length) {
    throw new Error('心智圖存在重複的節點 ID')
  }

  // ELK 的最外層圖形使用獨立 ID，
  // 不可與內部的 root 心智圖節點共用 ID。
  const validEdges = edges.filter(edge => {
    const valid =
      nodeIds.has(edge.source) &&
      nodeIds.has(edge.target)

    if (!valid) {
      console.warn('[ELK] 忽略無效關係：', edge)
    }

    return valid
  })

  const graph = {
    id: 'elk-root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'DOWN',
      'elk.spacing.nodeNode': '50',
      'elk.layered.spacing.nodeNodeBetweenLayers': '100',
      'elk.edgeRouting': 'ORTHOGONAL',
      'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES'
    },

    children: nodes.map(node => ({
      id: String(node.id),
      width: 220,
      height: 100
    })),

    edges: validEdges.map((edge, index) => ({
      id: String(edge.id || `elk-edge-${index}`),
      sources: [String(edge.source)],
      targets: [String(edge.target)]
    }))
  }

  try {
    const layoutedGraph = await elk.layout(graph)

    const positionMap = new Map()

    for (const node of layoutedGraph.children || []) {
      if (
        Number.isFinite(node.x) &&
        Number.isFinite(node.y)
      ) {
        positionMap.set(node.id, {
          x: node.x,
          y: node.y
        })
      }
    }

    const layoutedNodes = nodes.map((node, index) => {
      const position = positionMap.get(String(node.id))

      if (!position) {
        console.warn(
          `[ELK] 節點 ${node.id} 沒有取得位置，使用備用位置`
        )

        return {
          ...node,
          position: {
            x: (index % 4) * 280,
            y: Math.floor(index / 4) * 160
          }
        }
      }

      return {
        ...node,
        position
      }
    })

    console.log('[ELK] 排版完成', {
      nodeCount: layoutedNodes.length,
      edgeCount: validEdges.length,
      firstNode: layoutedNodes[0]
    })

    return layoutedNodes
  } catch (error) {
    console.error('[ELK] 版面配置失敗：', error)
    throw new Error(`心智圖版面配置失敗：${error.message}`)
  }
}
