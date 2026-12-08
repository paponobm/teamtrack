// B2B vendor purchase orders from the OBM sourcing app. When a PO is fully PAID there, the
// sourcing backend sends it to POST /api/integrations/b2b-invoices and it becomes ONE approved,
// auto-posted expense here (goods + labour + courier − discount), dated the day it was paid.
export const B2B_EXPENSE_CATEGORY = 'Product cost (B2B app)'
export const B2B_SOURCE_LABEL = 'B2B app'
export const b2bExternalRef = (invoiceId: string) => `b2b:${invoiceId}`
