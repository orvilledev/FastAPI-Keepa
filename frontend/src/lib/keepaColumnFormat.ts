/** Canonical 63 Keepa columns from TEV Keepa 12.30.26.xlsx, in order. */
export const KEEPA_EXPECTED_COLUMNS = [
  'Imported by Code',
  'Brand',
  'Title',
  'Parent ASIN',
  'Buy Box: Is FBA',
  'Buy Box: Buy Box Seller',
  'Buy Box: Stock',
  'Buy Box: Current',
  'Buy Box Eligible Offer Counts: New FBA',
  'Buy Box Eligible Offer Counts: New FBM',
  'New Offer Count: Current',
  'ASIN',
  'Product Codes: UPC',
  'Amazon: Current',
  'Amazon: Stock',
  'FBA Pick&Pack Fee',
  'Referral Fee %',
  'Image',
  'Parent Title',
  'Sales Rank: Current',
  'URL: Amazon',
  'Sales Rank: 30 days avg.',
  'Sales Rank: 90 days avg.',
  'Sales Rank: 180 days avg.',
  'Sales Rank: Lowest',
  'Sales Rank: Highest',
  'Sales Rank: Reference',
  'Sales Rank: Subcategory Sales Ranks',
  'Monthly Sales Trends: Bought in past month',
  'Product Codes: EAN',
  'Last Price Change',
  'Last Update',
  'Buy Box: Strikethrough Price',
  'Buy Box: Prime Eligible',
  'New: Lowest',
  'New: Highest',
  'New, 3rd Party FBA: Lowest',
  'Lowest FBA Seller',
  'Referral Fee based on current Buy Box price',
  'Lowest FBM Seller',
  'Listed since',
  'URL: Keepa',
  'Manufacturer',
  'Color',
  'Size',
  'Author',
  'Package: Dimension (in³)',
  'Package: Length (in)',
  'Package: Width (in)',
  'Package: Height (in)',
  'Package: Weight (lb)',
  'Item: Dimension (in³)',
  'Item: Length (in)',
  'Item: Width (in)',
  'Item: Height (in)',
  'Item: Weight (lb)',
  'Hazardous Materials',
  'Is HazMat',
  'Deals: Deal Type',
  'Deals: Badge',
  'One Time Coupon: Absolute',
  'One Time Coupon: Percentage',
  'One Time Coupon: Subscribe & Save %',
] as const

function columnLetter(index: number): string {
  let letters = ''
  let n = index
  while (n > 0) {
    const rem = (n - 1) % 26
    letters = String.fromCharCode(65 + rem) + letters
    n = Math.floor((n - 1) / 26)
  }
  return letters
}

export function keepaExpectedColumnRows() {
  return KEEPA_EXPECTED_COLUMNS.map((name, offset) => {
    const index = offset + 1
    return { index, letter: columnLetter(index), name }
  })
}
