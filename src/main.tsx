import './buffer-global'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ConnectionProvider, WalletProvider } from '@solana/wallet-adapter-react'
import '@fontsource/bagel-fat-one/latin-400.css'
import '@fontsource-variable/onest/index.css'
import './styles.css'
import App from './App'
import { connectionConfig } from './lib/pay'
import { PUBLIC_RPC } from './lib/rpc'

const noWallets: never[] = [] // Installed wallets announce themselves through Wallet Standard.

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ConnectionProvider endpoint={PUBLIC_RPC} config={connectionConfig}>
      <WalletProvider wallets={noWallets} autoConnect>
        <App />
      </WalletProvider>
    </ConnectionProvider>
  </StrictMode>,
)
