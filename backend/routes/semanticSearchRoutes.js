
import express from 'express'

import {
  searchConceptsController,
  searchParagraphsController,
  answerQuestionController
} from '../controllers/semanticSearchController.js'

const router = express.Router()

router.post(
  '/concepts',
  searchConceptsController
)

router.post(
  '/paragraphs',
  searchParagraphsController
)

router.post(
  '/question',
  answerQuestionController
)

export default router
