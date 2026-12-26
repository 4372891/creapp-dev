// Detection of "sample" photos — the stand-in images the generator drops into
// a fresh site so the layout looks real before the owner supplies their own.
//
// Single source of truth: the editor's photo counter, the photo-mode overlays,
// and the pre-publish linter all ask this module, so they can never disagree
// about what counts as a stand-in.

/** Hosts that only ever serve stand-in imagery. Anything else — including our
 *  own Supabase upload bucket — is treated as the owner's real photo. */
export const SAMPLE_PHOTO_HOSTS =
  '(?:picsum\\.photos|images\\.unsplash\\.com|source\\.unsplash\\.com|placehold\\.co|via\\.placeholder\\.com|placeholder\\.com|loremflickr\\.com|dummyimage\\.com|placekitten\\.com)'

const SAMPLE_SRC_RE = new RegExp(SAMPLE_PHOTO_HOSTS, 'i')

export function isSamplePhotoSrc(src: string | null | undefined): boolean {
  if (!src) return false
  return SAMPLE_SRC_RE.test(src)
}

/** Document-order indices of every <img> still pointing at a stand-in.
 *  The index is the same one the editor uses for data-ci, so a result here
 *  maps directly onto a hotspot and onto applyImageEdits().
 *  Browser only — needs DOMParser. Returns [] during SSR. */
export function samplePhotoIndices(html: string): number[] {
  if (!html || typeof window === 'undefined' || typeof DOMParser === 'undefined') return []
  const out: number[] = []
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html')
    doc.querySelectorAll('img').forEach((img, i) => {
      if (isSamplePhotoSrc(img.getAttribute('src'))) out.push(i)
    })
  } catch {
    return []
  }
  return out
}

/** Cheap count that works on the server too. Parses each <img>'s src rather
 *  than scanning the whole tag, so descriptive alt text that happens to name
 *  an image host can't inflate the number — the toolbar counter and the
 *  pre-publish warning must always agree. */
export function countSamplePhotos(html: string): number {
  if (!html) return 0
  const tags = html.match(/<img\b[^>]*>/gi) || []
  let n = 0
  for (const tag of tags) {
    const m = tag.match(/\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i)
    if (!m) continue
    if (isSamplePhotoSrc(m[1] ?? m[2] ?? m[3])) n++
  }
  return n
}

/** "8 sample photos" / "1 sample photo" */
export function samplePhotoLabel(n: number): string {
  return `${n} sample photo${n === 1 ? '' : 's'}`
}
