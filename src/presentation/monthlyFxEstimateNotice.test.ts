import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { MonthlyFxEstimateNotice } from '../components/dashboard/MonthlyFxEstimateNotice'

it('identifica el resultado estimado y permite inspeccionar el mes y la tasa', () => {
  const html = renderToStaticMarkup(
    createElement(MonthlyFxEstimateNotice, {
      valuations: [
        {
          transactionId: 'flow',
          date: '2026-03-26',
          amount: '10',
          currency: 'USD_MEP',
          amountBase: '10000',
          baseCurrency: 'ARS',
          fxRate: '1000',
          fxKind: 'MONTHLY_CLOSE_ESTIMATE',
          provenance: {
            sourceDocumentId: 'doc',
            reference: 'receipt',
            monthlyReference: {
              periodId: 'march',
              month: '2026-03',
              date: '2026-03-31',
              currency: 'USD_MEP',
              rate: '1000',
              snapshotId: 'close',
              cashBalanceId: 'cash',
              sourceDocumentId: 'doc',
              sha256: 'hash',
            },
          },
        },
      ],
    }),
  )
  expect(html).toContain('Resultado y rendimiento estimados.')
  expect(html).toContain('2026-03-31')
  expect(html).toContain('$1.000,00/USD')
  expect(html).toContain('$10.000,00')
})
it('omite el aviso cuando no se han utilizado estimaciones', () => {
  expect(renderToStaticMarkup(createElement(MonthlyFxEstimateNotice, {}))).toBe(
    '',
  )
})
