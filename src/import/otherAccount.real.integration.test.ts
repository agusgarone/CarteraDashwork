import { createMonthlyFlowFxService } from '../services/monthlyFlowFxService'
import { createDocumentRepository } from '../repositories/documentRepository'
import { createRangeAnalysisService } from '../analysis/rangeAnalysisService'
import type { ImportPeriodResultView } from '../application/importPeriodApplication'
import { PendingExternalFlowFxError } from '../engine/calculations/externalFlowValuation'
import { loadPortfolioOverview } from '../application/portfolioOverview'
import { createPerformanceAnalysisService } from '../engine/services/performanceAnalysisService'
import { createInstrumentRepository } from '../repositories/instrumentRepository'
import { createCorporateActionRepository } from '../repositories/corporateActionRepository'
import { createCashMovementLegRepository } from '../repositories/cashMovementLegRepository'
import { createTransactionFxRepository } from '../repositories/transactionFxRepository'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import Decimal from 'decimal.js'
import { describe, expect, it } from 'vitest'
import { importSelectedDocuments } from '../application/importPeriodApplication'
import { openMemoryDatabase } from '../database/sqliteMemory'
import { createNodeImportFiles } from './nodeImportFiles'
import { createPeriodAnalysisService } from '../engine/services/periodAnalysisService'
import { createPeriodRepository } from '../repositories/periodRepository'
import { createSnapshotRepository } from '../repositories/snapshotRepository'
import { createTransactionRepository } from '../repositories/transactionRepository'

const root = path.resolve('src/parsers/balanz/fixtures/private/other-account')
const months = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
]
async function pathsFor(month: string, excel: boolean) {
  const folder = path.join(root, month + '2026')
  return (await readdir(folder))
    .filter(
      (name) => name.endsWith('.pdf') || (excel && name.endsWith('.xlsx')),
    )
    .map((name) => path.join(folder, name))
}
async function counts(db: ReturnType<typeof openMemoryDatabase>['client']) {
  return db.select(
    'SELECT (SELECT COUNT(*) FROM instruments) AS instruments, (SELECT COUNT(*) FROM transactions) AS transactions, (SELECT COUNT(*) FROM snapshots) AS snapshots, (SELECT COUNT(*) FROM documents) AS documents',
  )
}

