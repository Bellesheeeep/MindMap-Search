import express from 'express'
import {
  getGraph
} from '../controllers/graphController.js'

const router = express.Router()

// GET /api/graph
// 取得 Neo4j 中的知識圖譜
router.get(
  '/',
  getGraph
)

export default router