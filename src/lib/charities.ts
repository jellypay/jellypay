/**
 * Charities people can pay. Every address was copied from the charity's own website, on `page`, and nowhere else.
 * Before adding one: open their site from an official register, not a search result. Lookalike sites exist.
 */
export interface Charity {
  id: 'water' | 'ocean' | 'forest' | 'dogs'
  name: string
  does: string
  /** Where it is registered, so anyone can look it up. */
  registered: string
  /** Its Solana address for SOL. */
  sol: string
  page: string
}

export const CHARITIES: Charity[] = [
  { id: 'water', name: 'Human Needs Project', does: 'Clean water and new skills for people in Kibera, Nairobi.', registered: 'US charity, EIN 27-4583288', sol: 'EHxYGkuNLcdrbtxouZykmMy1NtH6xgjprUBhwNRjsPQe', page: 'https://www.humanneedsproject.org/donate' },
  { id: 'ocean', name: 'Marine Megafauna Foundation', does: 'Protects manta rays, whale sharks and other ocean giants.', registered: 'US charity, EIN 46-0645082', sol: '3eZoCtZxTpd6r5H77scZadxoqu4qVh5ntp8iCMeeMAkD', page: 'https://marinemegafauna.org/donate-with-crypto' },
  { id: 'forest', name: 'Rainforest Foundation US', does: 'Helps Indigenous peoples protect their rainforests.', registered: 'US charity, EIN 95-1622945', sol: '8r2EpKVHLf1ASuDtj2up8TDwjkTbHbDY94UcT7jcEQ1s', page: 'https://rainforestfoundation.org/give/cryptocurrency/' },
  { id: 'dogs', name: 'K9 Rescue', does: 'Rescues dogs, cares for them and finds them homes.', registered: 'UK charity 1152283', sol: 'GwtS6WFLxdRednULKeAxm2eJ3rhJqLDTVoiqwqD1ae8M', page: 'https://k9-rescue.org/donate-bitcoin/' },
]

/** In dollars. */
export const GIFT_MIN = 2
export const GIFT_MAX = 10_000
/** Exchanges keep deposits that are too small. The strictest one these charities use needs 0.01 SOL, so stay well above it. */
export const GIFT_MIN_LAMPORTS = 20_000_000n

/** Gifts JellyPay itself has sent from its creator fees, newest first. Add one only after it is confirmed on Solana. */
export const OUR_GIFTS: { charity: Charity['id']; date: string; sol: string; signature: string }[] = []