async function verifyAugust(
  db: ReturnType<typeof openMemoryDatabase>['client'],
  result: ImportPeriodResultView,
  expectedTicker = 'PER2 A',
) {
  const funds = await db.select<{
    id: number
    ticker: string
    name: string
    category: string
    currency: string
  }>(
    "SELECT * FROM instruments WHERE ticker IN ('PER2 A', 'LECAPSA') OR name LIKE '%LECAPS%' OR name LIKE '%PERFORMANCE II%'",
  )
  expect(funds).toHaveLength(1)
  const fund = funds[0]!
  expect(fund).toMatchObject({
    ticker: expectedTicker,
    name: 'BALANZ LECAPS - Clase A',
    category: 'FUND',
    currency: 'ARS',
  })
  expect(
    await db.select('SELECT * FROM positions WHERE instrument_id = $1', [
      fund.id,
    ]),
  ).toEqual([])
  expect(
    await db.select(
      'SELECT * FROM corporate_actions WHERE instrument_id = $1',
      [fund.id],
    ),
  ).toEqual([])
  const rows = await db.select<{
    date: string
    type: string
    quantity: string
    currency: string
    unit_price: string
    net_amount: string
    source_reference: string
    source_type: string
  }>(
    'SELECT t.*, d.type AS source_type FROM transactions t JOIN documents d ON d.id = t.source_document_id WHERE t.instrument_id = $1 ORDER BY t.date',
    [fund.id],
  )
  expect(rows).toHaveLength(2)
  const foreignFund = await db.select(
    "SELECT t.currency, t.quantity, t.source_reference FROM transactions t JOIN instruments i ON i.id = t.instrument_id WHERE i.ticker = 'BCRDolarA' AND t.type = 'FUND_REDEMPTION' AND t.date = '2026-08-18'",
  )
  expect(foreignFund).toEqual([
    expect.objectContaining({ currency: 'USD_MEP', quantity: '-272.334307' }),
  ])
  expect(rows[0]).toMatchObject({
    date: '2026-08-07',
    type: 'FUND_SUBSCRIPTION',
    quantity: '873244.625564',
    currency: 'ARS',
    unit_price: '2.077195',
    net_amount: '1813899.37',
  })
  expect(rows[1]).toMatchObject({
    date: '2026-08-18',
    type: 'FUND_REDEMPTION',
    quantity: '-873244.625564',
    currency: 'ARS',
    unit_price: '2.086374',
    net_amount: '1821914.88',
  })
  expect(rows[0]!.source_type).toBe('MONTHLY_ACCOUNT')
  expect(rows[1]!.source_type).toBe('MONTHLY_FUND_STATEMENT')
  expect(rows[0]!.source_reference).toContain('BALANZ PERFORMANCE II clase A')
  expect(rows[1]!.source_reference).toContain('BALANZ LECAPS')
  expect(
    result.fundIdentityAliases?.map((alias) => alias.rawName).sort(),
  ).toEqual(['BALANZ LECAPS', 'BALANZ PERFORMANCE II clase A'])
  expect(
    result.fundIdentityAliases?.every(
      (alias) =>
        alias.canonicalIdentity === 'CNV:81959|A|ARS' &&
        alias.reason === 'KNOWN_FUND_DENOMINATION_ALIAS',
    ),
  ).toBe(true)
  expect(result.cashLedgerReconciled).toBe(true)
  const periods = createPeriodRepository(db)
  const snapshots = createSnapshotRepository(db)
  const transactions = createTransactionRepository(db)
  const fxEnrichments = createTransactionFxRepository(db)
  const analysis = await createPerformanceAnalysisService({
    periods,
    snapshots,
    transactions,
    fxEnrichments,
    instruments: createInstrumentRepository(db),
    corporateActions: createCorporateActionRepository(db),
    cashLegs: createCashMovementLegRepository(db),
    analysis: createPeriodAnalysisService({
      periods,
      snapshots,
      transactions,
      fxEnrichments,
    }),
  }).analyzePeriod(result.period.id)
  const flow = analysis.performance.positionFlows.find(
    (row) => row.instrumentId === String(fund.id),
  )
  expect(flow?.quantity).toMatchObject({
    openingQuantity: '0',
    subscribedQuantity: '873244.625564',
    redeemedQuantity: '873244.625564',
    expectedClosingQuantity: '0',
    actualClosingQuantity: '0',
    difference: '0',
    status: 'RECONCILED',
  })
  console.log(
    'AUGUST_AUDIT',
    JSON.stringify({
      funds: funds.map((row) => ({
        id: row.id,
        ticker: row.ticker,
        name: row.name,
      })),
      flow,
      base: analysis.base,
      periodReturn: analysis.periodReturn,
      attribution: analysis.performance.attributionStatus,
      counts: await counts(db),
    }),
  )
}

