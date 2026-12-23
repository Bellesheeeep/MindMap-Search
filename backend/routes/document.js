import express from 'express'

import {
  generateDocumentGraph,
  getDocumentGraphController,
  getCompleteGraphController
} from '../controllers/documentController.js'

import {getDocumentHistory} from '../services/documentHistoryService.js'


const router = express.Router()

// 上傳文件並產生知識圖譜
router.post(
  '/generate',
  generateDocumentGraph
)

// 讀取單份文件心智圖
router.get(
  '/:documentId/graph',
  getDocumentGraphController
)

// 讀取所有文件知識圖譜
router.get(
  '/graph',
  getCompleteGraphController
)

// 取得文件歷史清單
router.get('/', async (req, res, next) => {
  try {
    console.log('[HISTORY API] 開始取得文件歷史')

    // 取得歷史文件資料
    const documents = await getDocumentHistory({
      limit: req.query.limit || 50
    })

    console.log(
      '[HISTORY API] 查詢成功，文件數量：',
      documents.length
    )

    // 回傳給前端
    return res.status(200).json({
      success: true,
      documents
    })

  } catch (error) {
    console.error(
      '[HISTORY API] 取得文件歷史失敗：',
      error
    )

    return res.status(500).json({
      success: false,
      message: '取得文件歷史紀錄失敗',
      error: error.message
    })
  }
})

export default router