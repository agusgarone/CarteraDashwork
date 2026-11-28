import type { ExternalFlowBaseValuation } from '@/engine/calculations/externalFlowValuation'
import { formatCurrencyARS } from '@/utils/formatCurrency'

export function MonthlyFxEstimateNotice({
  valuations,
}: {
  valuations?: readonly ExternalFlowBaseValuation[]
}) {
  const estimates =
    valuations?.filter((row) => row.fxKind === 'MONTHLY_CLOSE_ESTIMATE') ?? []
  if (!estimates.length) return null
  return (
    <div role="note" className="space-y-2 rounded-lg bg-muted/50 p-3 text-sm">
      <p>
        Resultado y rendimiento estimados. Los aportes y retiros en dólares sin
        cotización propia usan la cotización de cierre de su mes.
      </p>
      <details>
        <summary className="cursor-pointer">
          Ver cotizaciones utilizadas
        </summary>
        <ul className="mt-2 space-y-1 text-muted-foreground">
          {estimates.map((row) => (
            <li key={row.transactionId}>
              {row.date} · {row.amount} {row.currency.replace('_', ' ')} ·
              Cotización {row.provenance.monthlyReference?.date} ·{' '}
              {formatCurrencyARS(row.fxRate)}/USD · Equivalente{' '}
              {formatCurrencyARS(row.amountBase)}
            </li>
          ))}
        </ul>
      </details>
    </div>
  )
}