describe('segunda cartera real con FCI intrames', () => {
  for (const excel of [false, true])
    it(`recorrido y reimportación, Excel ${excel}`, async (context) => {
      if (!existsSync(root))
        return context.skip('Faltan documentos privados de la segunda cartera')
      const database = openMemoryDatabase()
      const appDataDir = await mkdtemp(
        path.join(tmpdir(), 'other-account-regression-'),
      )
      const base = {
        db: database.client,
        appDataDir,
        files: createNodeImportFiles(),
      }
      try {
        for (const month of months) {
          const paths = await pathsFor(month, excel)
          const beforeMonth = await counts(database.client)
          const result = await importSelectedDocuments({ ...base, paths })
          expect(result.outcome).toBe('created')
          if (month === 'marzo' || month === 'junio')
            await verifyEstimatedFlow(database.client, result)
          console.log(
            'SECOND_ACCOUNT',
            excel,
            month,
            JSON.stringify({
              analysis: result.analysis,
              cashLedgerReconciled: result.cashLedgerReconciled,
            }),
          )
          if (month === 'agosto') {
            console.log(
              'AUGUST_INSTRUMENT_COUNTS',
              JSON.stringify({
                before: beforeMonth,
                after: await counts(database.client),
              }),
            )
            await verifyAugust(database.client, result)
            const before = await counts(database.client)
            const repeated = await importSelectedDocuments({ ...base, paths })
            expect(repeated.outcome).toBe('existing')
            expect(repeated.fundIdentityAliases).toEqual(
              result.fundIdentityAliases,
            )
            expect(await counts(database.client)).toEqual(before)
          }
          if (month !== 'mayo') continue
          const instruments = await database.client.select<{
            id: number
            ticker: string
            category: string
            currency: string
            broker_identifier: string
            name: string
          }>("SELECT * FROM instruments WHERE ticker = 'BAHUSD A'")
          expect(instruments).toHaveLength(1)
          const fund = instruments[0]!
          expect(fund).toMatchObject({
            category: 'FUND',
            currency: 'USD_MEP',
            broker_identifier: 'BAHUSD A',
            name: 'BALANZ AHORRO EN DOLARES FCI (Corporativo) - Clase A',
          })
          expect(
            await database.client.select(
              'SELECT id FROM positions WHERE instrument_id = $1',
              [fund.id],
            ),
          ).toEqual([])
          const movements = await database.client.select<{
            type: string
            quantity: string
            currency: string
            net_amount: string
          }>(
            'SELECT type, quantity, currency, net_amount FROM transactions WHERE instrument_id = $1 ORDER BY date',
            [fund.id],
          )
          expect(movements).toEqual([
            {
              type: 'FUND_SUBSCRIPTION',
              quantity: '658.483036',
              currency: 'USD_MEP',
              net_amount: '928.87',
            },
            {
              type: 'FUND_REDEMPTION',
              quantity: '-658.483036',
              currency: 'USD_MEP',
              net_amount: '928.68',
            },
          ])
          expect(
            movements
              .reduce((sum, row) => sum.plus(row.quantity), new Decimal(0))
              .isZero(),
          ).toBe(true)
          const db = database.client
          const periods = createPeriodRepository(db)
          const snapshots = createSnapshotRepository(db)
          const transactions = createTransactionRepository(db)
          const analysis = await createPerformanceAnalysisService({
            periods,
            snapshots,
            transactions,
            analysis: createPeriodAnalysisService({
              periods,
              snapshots,
              transactions,
            }),
            instruments: createInstrumentRepository(db),
            corporateActions: createCorporateActionRepository(db),
            cashLegs: createCashMovementLegRepository(db),
            fxEnrichments: createTransactionFxRepository(db),
          }).analyzePeriod(result.period.id)
          const flow = analysis.performance.positionFlows.find(
            (row) => row.instrumentId === String(fund.id),
          )
          expect(flow?.quantity.status).toBe('RECONCILED')
          expect(flow?.quantity.difference).toMatch(/^0(?:\.0+)?$/)
          console.log('MAY_FUND_ENGINE', excel, JSON.stringify(flow))
          const before = await counts(database.client)
          expect(
            (await importSelectedDocuments({ ...base, paths })).outcome,
          ).toBe('existing')
          expect(await counts(database.client)).toEqual(before)
        }
      } finally {
        database.close()
      }
    }, 120000)

  it('agosto resuelve el alias documentado de LECAPS y PERFORMANCE II en una base limpia', async (context) => {
    if (!existsSync(root))
      return context.skip('Faltan documentos privados de la segunda cartera')
    const database = openMemoryDatabase()
    try {
      const opening = (await pathsFor('julio', false)).find((file) =>
        path.basename(file).startsWith('ResumenDeCuenta_'),
      )!
      const base = {
        db: database.client,
        files: createNodeImportFiles(),
        appDataDir: await mkdtemp(path.join(tmpdir(), 'august-order-')),
      }
      const paths = [opening, ...(await pathsFor('agosto', false))]
      const result = await importSelectedDocuments({ ...base, paths })
      await verifyAugust(database.client, result)
      const before = await counts(database.client)
      expect((await importSelectedDocuments({ ...base, paths })).outcome).toBe(
        'existing',
      )
      expect(await counts(database.client)).toEqual(before)
      const juneOpening = (await pathsFor('junio', false)).find((file) =>
        path.basename(file).startsWith('ResumenDeCuenta_'),
      )!
      await importSelectedDocuments({
        ...base,
        paths: [juneOpening, ...(await pathsFor('julio', false))],
      })
      await importSelectedDocuments({
        ...base,
        paths: await pathsFor('septiembre', false),
      })
      await verifyAugust(database.client, result)
    } finally {
      database.close()
    }
  }, 120000)

  it('reutiliza una identidad previamente persistida con el código LECAPSA', async (context) => {
    if (!existsSync(root))
      return context.skip('Faltan documentos privados de la segunda cartera')
    const database = openMemoryDatabase()
    try {
      const known = await createInstrumentRepository(database.client).create({
        ticker: 'LECAPSA',
        name: 'BALANZ LECAPS - Clase A',
        category: 'FUND',
        currency: 'ARS',
        brokerIdentifier: 'LECAPSA',
      })
      const opening = (await pathsFor('julio', false)).find((file) =>
        path.basename(file).startsWith('ResumenDeCuenta_'),
      )!
      const options = {
        db: database.client,
        files: createNodeImportFiles(),
        appDataDir: await mkdtemp(path.join(tmpdir(), 'august-existing-fund-')),
        paths: [opening, ...(await pathsFor('agosto', false))],
      }
      const result = await importSelectedDocuments(options)
      await verifyAugust(database.client, result, 'LECAPSA')
      expect(
        (await createInstrumentRepository(database.client).getById(known.id))
          ?.ticker,
      ).toBe('LECAPSA')
      const before = await counts(database.client)
      expect((await importSelectedDocuments(options)).outcome).toBe('existing')
      expect(await counts(database.client)).toEqual(before)
    } finally {
      database.close()
    }
  }, 120000)

  it('importa septiembre desde los documentos de apertura y cierre', async (context) => {
    if (!existsSync(root))
      return context.skip('Faltan documentos privados de la segunda cartera')
    const database = openMemoryDatabase()
    try {
      const opening = (await pathsFor('agosto', false)).find((file) =>
        path.basename(file).startsWith('ResumenDeCuenta_'),
      )!
      const result = await importSelectedDocuments({
        db: database.client,
        files: createNodeImportFiles(),
        appDataDir: await mkdtemp(
          path.join(tmpdir(), 'other-account-september-'),
        ),
        paths: [opening, ...(await pathsFor('septiembre', false))],
      })
      expect(result.outcome).toBe('created')
      console.log(
        'SECOND_ACCOUNT_SEPTEMBER',
        JSON.stringify({
          analysis: result.analysis,
          cashLedgerReconciled: result.cashLedgerReconciled,
        }),
      )
    } finally {
      database.close()
    }
  }, 120000)

  it('marzo utiliza el cierre mensual estimado y conserva su movimiento nominal', async (context) => {
    if (!existsSync(root))
      return context.skip('Faltan documentos privados de la segunda cartera')
    const database = openMemoryDatabase()
    const appDataDir = await mkdtemp(
      path.join(tmpdir(), 'other-account-march-'),
    )
    try {
      let periodId = ''
      for (const month of months.slice(0, 3)) {
        const result = await importSelectedDocuments({
          db: database.client,
          appDataDir,
          files: createNodeImportFiles(),
          paths: await pathsFor(month, false),
        })
        periodId = result.period.id
        if (month === 'marzo') {
          await verifyEstimatedFlow(database.client, result)
        }
      }
      const externalFlows = await database.client.select(
        "SELECT t.type, t.currency, t.quantity, t.net_amount, t.source_reference, i.ticker FROM transactions t LEFT JOIN instruments i ON i.id = t.instrument_id WHERE t.period_id = $1 AND t.type IN ('CONTRIBUTION','WITHDRAWAL')",
        [periodId],
      )
      expect(externalFlows).toEqual([
        expect.objectContaining({
          type: 'WITHDRAWAL',
          currency: 'USD_MEP',
          ticker: null,
          source_reference: 'Comprobante de Pago / 757231',
          net_amount: '998.71',
        }),
      ])
      console.log('MARCH_EXTERNAL_FLOWS', externalFlows)
      await expect(
        createPeriodAnalysisService({
          periods: createPeriodRepository(database.client),
          snapshots: createSnapshotRepository(database.client),
          transactions: createTransactionRepository(database.client),
        }).analyzePeriod(periodId),
      ).rejects.toBeInstanceOf(PendingExternalFlowFxError)
    } finally {
      database.close()
    }
  }, 120000)
})

