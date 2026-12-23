
import * as pdfjsLib from 'pdfjs-dist'
import mammoth from 'mammoth'

// PDF.js Worker
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.mjs',
  import.meta.url
).toString()

/**
 * 統一文字換行與空白。
 * 注意：保留換行，因為後端需要利用空白行辨識段落。
 */
function normalizeText(text) {
  return String(text ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * 判斷兩個 PDF 文字區塊之間是否需要空格。
 * 中文文字通常直接銜接；英文單字之間需要空格。
 */
function needsSpace(previousText, nextText, horizontalGap = 0) {
  if (!previousText || !nextText) return false

  const previous = previousText.slice(-1)
  const next = nextText.charAt(0)

  const bothEnglishOrNumber =
    /[A-Za-z0-9]$/.test(previous) &&
    /^[A-Za-z0-9]/.test(next)

  if (bothEnglishOrNumber) return true

  // 同一行中有明顯水平間距，而且兩邊是文字時補空格。
  return (
    horizontalGap > 2 &&
    /[A-Za-z0-9]$/.test(previous) &&
    /^[A-Za-z0-9]/.test(next)
  )
}

/**
 * PDF 單頁文字重建。
 *
 * 使用 PDF.js 的文字座標：
 * - transform[4]：X 座標
 * - transform[5]：Y 座標
 *
 * 先依 Y 座標分行，再依 X 座標排序。
 * 利用垂直間距推測段落邊界。
 */
function reconstructPdfPage(items) {
  const validItems = (items || [])
    .filter(item =>
      typeof item.str === 'string' &&
      item.str.trim()
    )
    .map(item => ({
      text: item.str,
      x: Number(item.transform?.[4]) || 0,
      y: Number(item.transform?.[5]) || 0,
      width: Number(item.width) || 0,
      height:
        Math.abs(Number(item.height)) ||
        Math.abs(Number(item.transform?.[3])) ||
        10
    }))

  if (validItems.length === 0) return ''

  // PDF 座標原點通常在左下方，因此 Y 大者在上方。
  validItems.sort((a, b) => {
    if (Math.abs(a.y - b.y) > 2) {
      return b.y - a.y
    }

    return a.x - b.x
  })

  const lines = []

  for (const item of validItems) {
    let line = lines.find(existing =>
      Math.abs(existing.y - item.y) <= 2.5
    )

    if (!line) {
      line = {
        y: item.y,
        items: []
      }

      lines.push(line)
    }

    line.items.push(item)
  }

  // 每一行內依照 X 座標由左至右排列。
  for (const line of lines) {
    line.items.sort((a, b) => a.x - b.x)
  }

  // 由上至下排列。
  lines.sort((a, b) => b.y - a.y)

  const output = []

  let previousY = null
  let previousHeight = 10

  for (const line of lines) {
    let lineText = ''
    let previousItem = null

    for (const item of line.items) {
      if (previousItem) {
        const previousRight =
          previousItem.x + previousItem.width

        const horizontalGap = item.x - previousRight

        if (
          needsSpace(
            lineText,
            item.text,
            horizontalGap
          )
        ) {
          lineText += ' '
        }
      }

      lineText += item.text

      previousItem = item
    }

    lineText = lineText.trim()

    if (!lineText) continue

    if (previousY !== null) {
      const verticalGap = previousY - line.y

      const paragraphThreshold = Math.max(
        previousHeight * 1.5,
        8
      )

      // 垂直間距較大時，視為不同段落。
      if (verticalGap > paragraphThreshold) {
        output.push('')
      }
    }

    output.push(lineText)

    previousY = line.y

    previousHeight = Math.max(
      ...line.items.map(item => item.height)
    )
  }

  return normalizeText(output.join('\n'))
}

/**
 * PDF 解析。
 *
 * 回傳 pages，不建立正式 Paragraph。
 */
async function extractPdfDocument(file) {
  const arrayBuffer = await file.arrayBuffer()

  const pdf = await pdfjsLib.getDocument({
    data: arrayBuffer
  }).promise

  const pages = []

  for (
    let pageNumber = 1;
    pageNumber <= pdf.numPages;
    pageNumber++
  ) {
    const page = await pdf.getPage(pageNumber)

    const content = await page.getTextContent()

    const pageText = reconstructPdfPage(content.items)

    pages.push({
      page: pageNumber,
      text: pageText
    })
  }

  const validPages = pages.filter(item =>
    item.text.trim()
  )

  if (validPages.length === 0) {
    throw new Error(
      'PDF 沒有擷取到可用文字，可能是掃描影像 PDF，需要先進行 OCR。'
    )
  }

  const documentText = validPages
    .map(item =>
      `--- 第 ${item.page} 頁 ---\n\n${item.text}`
    )
    .join('\n\n')

  return {
    documentText: normalizeText(documentText),
    pages: validPages
  }
}

/**
 * DOCX 解析。
 *
 * Mammoth 負責抽取 Word 文字。
 * 每一個非空文字行以空白行分隔，
 * 讓後端可以辨識原始段落邊界。
 *
 * DOCX 沒有可靠的固定頁碼資訊，
 * 因此 pages 保持空陣列。
 */
async function extractDocxDocument(file) {
  const arrayBuffer = await file.arrayBuffer()

  const result = await mammoth.extractRawText({
    arrayBuffer
  })

  const rawText = normalizeText(result.value)

  if (!rawText) {
    throw new Error('DOCX 文件沒有可用文字')
  }

  // Mammoth 的文字通常以換行分隔 Word 段落。
  // 轉成空白行分隔，交由後端建立 Paragraph。
  const documentText = rawText
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .join('\n\n')

  return {
    documentText,
    pages: []
  }
}

/**
 * TXT 解析。
 *
 * 保留原始空白行，交由後端建立 Paragraph。
 */
async function extractTxtDocument(file) {
  const rawText = await file.text()

  const documentText = normalizeText(rawText)

  if (!documentText) {
    throw new Error('TXT 文件沒有可用文字')
  }

  return {
    documentText,
    pages: []
  }
}

/**
 * 主要入口。
 *
 * 前端只負責文件解析與頁面資訊整理。
 * 不建立 Paragraph ID。
 * 不建立 paragraphIndex。
 * 不抽取 Concept / Keyword / Evidence。
 */
export async function extractDocument(file) {
  if (!file) {
    throw new Error('沒有選擇文件')
  }

  const fileName = String(file.name || '').toLowerCase()
  const fileType = String(file.type || '').toLowerCase()

  let result

  if (
    fileType === 'application/pdf' ||
    fileName.endsWith('.pdf')
  ) {
    result = await extractPdfDocument(file)
  } else if (
    fileType ===
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    fileName.endsWith('.docx')
  ) {
    result = await extractDocxDocument(file)
  } else if (
    fileType === 'text/plain' ||
    fileName.endsWith('.txt')
  ) {
    result = await extractTxtDocument(file)
  } else {
    throw new Error('不支援的文件格式，請上傳 PDF、DOCX 或 TXT')
  }

  if (
    typeof result.documentText !== 'string' ||
    !result.documentText.trim()
  ) {
    throw new Error('文件解析失敗，沒有取得有效文字')
  }

  console.log('[documentParser] 文件解析完成', {
    fileName: file.name,
    textLength: result.documentText.length,
    pageCount: result.pages.length
  })

  return {
    documentText: result.documentText,
    pages: result.pages
  }
}

/**
 * 舊版相容函式。
 *
 * 如果其他元件仍使用 extractText(file)，
 * 不必立刻全部修改。
 */
export async function extractText(file) {
  const result = await extractDocument(file)

  return result.documentText
}
