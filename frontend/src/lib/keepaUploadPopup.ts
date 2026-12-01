/** Keepa report headers Import Mode reads, in A/C/F/H/L/U order. */
export const KEEPA_COLUMNS = [
  { label: 'UPC', header: 'Imported by Code' },
  { label: 'Title', header: 'Title' },
  { label: 'Seller', header: 'Buy Box: Buy Box Seller' },
  { label: 'Price', header: 'Buy Box: Current' },
  { label: 'ASIN', header: 'ASIN' },
  { label: 'Amazon link', header: 'URL: Amazon' },
]

export function formatBytes(bytes: number | null): string | null {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return null
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function uploaderInitials(name: string): string {
  const words = (name || '').trim().split(/[\s._-]+/).filter(Boolean)
  if (!words.length) return '?'
  const letters = words.length === 1 ? words[0].slice(0, 1) : words[0][0] + words[words.length - 1][0]
  return letters.toUpperCase()
}

export function uploaderGreeting(name: string): string {
  const first = (name || '').trim().split(/[\s._-]+/).filter(Boolean)[0]
  if (!first || first.toLowerCase() === 'user') return 'Hey there!'
  return `Hey ${first.charAt(0).toUpperCase()}${first.slice(1)}!`
}

export type KeepaUploadIssueSummary = {
  title: string
  explanation: string
  steps: string[]
}

/** Plain-language summary of an upload or parse error message from the backend. */
export function describeKeepaUploadIssue(message: string): KeepaUploadIssueSummary {
  const text = message || ''

  const prices = text.match(/Usable prices found for only (\d+) of (\d+) UPCs/i)
  if (prices) {
    const priced = Number(prices[1])
    const total = Number(prices[2])
    return {
      title: 'No usable prices found',
      explanation:
        priced === 0
          ? `We found ${total.toLocaleString()} UPCs, but none of them had a price we could read.`
          : `We found ${total.toLocaleString()} UPCs, but only ${priced.toLocaleString()} had a price we could read.`,
      steps: [
        'In Keepa, add the "Buy Box: Current" column to your export. That is the price compared against MAP.',
        'Keep the Keepa header row (Imported by Code, Title, Buy Box: Current…) so columns are matched automatically.',
        'Export the report again and upload the new file.',
      ],
    }
  }

  if (/No valid UPC/i.test(text)) {
    return {
      title: 'No UPCs found',
      explanation: "We couldn't find any UPCs in this file.",
      steps: [
        'Make sure the export includes the "Imported by Code" column with the UPCs.',
        'Keep the Keepa header row so columns are matched automatically.',
        'Export the report again and upload the new file.',
      ],
    }
  }

  if (/Unsupported file type|Unsupported content type/i.test(text)) {
    return {
      title: "That file type isn't supported",
      explanation: 'Import Mode reads Excel or CSV exports from Keepa.',
      steps: ['Save or export the report as .xlsx or .csv.', 'Upload the new file.'],
    }
  }

  if (/size limit|exceeds/i.test(text)) {
    return {
      title: 'This file is too large',
      explanation: 'The upload is bigger than the size limit for Keepa reports.',
      steps: ['Export only the columns Import Mode needs, or split the report.', 'Upload the smaller file.'],
    }
  }

  if (/empty/i.test(text)) {
    return {
      title: 'This file is empty',
      explanation: 'The uploaded file had no content.',
      steps: ['Check that the export finished in Keepa.', 'Upload the file again.'],
    }
  }

  if (/Could not read/i.test(text)) {
    return {
      title: "We couldn't open this file",
      explanation: 'The file may be damaged or saved in an unexpected format.',
      steps: ['Open the file in Excel and save it again as .xlsx.', 'Upload the re-saved file.'],
    }
  }

  return {
    title: 'Something went wrong',
    explanation: 'The Keepa report could not be processed.',
    steps: ['Check the file and try uploading it again.', 'If it keeps happening, share the technical details below with an admin.'],
  }
}