async function verifyEstimatedFlow(
  db: ReturnType<typeof openMemoryDatabase>['client'],
  result: ImportPeriodResultView,
) {
  expect(result.externalFlowValuation).toBeUndefined()
  expect(result.cashLedgerReconciled).toBe(true)
  expect(result.analysis).not.toBeNull()
  expect(result.periodReturnLabel).not.toBeNull()
  expect(result.estimatedExternalFlows).toHaveLength(1)
  const estimate = result.estimatedExternalFlows![0]!
  const snapshots = createSnapshotRepository(db)
  const closing = await snapshots.getLatestByPeriod(result.period.id)
  const balances = await snapshots.getCashBalances(closing!.id)
  const rate = balances.find((row) => row.currency === 'USD_MEP')!.fxRate!
  const expected = new Decimal(
    result.period.month === 3 ? '998.71' : '15',
  ).times(rate)
  expect(estimate.fxKind).toBe('MONTHLY_CLOSE_ESTIMATE')
  expect(estimate.fxRate).toBe(rate)
  expect(new Decimal(estimate.amountBase).eq(expected)).toBe(true)
  expect(estimate.provenance.monthlyReference).toMatchObject({
    periodId: result.period.id,
    month: '2026-' + String(result.period.month).padStart(2, '0'),
    date: closing!.date,
    snapshotId: closing!.id,
  })
  const before = await db.select('SELECT * FROM transactions WHERE id = $1', [
    estimate.transactionId,
  ])
  const view = await loadPortfolioOverview({ db, periodId: result.period.id })
  expect(view?.periodReturn?.status).toBe('CALCULATED')
  expect(view?.metrics.investmentResult).not.toBeNull()
  expect(view?.estimatedExternalFlows).toEqual(result.estimatedExternalFlows)
  expect(
    await db.select('SELECT * FROM transactions WHERE id = $1', [
      estimate.transactionId,
    ]),
  ).toEqual(before)
  console.log(
    'MONTHLY_FLOW_ESTIMATE',
    JSON.stringify({
      month: result.period.month,
      estimate,
      metrics: view?.metrics,
      periodReturn: view?.periodReturn,
    }),
  )
}

