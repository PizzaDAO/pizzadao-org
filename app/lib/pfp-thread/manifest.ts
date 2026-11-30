// app/lib/pfp-thread/manifest.ts
// The X PFP thread (https://x.com/PizzaDAOCrew/status/1965145109126881406) as data: one row per post.
// Frozen on purpose. The app never calls X: images are public pbs.twimg.com files, fetched server-side and
// only from that host. A new post is one more row.
//
// `crop` is the default square for the round avatar. The posts are 2:3 posters with the name lettered at the
// top or the bottom, so the importer lets an admin pick: "top" (lettering at the bottom), "below-title"
// (lettering at the top, character starts lower), "center" or "bottom".

export type ThreadCrop = 'top' | 'below-title' | 'center' | 'bottom'
export const THREAD_CROPS: readonly ThreadCrop[] = ['top', 'below-title', 'center', 'bottom']

export interface ThreadEntry {
  /** The mafia name lettered on the image. */
  name: string
  /** X handle without the @. */
  handle: string
  tweetId: string
  /** pbs.twimg.com media id; the file is https://pbs.twimg.com/media/<mediaId>.jpg?name=orig */
  mediaId: string
  crop: ThreadCrop
  /** The image shows a weapon: never imported as a PFP. A gun-free portrait is drawn in /admin/pfp-members instead. */
  redraw?: boolean
}

export const THREAD_URL = 'https://x.com/PizzaDAOCrew/status/1965145109126881406'

const e = (name: string, handle: string, tweetId: string, mediaId: string, crop: ThreadCrop = 'top', redraw = false): ThreadEntry => ({
  name,
  handle,
  tweetId,
  mediaId,
  crop,
  ...(redraw ? { redraw: true } : {}),
})

export const THREAD_MANIFEST: readonly ThreadEntry[] = [
  e('Enforcer Sardines Bufalino', 'LoBo_301', '1965145109126881406', 'G0WY56ZWMAAJK_m', 'top', true), // revolver
  e('Don Malbec', 'DonMalbecc', '1965145220850614544', 'G0WZIwiWUAAsUO8'),
  e('Don Snausages', 'ShaunoftheSmith', '1965145407337742587', 'G0WZSpBXsAAX8FH'),
  e('Don Diablo', 'WilliamTong', '1965145521187905540', 'G0WZaHbWwAEinpm', 'center'),
  e('Saucy Saucier', 'RothmanSandy', '1965145807424020684', 'G0WZeFRXoAEinEa', 'below-title'),
  e('Oscar Frog', 'dark0eth', '1965145940614140026', 'G0WZxroWYAA3U8i', 'center'),
  e('Basil Corleone', 'RyanCoordinator', '1965146012605141063', 'G0WZ1keWEAArnW5'),
  e('Spicy Pineapple Sorvino', 'Lizmej12', '1965146101079830539', 'G0WZ62GXYAAO5Rt'),
  e('Don Limone', 'VincentSkele', '1965146186727473530', 'G0WZ_MwXIAA2HG8'),
  e('Don Volare', 'AddressXception', '1965146275529326707', 'G0WaGOcXEAAqMNv'),
  e('Meats Butler', 'MetaM00', '1965146577833787652', 'G0WaYNJW0AA1Z8l'),
  e('Don Pizza Czech', '113kw', '1965146785636331625', 'G0WajChXMAAj9Wd', 'center'),
  e('Enzo Pepperoni', 'snack_man', '1965146900170240322', 'G0WaqwIXIAAQ-PO'),
  e('Don Scrimmy John', 'YoungScrimmage', '1965147398940098833', 'G0WbGu1XQAAS2hc'),
  e('Suya Corleone', 'thedrekal', '1965147507010535765', 'G0WbOXHWAAALYET'),
  e('Pineapple Ford Coppola', 'BuildwithMc', '1965147678935044145', 'G0WbYLgWQAA6AUI'),
  e('Margherita Ford Coppola', 'BTCXsweden', '1965149146421313643', 'G0Wb0BUW0AAqBay'),
  e('Meatballs De Niro', 'OscarsVista', '1965151263924125987', 'G0WeipCWQAAko-_', 'center'),
  e('Don Menta-Jengibre', 'MentaJengibre2', '1965152637550285071', 'G0Wfv5gXoAAFnY3'),
  e('Queso De Palma', 'CheddarQueso3D', '1965165738714693882', 'G0WrzNHXwAAMTpG', 'center', true), // revolver
  e('Anchovies Montana', 'pnsibanda', '1965524930076070120', 'G0byb-tXoAAPmLh', 'below-title'),
  e('Jalapeño Pesci', 'C_R_X_S_S', '1975648495395578228', 'G2rpm8cWEAAj3fT', 'top', true), // rocket
  e('Pineapple Liotta Jr.', 'RussLive215', '1987614691850608846', 'G5Vs8NSW8AA0Swo', 'center'),
  // Smoky Brasco's post is separate: https://x.com/Smoke_theArtist/status/1965537483812491692
  e('Smoky Brasco', 'Smoke_theArtist', '1965537483812491692', 'G0b97O7XQAA3JrE', 'center'),
]

export function threadImageUrl(entry: Pick<ThreadEntry, 'mediaId'>): string {
  return `https://pbs.twimg.com/media/${entry.mediaId}.jpg?name=orig`
}

export function findThreadEntry(tweetId: unknown): ThreadEntry | undefined {
  return THREAD_MANIFEST.find((t) => t.tweetId === tweetId)
}
