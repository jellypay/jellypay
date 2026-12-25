import { Buffer } from 'buffer'

// Solana's libraries expect Node's Buffer to exist.
const g = globalThis as { Buffer?: unknown }
g.Buffer ??= Buffer