it('el rango usa las cotizaciones individuales de marzo y junio', async (context) => {
  if (!existsSync(root)) return context.skip('Faltan los documentos privados')
  const database = openMemoryDatabase()
  try {
    const appDataDir = await mkdtemp(path.join(tmpdir(), 'monthly-flow-range-'))
    for (const month of months)
      await importSelectedDocuments({
        db: database.client,
        appDataDir,
        files: createNodeImportFiles(),
        paths: await pathsFor(month, false),
      })
    const periods = createPeriodRepository(database.client)
    const snapshots = createSnapshotRepository(database.client)
    const rangeService = createRangeAnalysisService({
      periods,
      snapshots,
      transactions: createTransactionRepository(database.client),
      corporateActions: createCorporateActionRepository(database.client),
      monthlyFx: createMonthlyFlowFxService({
        periods,
        snapshots,
        documents: createDocumentRepository(database.client),
      }),
      fxEnrichments: createTransactionFxRepository(database.client),
      getUsdReference: async (periodId) => ({
        status: 'UNAVAILABLE',
        periodId,
        currency: 'USD_MEP',
        reason: 'MISSING_USD_MEP_BALANCE',
      }),
    })
    const included = (await periods.getByPortfolio('1'))
      .filter((row) => row.status === 'COMPLETE')
      .sort((a, b) => a.month - b.month)
    const result = await rangeService.analyzeRange({
      startPeriodId: included[0]!.id,
      endPeriodId: included.at(-1)!.id,
    })
    expect(result.status).toBe('AVAILABLE')
    if (result.status === 'AVAILABLE') {
      const estimated =
        result.base.externalFlowValuations?.filter(
          (row) => row.fxKind === 'MONTHLY_CLOSE_ESTIMATE',
        ) ?? []
      expect(
        estimated.map((row) => row.provenance.monthlyReference?.month).sort(),
      ).toEqual(['2026-03', '2026-06'])
      for (const flow of estimated)
        expect(flow.provenance.monthlyReference?.month).toBe(
          flow.date.slice(0, 7),
        )
      expect(result.periodReturn.status).toBe('CALCULATED')
    }
  } finally {
    database.close()
  }
}, 120000)
