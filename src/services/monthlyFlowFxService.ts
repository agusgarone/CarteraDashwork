import type { CurrencyCode } from '../domain/currency'
import {
  periodRepository,
  type PeriodRepository,
} from '../repositories/periodRepository'
import {
  snapshotRepository,
  type SnapshotRepository,
} from '../repositories/snapshotRepository'
import {
  documentRepository,
  type DocumentRepository,
} from '../repositories/documentRepository'
import { parseDecimal } from '../engine/money'

export interface MonthlyFlowFxReference {
  periodId: string
  month: string
  date: string
  currency: CurrencyCode
  rate: string
  snapshotId: string
  cashBalanceId: string
  sourceDocumentId: string
  sha256: string
}
export function createMonthlyFlowFxService(dependencies: {
  periods: Pick<PeriodRepository, 'getById'>
  snapshots: Pick<SnapshotRepository, 'getLatestByPeriod' | 'getCashBalances'>
  documents: Pick<DocumentRepository, 'getById'>
}) {
  return {
    async getByPeriod(periodId: string): Promise<MonthlyFlowFxReference[]> {
      const period = await dependencies.periods.getById(periodId)
      if (!period || period.status !== 'COMPLETE') return []
      const month =
        String(period.year) + '-' + String(period.month).padStart(2, '0')
      const closing = await dependencies.snapshots.getLatestByPeriod(periodId)
      if (
        !closing ||
        closing.periodId !== periodId ||
        closing.portfolioId !== period.portfolioId ||
        closing.currency !== 'ARS' ||
        closing.date.slice(0, 7) !== month ||
        !closing.sourceDocumentId
      )
        return []
      const source = await dependencies.documents.getById(
        closing.sourceDocumentId,
      )
      if (
        !source ||
        source.periodId !== periodId ||
        source.type !== 'CONSOLIDATED_POSITION' ||
        source.processingStatus !== 'PROCESSED'
      )
        return []
      const balances = await dependencies.snapshots.getCashBalances(closing.id)
      const references: MonthlyFlowFxReference[] = []
      for (const currency of ['USD_MEP', 'USD_CABLE'] as const) {
        const matches = balances.filter((row) => row.currency === currency)
        const balance = matches.length === 1 ? matches[0] : undefined
        if (!balance?.fxRate) continue
        try {
          if (!parseDecimal(balance.fxRate).gt(0)) continue
        } catch {
          continue
        }
        references.push({
          periodId,
          month,
          date: closing.date,
          currency,
          rate: balance.fxRate,
          snapshotId: closing.id,
          cashBalanceId: balance.id,
          sourceDocumentId: source.id,
          sha256: source.sha256,
        })
      }
      return references
    },
  }
}
export const monthlyFlowFxService = createMonthlyFlowFxService({
  periods: periodRepository,
  snapshots: snapshotRepository,
  documents: documentRepository,
})
