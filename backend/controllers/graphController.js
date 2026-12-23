import {
  getCompleteGraph
} from '../services/knowledgeService.js'

export async function getGraph(req, res) {
  try {
    const graph = await getCompleteGraph()

    res.json({
      success: true,
      data: graph
    })

  } catch (error) {
    console.error('取得知識圖譜失敗：', error)

    res.status(500).json({
      success: false,
      message: '取得知識圖譜失敗',
      error: error.message
    })
  }
}