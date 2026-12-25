import { useRef, useState } from 'react'
import { useConnection, useWallet } from '@solana/wallet-adapter-react'
import { PublicKey } from '@solana/web3.js'
import { PayError, preparePayment, waitForPayment } from './lib/pay'
import { getToken, type TokenId } from './lib/tokens'

export type Result = { state: 'confirmed' | 'unknown'; signature: string; token: TokenId; units: bigint; to: string }

export function usePay(onSent: (r: Result, note?: string) => void) {
  const { connection } = useConnection()
  const { publicKey, sendTransaction } = useWallet()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const lock = useRef(false)

  const pay = async (p: { to: string; token: TokenId; units: bigint; note?: string; reference?: string; receipt?: PublicKey }) => {
    if (!publicKey || lock.current) return
    lock.current = true
    setError(null)
    let signature = ''
    try {
      setBusy('Checking payment…')
      const { tx, lastValidBlockHeight } = await preparePayment(connection, {
        from: publicKey, to: new PublicKey(p.to), token: getToken(p.token), units: p.units, note: p.note,
        reference: p.reference ? new PublicKey(p.reference) : undefined, receipt: p.receipt,
      })
      setBusy('Approve in your wallet…')
      signature = await sendTransaction(tx, connection)
      setBusy('Confirming…')
      const state = await waitForPayment(connection, signature, lastValidBlockHeight)
      if (state === 'failed') setError('Solana rejected this payment. The money is still in your wallet.')
      else onSent({ state, signature, token: p.token, units: p.units, to: p.to }, p.note)
    } catch (e) {
      const msg = e instanceof Error ? e.message : ''
      if (e instanceof PayError) setError(msg)
      else if (/reject|denied|cancel/i.test(msg)) setError('You declined the payment in your wallet. Nothing was sent.')
      else setError('Couldn’t complete the payment. Check your wallet’s recent activity before trying again.')
    } finally {
      lock.current = false
      setBusy(null)
    }
  }
  return { pay, busy, error, clearError: () => setError(null) }
}
