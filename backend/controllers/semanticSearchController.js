
import {
  searchSimilarConcepts,
  searchRelevantParagraphs,
  answerKnowledgeQuestion
} from '../services/semanticSearchService.js'

// --------------------------------------------------
// Search Concepts
// --------------------------------------------------

export async function searchConceptsController(
  req,
  res
) {
  try {
    const {
      query,
      limit,
      minScore,
      documentId
    } = req.body

    const results = await searchSimilarConcepts({
      query,
      limit,
      minScore,
      documentId
    })

    return res.status(200).json({
      success: true,
      results
    })
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message
    })
  }
}

// --------------------------------------------------
// Search Paragraphs
// --------------------------------------------------

export async function searchParagraphsController(
  req,
  res
) {
  try {
    const {
      query,
      limit,
      minScore,
      documentId
    } = req.body

    const results = await searchRelevantParagraphs({
      query,
      limit,
      minScore,
      documentId
    })

    return res.status(200).json({
      success: true,
      results
    })
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message
    })
  }
}

// --------------------------------------------------
// RAG Answer
// --------------------------------------------------

export async function answerQuestionController(
  req,
  res
) {
  try {
    const {
      query,
      limit,
      minScore,
      documentId
    } = req.body

    const result = await answerKnowledgeQuestion({
      query,
      limit,
      minScore,
      documentId
    })

    return res.status(200).json({
      success: true,
      ...result
    })
  } catch (error) {
    console.error('[Search Controller]', error)

    return res.status(500).json({
      success: false,
      message: error.message
    })
  }
}
