import express from 'express'
import cors from 'cors'
import 'dotenv/config'

import {
  testNeo4jConnection
} from './database/neo4j.js'

import documentRoutes from './routes/document.js'

import graphRoutes from './routes/graph.js'

import semanticSearchRoutes from './routes/semanticSearchRoutes.js'

const app = express()


app.use(cors())
// 允許 Vue 前端存取
// app.use(cors({
//   origin: 'http://localhost:5173'
// }))

app.use(
  express.json({
    limit: '50mb'
  })
)

// 測試 API
app.get('/test', (req, res) => {
  res.json({
    success: true,
    message: 'Backend 連線成功！'
  })
})

app.get('/neo4j-test', async (req, res) => {

  try {

    const message =
      await testNeo4jConnection()

    res.json({
      success: true,
      message
    })

  } catch (error) {

    console.error(error)

    res.status(500).json({
      success: false,
      message: error.message
    })

  }

})

app.use('/api/documents', documentRoutes)

app.use('/api/graph', graphRoutes)

//語意搜尋路由
app.use('/api/semantic-search', semanticSearchRoutes)

// 找不到 API 時，回傳 JSON 錯誤
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: `找不到 API：${req.method} ${req.originalUrl}`
  })
})

// 統一處理後端錯誤
app.use((err, req, res, next) => {
  console.error('Backend error:', err)

  res.status(500).json({
    success: false,
    message: err.message || '後端發生錯誤'
  })
})


const PORT =
  process.env.PORT || 3000


app.listen(
  PORT,
  () => {

    console.log(
      `Backend running at http://localhost:${PORT}`
    )

    console.log(
      `Ollama: ${
        process.env.OLLAMA_BASE_URL
      }`
    )

    console.log(
      `Model: ${
        process.env.OLLAMA_MODEL
      }`
    )

  }
)