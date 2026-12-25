// The market's rules. The page and the server both read this file, so they can't disagree.
// api/_market/market.js checks everything here again: a page can be changed by whoever opens it.

export const KINDS = { art: 'Art', music: 'Music', template: 'Templates', guide: 'Guides' }

/** File types on sale, and how each one really starts. No zips, documents with macros or programs: that is how wallet drainers spread. */
export const TYPES = {
  png: { mime: 'image/png', starts: [[0, '89504e47']] },
  jpg: { mime: 'image/jpeg', starts: [[0, 'ffd8ff']] },
  webp: { mime: 'image/webp', starts: [[0, '52494646'], [8, '57454250']] },
  gif: { mime: 'image/gif', starts: [[0, '47494638']] },
  psd: { mime: 'image/vnd.adobe.photoshop', starts: [[0, '38425053']] },
  mp3: { mime: 'audio/mpeg', starts: [[0, '494433', 'fffb', 'fff3', 'fff2', 'fffa']] },
  wav: { mime: 'audio/wav', starts: [[0, '52494646'], [8, '57415645']] },
  mp4: { mime: 'video/mp4', starts: [[4, '66747970']] },
  pdf: { mime: 'application/pdf', starts: [[0, '25504446']] },
}
export const FILE_MAX = 20 * 1024 * 1024
export const COVER_MAX = 300 * 1024
export const TITLE_MAX = 60
export const ABOUT_MAX = 400
export const PRICE_MIN = 1
export const PRICE_MAX = 500
/** Dollars of the JellyPay coin a wallet must hold to list something, and of any jelly coin to report something. */
export const HOLD_TO_SELL = 5
export const HOLD_TO_REPORT = 1
/** The only coins the market takes. */
export const MARKET_COINS = ['jellypay', 'jelly', 'jellyt']
export const REASONS = {
  stolen: 'It’s someone else’s work', wrong: 'It’s not what they described', unsafe: 'The file looks harmful', banned: 'It’s adult, illegal or not allowed',
}

export const extOf = (name) => {
  const e = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase()
  return e === 'jpeg' ? 'jpg' : e && Object.hasOwn(TYPES, e) ? e : null
}

/** Whether the first bytes are what the name says. */
export const matches = (ext, bytes) =>
  TYPES[ext].starts.every(([at, ...any]) => any.some((hex) => hex === [...bytes.slice(at, at + hex.length / 2)].map((b) => b.toString(16).padStart(2, '0')).join('')))

// Control characters, and the invisible ones used to disguise text.
const tidy = (s) => String(s ?? '').replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cs}\u2028\u2029]+/gu, ' ').replace(/\s+/g, ' ').trim()
const hasLink = (s) => /https?:|www\.|\b[\w-]+\.(com|net|org|io|fun|xyz|gg|me|app|link|site|co|ly|to|dev|shop|online|top)\b/i.test(s)

/** A name safe to save under on any computer. */
export const safeName = (name) => {
  const ext = extOf(name)
  const base = tidy(name).replace(/\.[^.]*$/, '').normalize('NFKD').replace(/[^\w -]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60)
  return `${base || 'file'}.${ext}`
}

/** Reads a listing someone typed. Gives back a clean one, or what is wrong with each field. */
export function readItem(raw) {
  const title = tidy(raw?.title), about = tidy(raw?.about), kind = raw?.kind, price = Number(raw?.price), file = raw?.file, errors = {}
  if (!file?.name) errors.file = 'Add the file you’re selling.'
  else if (!extOf(String(file.name))) errors.file = `That file type isn’t allowed. Use ${Object.keys(TYPES).join(', ').toUpperCase()}.`
  else if (!Number.isSafeInteger(file.size) || file.size < 1) errors.file = 'That file is empty.'
  else if (file.size > FILE_MAX) errors.file = `Files can be up to ${FILE_MAX / 1024 / 1024} MB.`
  if (!title) errors.title = 'Give it a name.'
  else if (title.length > TITLE_MAX) errors.title = `Keep the name under ${TITLE_MAX} letters.`
  else if (hasLink(title)) errors.title = 'Links aren’t allowed here.'
  if (!about) errors.about = 'Say what the buyer gets.'
  else if (about.length > ABOUT_MAX) errors.about = `Keep this under ${ABOUT_MAX} letters.`
  else if (hasLink(about)) errors.about = 'Links aren’t allowed here.'
  if (!Object.hasOwn(KINDS, kind)) errors.kind = 'Pick what kind of file it is.'
  if (!(price >= PRICE_MIN && price <= PRICE_MAX) || Math.round(price * 100) !== +(price * 100).toFixed(6)) errors.price = `Set a price from $${PRICE_MIN} to $${PRICE_MAX}.`
  const field = Object.keys(errors)[0]
  if (field) return { errors, field, error: errors[field] }
  return { errors, item: { title, about, kind, price, file: { name: safeName(String(file.name)), size: file.size } } }
}

/** What a wallet signs to prove it is theirs. It names the site and the job, so it is no use anywhere else. */
export const proofText = (job, wallet, at) =>
  `JellyPay market, jellypay.fun\n\n${job}\n\nWallet: ${wallet}\nTime: ${new Date(at).toISOString()}\n\nSigning is free. It only proves this wallet is yours and can’t move your coins.`

export const jobs = {
  list: (i) => `List a file for sale\nName: ${i.title}\nPrice: $${i.price}\nFile: ${i.file.name}, ${i.file.size} bytes`,
  open: (id) => `Open a file I paid for\nListing: ${id}`,
  hide: (id) => `Take down my listing\nListing: ${id}`,
  report: (id, why) => `Report a listing\nListing: ${id}\nReason: ${why}`,
  desk: () => 'Open the market desk',
}
